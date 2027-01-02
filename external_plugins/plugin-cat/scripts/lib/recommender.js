// 插件猫的核心匹配逻辑：计划 -> 能力需求 -> 缺口 -> 候选推荐
import {
  PRICING_LABELS,
  SETUP_LABELS,
  TRUST_LABELS,
  VERDICT_LABELS,
} from "./catalog.js";

export const FREE_ALT_LIMIT = 1; // 免费版：1 个主推 + 最多 1 个备选
export const PRO_ALT_LIMIT = 2; // Pro：1 个主推 + 最多 2 个备选
export const MAX_NEEDS = 5;

const WEIGHTS = {
  relevance: 0.4,
  tested: 0.25,
  trust: 0.15,
  popularity: 0.08,
  freshness: 0.04,
  ease: 0.08,
};

export function normalizeText(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function isAsciiKeyword(kw) {
  return /^[a-z0-9 .+#-]+$/.test(kw);
}

function findOccurrences(text, kwRaw) {
  const kw = normalizeText(kwRaw);
  const spans = [];
  if (!kw) return spans;
  if (isAsciiKeyword(kw) && kw.length <= 4) {
    const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(^|[^a-z0-9])(${escaped})(?=[^a-z0-9]|$)`, "g");
    let match;
    while ((match = re.exec(text)) !== null && spans.length < 5) {
      const start = match.index + match[1].length;
      spans.push({ start, end: start + kw.length });
    }
    return spans;
  }
  let index = text.indexOf(kw);
  while (index !== -1 && spans.length < 5) {
    spans.push({ start: index, end: index + kw.length });
    index = text.indexOf(kw, index + kw.length);
  }
  return spans;
}

/**
 * 从项目计划里识别能力需求。
 * 采用“长关键词优先 + 占用区间”的方式：已被长词命中的文字不再计入短词，
 * 避免“网页测试”同时误触发“网页/前端”这类拆分错误。
 */
export function detectNeeds(plan, capabilities) {
  const text = normalizeText(plan);
  if (!text) return [];

  const allOccurrences = [];
  capabilities.forEach((cap, order) => {
    for (const kwRaw of cap.keywords || []) {
      for (const span of findOccurrences(text, kwRaw)) {
        allOccurrences.push({
          capId: cap.id,
          order,
          kwRaw,
          kwLength: normalizeText(kwRaw).length,
          ...span,
        });
      }
    }
  });

  allOccurrences.sort((a, b) => b.kwLength - a.kwLength || a.start - b.start);
  const consumed = [];
  const overlaps = (span) => consumed.some((c) => span.start < c.end && span.end > c.start);
  const perCap = new Map();
  for (const occ of allOccurrences) {
    if (overlaps(occ)) continue;
    consumed.push({ start: occ.start, end: occ.end });
    let bucket = perCap.get(occ.capId);
    if (!bucket) {
      bucket = { weight: 0, matched: new Map() };
      perCap.set(occ.capId, bucket);
    }
    const prevCount = bucket.matched.get(occ.kwRaw) || 0;
    if (prevCount >= 3) continue;
    bucket.matched.set(occ.kwRaw, prevCount + 1);
    bucket.weight += (1 + Math.min(occ.kwLength, 8) * 0.05) * (1 + 0.15 * prevCount);
  }

  const hits = [];
  capabilities.forEach((cap, order) => {
    const bucket = perCap.get(cap.id);
    if (!bucket || bucket.weight <= 0) return;
    hits.push({
      id: cap.id,
      label: cap.label,
      description: cap.description,
      weight: Number(bucket.weight.toFixed(2)),
      matched: [...bucket.matched.keys()],
      order,
    });
  });
  hits.sort((a, b) => b.weight - a.weight || a.order - b.order);
  return hits.slice(0, MAX_NEEDS).map(({ order, ...rest }) => rest);
}

export function resolveInstalled(installedInput, plugins) {
  const raw = Array.isArray(installedInput)
    ? installedInput
    : String(installedInput || "")
        .split(/[,，\n]/)
        .map((s) => s.trim())
        .filter(Boolean);
  const found = [];
  const unknown = [];
  const seen = new Set();
  for (const token of raw) {
    const needle = normalizeText(token);
    if (!needle) continue;
    const plugin = plugins.find(
      (p) =>
        normalizeText(p.id) === needle ||
        normalizeText(p.name) === needle ||
        normalizeText(p.display_name) === needle,
    );
    if (!plugin) {
      unknown.push(token);
      continue;
    }
    if (!seen.has(plugin.id)) {
      seen.add(plugin.id);
      found.push(plugin);
    }
  }
  return { installed: found, unknown };
}

function findCardForNeed(cards, host, needId) {
  const related = (cards || []).filter(
    (c) => c.host === host && (c.needs || []).includes(needId),
  );
  const tested = related
    .filter((c) => c.status === "tested")
    .sort((a, b) => String(b.tested_at || "").localeCompare(String(a.tested_at || "")));
  return tested[0] || related[0] || null;
}

function freshnessScore(sourceUpdatedAt, now) {
  if (!sourceUpdatedAt) return 0.5;
  const t = Date.parse(sourceUpdatedAt);
  if (Number.isNaN(t)) return 0.5;
  const days = Math.max(0, (now - t) / 86400000);
  if (days <= 180) return 1;
  if (days <= 365) return 0.7;
  return 0.4;
}

function popularityScore(installs) {
  if (!installs || installs <= 0) return 0.35; // 无热度数据时给中性分，不让热度主导
  return Math.min(1, Math.log10(installs + 1) / Math.log10(1_000_000));
}

function keywordHits(plugin, text) {
  const candidates = [
    plugin.name,
    plugin.display_name,
    ...(plugin.task_keywords || []),
  ].filter(Boolean);
  const hits = [];
  const seen = new Set();
  for (const term of candidates) {
    const norm = normalizeText(term);
    if (!norm || seen.has(norm)) continue;
    if (text.includes(norm)) {
      seen.add(norm);
      hits.push(term);
    }
  }
  return hits;
}

function buildReason({ plugin, need, card, verdict, kwHits, trustLabel, setupLabel }) {
  const parts = [];
  if (verdict) {
    parts.push(
      verdict === "winner"
        ? `实测首选：在「${card.title}」中胜出（${card.tested_at} 实测）`
        : `${VERDICT_LABELS[verdict]}：见「${card.title}」实测卡`,
    );
  } else {
    parts.push(`未实测 · 基于目录信息匹配「${need.label}」`);
  }
  parts.push(`来源：${trustLabel}`);
  if (kwHits.length) parts.push(`命中你的描述：${kwHits.slice(0, 3).join("、")}`);
  parts.push(setupLabel);
  return parts.join("；");
}

function toRecommendation({ plugin, need, card, verdict, score, reason, rank, tier }) {
  const trustLabel = TRUST_LABELS[plugin.trust] || plugin.trust;
  const tested = Boolean(verdict);
  return {
    pluginId: plugin.id,
    name: plugin.name,
    displayName: plugin.display_name,
    needId: need.id,
    needLabel: need.label,
    host: plugin.hosts[0],
    hosts: plugin.hosts,
    type: plugin.type,
    description: plugin.description,
    capabilities: plugin.capabilities,
    reason,
    tested,
    testedLabel: tested ? VERDICT_LABELS[verdict] : "未实测",
    verdict: verdict || null,
    cardId: card ? card.id : null,
    cardTitle: card ? card.title : null,
    cardStatus: card ? card.status : null,
    testedAt: card && card.status === "tested" ? card.tested_at : null,
    install: plugin.install,
    requirements: plugin.requirements || [],
    permissions: plugin.permissions || [],
    pricing: plugin.pricing,
    pricingLabel: PRICING_LABELS[plugin.pricing] || plugin.pricing,
    pricingNote: plugin.pricing_note || "",
    trust: plugin.trust,
    trustLabel,
    hostVerified: Boolean(plugin.host_verified),
    setup: plugin.setup,
    setupLabel: SETUP_LABELS[plugin.setup] || plugin.setup,
    installs: plugin.installs ?? null,
    source: plugin.source,
    sourceUpdatedAt: plugin.source_updated_at || null,
    score,
    rank,
    tier,
  };
}

/**
 * 核心推荐入口
 * @param {{plan:string, host:string, installed?:string[]|string, tier?:'free'|'pro'}} input
 * @param {ReturnType<import('./catalog.js').loadData>} data
 * @param {{now?: number}} [options]
 */
export function recommend(input, data, options = {}) {
  const { plan, host, installed: installedInput = [], tier = "free" } = input || {};
  const now = options.now ?? Date.now();
  const hostInfo = data.hostMap.get(host);
  if (!hostInfo) {
    const err = new Error(`不支持的宿主：${host}`);
    err.code = "INVALID_HOST";
    throw err;
  }
  const text = normalizeText(plan);
  const needs = detectNeeds(plan, data.capabilities);
  const { installed, unknown: unknownInstalled } = resolveInstalled(installedInput, data.plugins);
  const installedIds = new Set(installed.map((p) => p.id));

  if (needs.length === 0) {
    return {
      plan: text,
      host,
      hostLabel: hostInfo.label,
      tier,
      needs: [],
      covered: [],
      gaps: [],
      recommendations: [],
      installed: installed.map((p) => ({ id: p.id, displayName: p.display_name })),
      unknownInstalled,
      summary: { needsCount: 0, gapCount: 0, coveredCount: 0 },
      message:
        "没有从计划里识别到明确需要插件的任务型能力。可以直接让模型做；如果确实需要插件，试着写清楚要做什么（例如“做一个 2D 小游戏”“做一份 Excel 报表”）。",
    };
  }

  const covered = [];
  const gaps = [];
  const recommendations = [];
  const altLimit = tier === "pro" ? PRO_ALT_LIMIT : FREE_ALT_LIMIT;

  for (const need of needs) {
    const covering = installed.filter((p) => (p.capabilities || []).includes(need.id));
    if (covering.length > 0) {
      covered.push({
        needId: need.id,
        label: need.label,
        by: covering.map((p) => ({ id: p.id, displayName: p.display_name })),
      });
      continue;
    }

    const card = findCardForNeed(data.cards, host, need.id);
    const testedCard = card && card.status === "tested" ? card : null;
    const resultsByPlugin = new Map(
      (testedCard?.results || []).map((r) => [r.plugin_id, r]),
    );

    const eligiblePlugins = data.plugins.filter(
      (p) =>
        p.recommendable &&
        p.hosts.includes(host) &&
        (p.capabilities || []).includes(need.id) &&
        !installedIds.has(p.id),
    );

    const scored = [];
    for (const plugin of eligiblePlugins) {
      const result = testedCard ? resultsByPlugin.get(plugin.id) : null;
      if (result && result.verdict === "fail") continue; // 实测不推荐的不再出现

      const kwHits = keywordHits(plugin, text);
      const relevance = Math.min(1.3, 1 + 0.15 * Math.min(2, kwHits.length)) / 1.3;
      const testedScore = result
        ? { winner: 1, good: 0.8, ok: 0.55, fail: 0 }[result.verdict] ?? 0.3
        : 0.3;
      const trustScore = { official: 1, verified: 0.85, community: 0.55, unverified: 0.25 }[plugin.trust] ?? 0.25;
      const popular = popularityScore(plugin.installs);
      const fresh = freshnessScore(plugin.source_updated_at, now);
      const ease = { easy: 1, medium: 0.65, advanced: 0.3 }[plugin.setup] ?? 0.65;

      const weighted =
        WEIGHTS.relevance * relevance +
        WEIGHTS.tested * testedScore +
        WEIGHTS.trust * trustScore +
        WEIGHTS.popularity * popular +
        WEIGHTS.freshness * fresh +
        WEIGHTS.ease * ease;
      const score = Math.round(weighted * 1000) / 10; // 0-100, 1 位小数

      const trustLabel = TRUST_LABELS[plugin.trust] || plugin.trust;
      const setupLabel = SETUP_LABELS[plugin.setup] || plugin.setup;
      const reason = buildReason({
        plugin,
        need,
        card: testedCard || card,
        verdict: result ? result.verdict : null,
        kwHits,
        trustLabel,
        setupLabel,
      });
      scored.push({ plugin, result, score, reason });
    }

    scored.sort(
      (a, b) =>
        b.score - a.score ||
        (b.plugin.installs || 0) - (a.plugin.installs || 0) ||
        a.plugin.name.localeCompare(b.plugin.name),
    );

    const totalEligible = scored.length;
    const shown = scored.slice(0, 1 + altLimit);
    const recs = shown.map((s, index) =>
      toRecommendation({
        plugin: s.plugin,
        need,
        card,
        verdict: s.result ? s.result.verdict : null,
        score: s.score,
        reason: s.reason,
        rank: index + 1,
        tier,
      }),
    );

    const gap = {
      need: { id: need.id, label: need.label, description: need.description, matched: need.matched },
      card: card
        ? {
            id: card.id,
            title: card.title,
            status: card.status,
            statusLabel: card.status === "tested" ? "已实测" : card.status === "in_progress" ? "实测中" : "待实测",
            testedAt: card.tested_at || null,
            summary: card.summary || "",
          }
        : null,
      primary: recs[0] || null,
      alternatives: recs.slice(1),
      totalCandidates: totalEligible,
      lockedCount: Math.max(0, totalEligible - recs.length),
      message: totalEligible === 0 ? `目录里暂时没有适配 ${hostInfo.label} 的「${need.label}」插件。` : null,
    };
    gaps.push(gap);
    recommendations.push(...recs);
  }

  const gapCount = gaps.length;
  const coveredCount = covered.length;
  let message;
  if (gapCount === 0) {
    message = `已安装的插件已经覆盖全部 ${needs.length} 项能力，不需要再装插件。`;
  } else {
    const gapLabels = gaps.map((g) => g.need.label).join("、");
    message = `识别到 ${needs.length} 项能力需求，其中 ${gapCount} 项有缺口：${gapLabels}。`;
    if (coveredCount > 0) message += `已装插件覆盖 ${coveredCount} 项。`;
    if (tier !== "pro") {
      const locked = gaps.reduce((sum, g) => sum + g.lockedCount, 0);
      if (locked > 0) message += `还有 ${locked} 个候选备选，Pro 可全部查看。`;
    }
    if (gaps.some((g) => g.primary && !g.primary.tested)) {
      message += "带“未实测”标记的推荐仅基于目录信息，不代表实测最优。";
    }
  }

  return {
    plan: text,
    host,
    hostLabel: hostInfo.label,
    tier,
    needs: needs.map(({ weight, ...n }) => n),
    covered,
    gaps,
    recommendations,
    installed: installed.map((p) => ({ id: p.id, displayName: p.display_name })),
    unknownInstalled,
    summary: { needsCount: needs.length, gapCount, coveredCount },
    message,
  };
}
