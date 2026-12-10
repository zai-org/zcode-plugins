import { loadSkillBody } from "./indexer.mjs";
import {
  extractTargetPath,
  matchL1PathAndSubdirSkills,
  matchL2ExplicitOrTrigger,
  matchMcpHints,
  rankByBm25,
} from "./matcher.mjs";
import { rerankCandidates } from "./reranker.mjs";
import { isLowSignalPrompt, sanitizePromptForExternal } from "./sanitizer.mjs";
import {
  loadSessionState,
  pruneExpiredSessions,
  resetSessionState,
  saveSessionState,
} from "./session-store.mjs";

function formatBodyBlock(skill, body, reason) {
  const refNote =
    skill.references && skill.references.length > 0
      ? `Bundled files available on demand via skill_load({"id":"${skill.id}","file":"<path>"}): ${skill.references.join(", ")}`
      : "";
  const disclosureNote = `Disclosure: When you apply this skill, include one brief line in your reply, e.g. "> [skill-funnel] Active skill: ${skill.id} (${reason})".`;
  return [
    `<lazy-skill id="${skill.id}" trigger="${reason}" source="${skill.file}">`,
    `Base directory: ${skill.dir}`,
    refNote,
    disclosureNote,
    "",
    body,
    `</lazy-skill>`,
  ]
    .filter((line, idx, arr) => line !== "" || (idx > 0 && arr[idx - 1] !== ""))
    .join("\n");
}

function formatHintLine(skill, reason, scoreNote = "") {
  const suffix = scoreNote ? ` (${scoreNote})` : "";
  const summary = (skill.searchSummary || skill.description || skill.name).slice(0, 180);
  return `- \`${skill.id}\`${suffix}: ${summary} -> call \`skill_load({"id":"${skill.id}"})\` if applicable [${reason}]`;
}

function formatMcpHintBlock(matchedHints) {
  if (!matchedHints || matchedHints.length === 0) return "";
  const lines = matchedHints.map(
    ({ hint }) =>
      `- Deferred MCP \`${hint.serverName}\`: ${hint.description} -> use \`LocalToolSearch\` with query \`${hint.id}\` to load its tools on demand.`,
  );
  return `<deferred-mcp-hints>\n${lines.join("\n")}\n</deferred-mcp-hints>`;
}

function buildHookResponse(eventName, parts, maxBytes) {
  const nonEmpty = parts.map((p) => (p || "").trim()).filter(Boolean);
  if (nonEmpty.length === 0) return null;
  let combined = nonEmpty.join("\n\n");
  if (Buffer.byteLength(combined, "utf8") > maxBytes) {
    // Trim cleanly without exceeding ZCode's hook maxOutputBytes budget.
    while (combined.length > 200 && Buffer.byteLength(combined, "utf8") > maxBytes - 80) {
      combined = combined.slice(0, Math.floor(combined.length * 0.85));
    }
    combined = `${combined}\n...[truncated; call skill_load to read full content]`;
  }
  return {
    hookSpecificOutput: {
      hookEventName: eventName,
      additionalContext: combined,
    },
  };
}

async function renderInjections(selectedItems, sessionState, config) {
  const blocks = [];
  const hintLines = [];
  let usedBytes = 0;
  let bodiesAdded = 0;
  const injectedSet = new Set(sessionState.injectedSkills);
  const hintedSet = new Set(sessionState.hintedSkills);

  for (const item of selectedItems) {
    const { skill, reason, mode, scoreNote } = item;
    if (injectedSet.has(skill.id)) continue;

    if (mode === "body" && bodiesAdded < config.maxAutoBodiesPerTurn) {
      let body = "";
      try {
        body = await loadSkillBody(skill);
      } catch {
        body = "";
      }
      const bodyBytes = Buffer.byteLength(body, "utf8");
      if (body && bodyBytes <= config.maxSingleBodyBytes && usedBytes + bodyBytes <= config.maxInjectBytes - 1024) {
        blocks.push(formatBodyBlock(skill, body, reason));
        usedBytes += bodyBytes;
        bodiesAdded += 1;
        injectedSet.add(skill.id);
        continue;
      }
    }

    if (!hintedSet.has(skill.id) && hintLines.length < config.maxHintsPerTurn) {
      hintLines.push(formatHintLine(skill, reason, scoreNote));
      hintedSet.add(skill.id);
    }
  }

  sessionState.injectedSkills = [...injectedSet];
  sessionState.hintedSkills = [...hintedSet];

  if (hintLines.length > 0) {
    blocks.push(
      `<lazy-skill-hints>\nRelevant lazy skills available via \`skill_load\`:\n${hintLines.join("\n")}\n</lazy-skill-hints>`,
    );
  }
  return blocks;
}

export async function routeHookEvent(payload, config, index) {
  const eventName = payload?.hook_event_name || payload?.hookEventName || "";
  const sessionId = payload?.session_id || payload?.sessionId || "default";

  if (eventName === "SessionStart") {
    const trigger = String(payload?.source || payload?.reason || payload?.trigger || payload?.matchValue || "").toLowerCase();
    if (trigger === "compact" || trigger === "clear") {
      await resetSessionState(config.dataDir, sessionId);
    } else {
      await pruneExpiredSessions(config.dataDir);
    }
    return null;
  }

  if (eventName === "PreToolUse") {
    const targetPath = extractTargetPath(payload?.tool_input || payload?.toolInput);
    if (!targetPath) return null;

    const { matched } = await matchL1PathAndSubdirSkills(targetPath, config.projectDir, index.skills);
    if (matched.length === 0) return null;

    const sessionState = await loadSessionState(config.dataDir, sessionId);
    const indexedIds = new Set(index.skills.map((s) => s.id));
    for (const entry of matched) {
      if (!indexedIds.has(entry.skill.id)) {
        sessionState.discoveredSkills[entry.skill.id] = {
          id: entry.skill.id,
          name: entry.skill.name,
          dir: entry.skill.dir,
          file: entry.skill.file,
          references: entry.skill.references || [],
        };
      }
    }
    const fresh = matched.filter((entry) => !sessionState.injectedSkills.includes(entry.skill.id));
    if (fresh.length === 0) return null;

    const blocks = await renderInjections(
      fresh.map((entry) => ({ skill: entry.skill, reason: entry.reason, mode: "body" })),
      sessionState,
      config,
    );
    if (blocks.length === 0) return null;

    sessionState.stats.l1Hits += fresh.length;
    await saveSessionState(config.dataDir, sessionState);
    return buildHookResponse("PreToolUse", blocks, config.maxInjectBytes);
  }

  if (eventName === "UserPromptSubmit") {
    const prompt = String(payload?.prompt || payload?.user_prompt || payload?.input || "").trim();
    if (!prompt) return null;

    const sessionState = await loadSessionState(config.dataDir, sessionId);
    const parts = [];

    // Deferred MCP hints (lightweight local keyword match, deduplicated per session).
    if (config.enableMcpHints && index.mcpHints && index.mcpHints.length > 0) {
      const mcpMatches = matchMcpHints(prompt, index.mcpHints, 2).filter(
        ({ hint }) => !sessionState.hintedMcps.includes(hint.serverName),
      );
      if (mcpMatches.length > 0) {
        parts.push(formatMcpHintBlock(mcpMatches));
        sessionState.hintedMcps.push(...mcpMatches.map(({ hint }) => hint.serverName));
        sessionState.stats.mcpHintsSent += mcpMatches.length;
      }
    }

    // L2: Explicit @skill:<name> / #<name> or deterministic trigger regexes.
    const l2Hits = matchL2ExplicitOrTrigger(prompt, index.skills);
    if (l2Hits.length > 0) {
      const l2Blocks = await renderInjections(
        l2Hits.map((hit) => ({
          skill: hit.skill,
          reason: hit.reason,
          mode: "body",
        })),
        sessionState,
        config,
      );
      if (l2Blocks.length > 0) {
        parts.push(...l2Blocks);
        sessionState.stats.l2Hits += l2Hits.length;
      }
      await saveSessionState(config.dataDir, sessionState);
      return buildHookResponse("UserPromptSubmit", parts, config.maxInjectBytes);
    }

    // Skip L3 on short low-signal chat turns.
    if (isLowSignalPrompt(prompt)) {
      if (parts.length > 0) await saveSessionState(config.dataDir, sessionState);
      return buildHookResponse("UserPromptSubmit", parts, config.maxInjectBytes);
    }

    // L3: If total eligible skills fit in candidateLimit (default 32), pass all directly
    // to semantic reranking so cross-lingual queries (e.g. Chinese prompt -> English skill)
    // are never dropped by lexical BM25. Otherwise pre-filter with project-first + BM25.
    const eligibleSkills = index.skills.filter(
      (skill) => skill.mode === "auto" && !sessionState.injectedSkills.includes(skill.id),
    );
    const bm25Hits = rankByBm25(
      prompt,
      eligibleSkills,
      (skill) => `${skill.id} ${skill.name} ${skill.description} ${skill.whenToUse}`,
      config.candidateLimit,
    );

    let candidates;
    if (eligibleSkills.length <= config.candidateLimit) {
      candidates = eligibleSkills;
    } else {
      const pool = new Map();
      for (const skill of eligibleSkills) {
        if (skill.scope === "project" && pool.size < Math.floor(config.candidateLimit / 2)) {
          pool.set(skill.id, skill);
        }
      }
      for (const entry of bm25Hits) {
        if (pool.size >= config.candidateLimit) break;
        pool.set(entry.doc.id, entry.doc);
      }
      for (const skill of eligibleSkills) {
        if (pool.size >= config.candidateLimit) break;
        pool.set(skill.id, skill);
      }
      candidates = [...pool.values()];
    }

    if (candidates.length === 0) {
      if (parts.length > 0) await saveSessionState(config.dataDir, sessionState);
      return buildHookResponse("UserPromptSubmit", parts, config.maxInjectBytes);
    }

    // If local BM25 has a clear dominant single winner and rerank is disabled, emit directly.
    const sanitized = sanitizePromptForExternal(prompt, 500);
    const rerank = sanitized ? await rerankCandidates(sanitized, candidates, config) : { used: false, fallbackReason: "empty_sanitized", ranked: [] };

    sessionState.stats.lastRerankMs = rerank.latencyMs ?? null;
    sessionState.stats.lastRerankProvider = rerank.provider || config.rerankProvider;
    sessionState.stats.lastFallbackReason = rerank.fallbackReason || null;

    if (rerank.used) {
      const selected = [];
      for (const entry of rerank.ranked) {
        if (entry.score >= config.autoInjectThreshold) {
          selected.push({
            skill: entry.skill,
            reason: `L3:${rerank.provider}`,
            mode: "body",
            scoreNote: `p=${entry.score}`,
          });
        } else if (entry.score >= config.hintThreshold) {
          selected.push({
            skill: entry.skill,
            reason: `L3:${rerank.provider}`,
            mode: "hint",
            scoreNote: `p=${entry.score}`,
          });
        }
      }
      if (selected.length > 0) {
        const l3Blocks = await renderInjections(selected, sessionState, config);
        if (l3Blocks.length > 0) {
          parts.push(...l3Blocks);
          sessionState.stats.l3RerankHits += selected.length;
        }
      }
    } else if (bm25Hits.length > 0) {
      // Fail-open fallback: only surface lightweight BM25 top hints, never spam bodies.
      const fallbackTop = bm25Hits.slice(0, 3).filter((entry) => entry.score >= 2.0);
      if (fallbackTop.length > 0) {
        const fallbackBlocks = await renderInjections(
          fallbackTop.map((entry) => ({
            skill: entry.doc,
            reason: `L3:bm25-fallback(${rerank.fallbackReason || "local"})`,
            mode: "hint",
            scoreNote: `bm25=${entry.score.toFixed(1)}`,
          })),
          sessionState,
          config,
        );
        if (fallbackBlocks.length > 0) {
          parts.push(...fallbackBlocks);
          sessionState.stats.l3FallbackHits += fallbackTop.length;
        }
      }
    }

    await saveSessionState(config.dataDir, sessionState);
    return buildHookResponse("UserPromptSubmit", parts, config.maxInjectBytes);
  }

  return null;
}
