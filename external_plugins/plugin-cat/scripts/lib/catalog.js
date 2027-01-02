// 目录加载、校验与检索
import fs from "node:fs";
import path from "node:path";

export const TRUST_LEVELS = ["official", "verified", "community", "unverified"];
export const PRICING_TYPES = ["free", "freemium", "paid", "byok", "unknown"];
export const SETUP_LEVELS = ["easy", "medium", "advanced"];
export const CARD_STATUSES = ["pending", "in_progress", "tested"];
export const VERDICTS = ["winner", "good", "ok", "fail"];

export const TRUST_LABELS = {
  official: "官方市场",
  verified: "已认证",
  community: "社区/第三方",
  unverified: "未验证",
};

export const PRICING_LABELS = {
  free: "免费",
  freemium: "免费+付费档",
  paid: "付费",
  byok: "需自备 API Key",
  unknown: "以插件说明为准",
};

export const SETUP_LABELS = {
  easy: "开箱即用",
  medium: "需要一些配置",
  advanced: "配置门槛较高",
};

export const STATUS_LABELS = {
  pending: "待实测",
  in_progress: "实测中",
  tested: "已实测",
};

export const VERDICT_LABELS = {
  winner: "实测首选",
  good: "实测通过",
  ok: "实测可用",
  fail: "实测不推荐",
};

export function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

export function loadData(dataDir) {
  const taxonomy = readJson(path.join(dataDir, "taxonomy.json"));
  const catalog = readJson(path.join(dataDir, "plugins.json"));
  const cardDoc = readJson(path.join(dataDir, "cards.json"));
  const plugins = Array.isArray(catalog) ? catalog : catalog.plugins;
  const cards = Array.isArray(cardDoc) ? cardDoc : cardDoc.cards;
  return {
    taxonomy,
    hosts: taxonomy.hosts,
    capabilities: taxonomy.capabilities,
    capabilityMap: new Map(taxonomy.capabilities.map((c) => [c.id, c])),
    hostMap: new Map(taxonomy.hosts.map((h) => [h.id, h])),
    plugins,
    pluginMap: new Map(plugins.map((p) => [p.id, p])),
    cards,
    cardMap: new Map(cards.map((c) => [c.id, c])),
    cardCriteria: Array.isArray(cardDoc) ? [] : cardDoc.criteria || [],
    cardMethod: Array.isArray(cardDoc) ? "" : cardDoc.method || "",
    catalogMeta: Array.isArray(catalog) ? {} : catalog.meta || {},
  };
}

export function validateData({ taxonomy, plugins, cards }) {
  const errors = [];
  const capIds = new Set();
  const hostIds = new Set();

  for (const h of taxonomy.hosts || []) {
    if (!h.id || hostIds.has(h.id)) errors.push(`taxonomy.hosts 存在重复或空 id：${h.id}`);
    hostIds.add(h.id);
  }
  for (const c of taxonomy.capabilities || []) {
    if (!c.id || capIds.has(c.id)) errors.push(`taxonomy.capabilities 存在重复或空 id：${c.id}`);
    if (!c.label) errors.push(`能力 ${c.id} 缺少 label`);
    if (!Array.isArray(c.keywords) || c.keywords.length === 0) errors.push(`能力 ${c.id} 缺少关键词`);
    capIds.add(c.id);
  }

  const pluginIds = new Set();
  (plugins || []).forEach((p, index) => {
    const where = `plugins[${index}] ${p.id || p.name || "?"}`;
    if (!p.id) errors.push(`${where}: 缺少 id`);
    if (pluginIds.has(p.id)) errors.push(`${where}: id 重复`);
    pluginIds.add(p.id);
    for (const field of ["name", "display_name", "description", "type"]) {
      if (!p[field] || typeof p[field] !== "string") errors.push(`${where}: 缺少 ${field}`);
    }
    if (!Array.isArray(p.hosts) || p.hosts.length === 0) errors.push(`${where}: hosts 必须是非空数组`);
    for (const h of p.hosts || []) if (!hostIds.has(h)) errors.push(`${where}: 未知宿主 ${h}`);
    if (!Array.isArray(p.capabilities)) errors.push(`${where}: capabilities 必须是数组`);
    for (const c of p.capabilities || []) if (!capIds.has(c)) errors.push(`${where}: 未知能力标签 ${c}`);
    if (!TRUST_LEVELS.includes(p.trust)) errors.push(`${where}: trust 取值非法 ${p.trust}`);
    if (!PRICING_TYPES.includes(p.pricing)) errors.push(`${where}: pricing 取值非法 ${p.pricing}`);
    if (!SETUP_LEVELS.includes(p.setup)) errors.push(`${where}: setup 取值非法 ${p.setup}`);
    if (typeof p.recommendable !== "boolean") errors.push(`${where}: recommendable 必须是布尔值`);
    if (typeof p.host_verified !== "boolean") errors.push(`${where}: host_verified 必须是布尔值`);
    if (!p.install || !p.install.hint) errors.push(`${where}: 缺少 install.hint`);
    if (!p.source || !p.source.market) errors.push(`${where}: 缺少 source.market`);
    if (!Array.isArray(p.task_keywords)) errors.push(`${where}: task_keywords 必须是数组`);
  });

  const cardIds = new Set();
  (cards || []).forEach((card, index) => {
    const where = `cards[${index}] ${card.id || "?"}`;
    if (!card.id) errors.push(`${where}: 缺少 id`);
    if (cardIds.has(card.id)) errors.push(`${where}: id 重复`);
    cardIds.add(card.id);
    if (!hostIds.has(card.host)) errors.push(`${where}: 未知宿主 ${card.host}`);
    if (!CARD_STATUSES.includes(card.status)) errors.push(`${where}: status 非法 ${card.status}`);
    if (!Array.isArray(card.needs) || card.needs.length === 0) errors.push(`${where}: needs 必须是非空数组`);
    for (const n of card.needs || []) if (!capIds.has(n)) errors.push(`${where}: 未知能力 ${n}`);
    if (!Array.isArray(card.candidates) || card.candidates.length === 0) errors.push(`${where}: candidates 必须是非空数组`);
    for (const cid of card.candidates || []) {
      const plugin = (plugins || []).find((p) => p.id === cid);
      if (!plugin) errors.push(`${where}: 候选插件不存在 ${cid}`);
      else if (!plugin.hosts.includes(card.host)) errors.push(`${where}: 候选插件 ${cid} 不支持宿主 ${card.host}`);
    }
    for (const cid of card.companions || []) {
      if (!(plugins || []).some((p) => p.id === cid)) errors.push(`${where}: 配套插件不存在 ${cid}`);
    }
    if (card.status === "tested") {
      if (!card.tested_at) errors.push(`${where}: 已实测卡必须填 tested_at`);
      if (!Array.isArray(card.results) || card.results.length === 0) errors.push(`${where}: 已实测卡必须有 results`);
      for (const r of card.results || []) {
        if (!card.candidates.includes(r.plugin_id)) errors.push(`${where}: 结果包含非候选插件 ${r.plugin_id}`);
        if (!VERDICTS.includes(r.verdict)) errors.push(`${where}: verdict 非法 ${r.verdict}`);
      }
      if (card.winner && !(card.results || []).some((r) => r.plugin_id === card.winner && r.verdict === "winner")) {
        errors.push(`${where}: winner 必须对应 verdict=winner 的候选`);
      }
    }
  });

  return errors;
}

export function searchPlugins(plugins, { q = "", host = "", capability = "", includeNonRecommendable = true } = {}) {
  const query = String(q || "").trim().toLowerCase();
  return plugins.filter((p) => {
    if (!includeNonRecommendable && !p.recommendable) return false;
    if (host && !p.hosts.includes(host)) return false;
    if (capability && !p.capabilities.includes(capability)) return false;
    if (!query) return true;
    const haystack = [
      p.name,
      p.display_name,
      p.description,
      ...(p.task_keywords || []),
      ...(p.capabilities || []),
      ...(p.hosts || []),
    ]
      .join(" ")
      .toLowerCase();
    return query.split(/\s+/).every((token) => haystack.includes(token));
  });
}
