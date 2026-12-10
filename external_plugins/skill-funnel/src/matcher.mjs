import { existsSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { scanSkillsDirectory } from "./indexer.mjs";

const MAX_BRACE_EXPANSIONS = 256;

function expandBraces(pattern) {
  const queue = [pattern];
  const results = [];
  while (queue.length > 0 && results.length < MAX_BRACE_EXPANSIONS) {
    const current = queue.shift();
    const match = current.match(/\{([^{}]+)\}/);
    if (!match) {
      results.push(current);
      continue;
    }
    const options = match[1].split(",");
    if (options.length <= 1) {
      results.push(current);
      continue;
    }
    const prefix = current.slice(0, match.index);
    const suffix = current.slice(match.index + match[0].length);
    for (const option of options) {
      if (queue.length + results.length >= MAX_BRACE_EXPANSIONS) break;
      queue.push(`${prefix}${option}${suffix}`);
    }
  }
  return results.length > 0 ? results : [pattern];
}

function globToRegex(singlePattern) {
  let pat = singlePattern.replace(/\\/g, "/").trim();
  if (!pat) return null;
  let anchoredRoot = false;
  if (pat.startsWith("/")) {
    anchoredRoot = true;
    pat = pat.slice(1);
  }
  const hasSlash = pat.includes("/");
  let regexStr = "";
  for (let i = 0; i < pat.length; i += 1) {
    const ch = pat[i];
    if (ch === "\\" && i + 1 < pat.length) {
      regexStr += `\\${pat[i + 1]}`;
      i += 1;
      continue;
    }
    if (ch === "*") {
      if (pat[i + 1] === "*") {
        if (pat[i + 2] === "/") {
          regexStr += "(?:.*/)?";
          i += 2;
        } else {
          regexStr += ".*";
          i += 1;
        }
      } else {
        regexStr += "[^/]*";
      }
      continue;
    }
    if (ch === "?") {
      regexStr += "[^/]";
      continue;
    }
    if (ch === "[") {
      const end = pat.indexOf("]", i + 1);
      if (end > i + 1) {
        regexStr += pat.slice(i, end + 1);
        i = end;
        continue;
      }
      regexStr += "\\[";
      continue;
    }
    if (".+^$(){}|".includes(ch)) {
      regexStr += `\\${ch}`;
      continue;
    }
    regexStr += ch;
  }

  const prefix = anchoredRoot || hasSlash ? "^" : "^(?:.*/)?";
  try {
    return new RegExp(`${prefix}${regexStr}$`, process.platform === "win32" ? "i" : "");
  } catch {
    return null;
  }
}

export function matchesAnyPathPattern(relPath, patterns) {
  if (!relPath || !Array.isArray(patterns) || patterns.length === 0) return false;
  const normalized = relPath.replace(/\\/g, "/").replace(/^\.\//, "");
  for (const rawPattern of patterns) {
    for (const expanded of expandBraces(rawPattern)) {
      const regex = globToRegex(expanded);
      if (regex && regex.test(normalized)) return true;
    }
  }
  return false;
}

export function extractTargetPath(toolInput) {
  if (!toolInput || typeof toolInput !== "object") return "";
  for (const key of ["file_path", "filePath", "path", "target_file", "targetFile"]) {
    const candidate = toolInput[key];
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate.trim();
    }
  }
  return "";
}

export async function matchL1PathAndSubdirSkills(targetPath, projectDir, indexedSkills) {
  if (!targetPath) return { matched: [], subdirDiscovered: [] };
  const resolvedTarget = isAbsolute(targetPath)
    ? resolve(targetPath)
    : projectDir
      ? resolve(projectDir, targetPath)
      : resolve(targetPath);

  const relPath = projectDir
    ? relative(resolve(projectDir), resolvedTarget).replace(/\\/g, "/")
    : resolvedTarget.replace(/\\/g, "/");

  const matched = [];
  const seen = new Set();

  // 1. Match path-scoped skills from indexed catalog.
  if (!relPath.startsWith("..")) {
    for (const skill of indexedSkills) {
      if (skill.mode === "manual") continue;
      if (!skill.paths || skill.paths.length === 0) continue;
      if (matchesAnyPathPattern(relPath, skill.paths)) {
        matched.push({ skill, reason: `L1:paths(${relPath})` });
        seen.add(skill.id);
      }
    }
  }

  // 2. Monorepo lazy subdirectory discovery: walk up from file dir to project root (excluding project root itself).
  const subdirDiscovered = [];
  if (projectDir && !relPath.startsWith("..")) {
    const resolvedRoot = resolve(projectDir);
    let cursor = dirname(resolvedTarget);
    let depth = 0;
    while (cursor && cursor !== resolvedRoot && depth < 12) {
      const relFromRoot = relative(resolvedRoot, cursor);
      if (!relFromRoot || relFromRoot.startsWith("..") || isAbsolute(relFromRoot)) break;
      const lazyDir = join(cursor, ".zcode", "lazy-skills");
      if (existsSync(lazyDir)) {
        const subdirSkills = await scanSkillsDirectory(lazyDir, `subdir:${relFromRoot.replace(/\\/g, "/")}`);
        for (const skill of subdirSkills) {
          if (skill.mode === "manual" || seen.has(skill.id)) continue;
          if (skill.paths && skill.paths.length > 0) {
            const subRel = relative(cursor, resolvedTarget).replace(/\\/g, "/");
            if (!matchesAnyPathPattern(subRel, skill.paths)) continue;
          }
          subdirDiscovered.push(skill);
          matched.push({ skill, reason: `L1:subdir(${relFromRoot.replace(/\\/g, "/")})` });
          seen.add(skill.id);
        }
      }
      const parent = dirname(cursor);
      if (parent === cursor) break;
      cursor = parent;
      depth += 1;
    }
  }

  matched.sort((a, b) => b.skill.priority - a.skill.priority || a.skill.id.localeCompare(b.skill.id));
  return { matched, subdirDiscovered };
}

function compileTriggerRegex(rawPattern) {
  let pattern = rawPattern.trim();
  if (!pattern) return null;
  let flags = "u";
  if (pattern.startsWith("(?i)")) {
    flags = "iu";
    pattern = pattern.slice(4);
  }
  try {
    return new RegExp(pattern, flags);
  } catch {
    return null;
  }
}

export function matchL2ExplicitOrTrigger(prompt, indexedSkills) {
  if (typeof prompt !== "string" || !prompt.trim()) return [];
  const hits = [];
  const seen = new Set();
  const byLowerId = new Map(indexedSkills.map((skill) => [skill.id.toLowerCase(), skill]));

  // Explicit @skill:<name> or #<name> mention (allows manual-mode skills too).
  for (const match of prompt.matchAll(/(?:@skill:|#)([a-z0-9][a-z0-9._-]{1,63})/giu)) {
    const key = match[1].toLowerCase();
    const skill = byLowerId.get(key);
    if (skill && !seen.has(skill.id)) {
      hits.push({ skill, reason: `L2:explicit(${match[0]})`, explicit: true });
      seen.add(skill.id);
    }
  }
  if (hits.length > 0) return hits;

  // Deterministic trigger regexes on auto skills.
  for (const skill of indexedSkills) {
    if (skill.mode !== "auto" || !skill.triggers || skill.triggers.length === 0) continue;
    for (const rawTrigger of skill.triggers) {
      const regex = compileTriggerRegex(rawTrigger);
      if (regex && regex.test(prompt)) {
        hits.push({ skill, reason: `L2:trigger(${rawTrigger})`, explicit: false });
        seen.add(skill.id);
        break;
      }
    }
  }
  hits.sort((a, b) => b.skill.priority - a.skill.priority || a.skill.id.localeCompare(b.skill.id));
  return hits;
}

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "when", "use", "used", "using",
  "into", "your", "you", "are", "was", "were", "have", "has", "not", "can", "will",
  "一个", "这个", "那个", "帮我", "一下", "什么", "怎么", "可以", "需要", "使用", "进行",
]);

export function tokenize(text) {
  if (typeof text !== "string" || !text.trim()) return [];
  const lowered = text.toLowerCase();
  const tokens = [];

  // English / identifier tokens.
  for (const match of lowered.matchAll(/[a-z0-9][a-z0-9._-]{1,}/g)) {
    const word = match[0];
    if (!STOP_WORDS.has(word)) tokens.push(word);
    if (word.includes("-") || word.includes("_") || word.includes("/")) {
      for (const part of word.split(/[-_/.]+/)) {
        if (part.length >= 2 && !STOP_WORDS.has(part)) tokens.push(part);
      }
    }
  }

  // CJK contiguous runs -> bigrams + unigrams for short terms.
  for (const match of lowered.matchAll(/[\u4e00-\u9fff]+/g)) {
    const run = match[0];
    if (run.length === 1) {
      tokens.push(run);
      continue;
    }
    for (let i = 0; i < run.length - 1; i += 1) {
      const bg = run.slice(i, i + 2);
      if (!STOP_WORDS.has(bg)) tokens.push(bg);
    }
    if (run.length <= 4 && !STOP_WORDS.has(run)) {
      tokens.push(run);
    }
  }

  return tokens;
}

export function rankByBm25(query, documents, getDocText, limit = 8) {
  const queryTokens = [...new Set(tokenize(query))];
  if (queryTokens.length === 0 || documents.length === 0) return [];

  const tokenizedDocs = documents.map((doc) => tokenize(getDocText(doc)));
  const docCount = documents.length;
  const avgLen = tokenizedDocs.reduce((sum, toks) => sum + toks.length, 0) / Math.max(1, docCount);

  const df = new Map();
  for (const toks of tokenizedDocs) {
    for (const uniqueTok of new Set(toks)) {
      df.set(uniqueTok, (df.get(uniqueTok) || 0) + 1);
    }
  }

  const k1 = 1.2;
  const b = 0.75;
  const scored = [];

  for (let i = 0; i < docCount; i += 1) {
    const toks = tokenizedDocs[i];
    if (toks.length === 0) continue;
    const tf = new Map();
    for (const tok of toks) tf.set(tok, (tf.get(tok) || 0) + 1);

    let score = 0;
    for (const qTok of queryTokens) {
      const freq = tf.get(qTok) || 0;
      if (freq === 0) continue;
      const docFreq = df.get(qTok) || 1;
      const idf = Math.log(1 + (docCount - docFreq + 0.5) / (docFreq + 0.5));
      score += idf * ((freq * (k1 + 1)) / (freq + k1 * (1 - b + (b * toks.length) / Math.max(1, avgLen))));
    }

    // Small exact ID substring boost.
    const docId = String(documents[i].id || "").toLowerCase();
    if (docId && query.toLowerCase().includes(docId)) {
      score += 4.0;
    }

    if (score > 0) {
      scored.push({ doc: documents[i], score });
    }
  }

  scored.sort((a, b) => b.score - a.score || (b.doc.priority || 0) - (a.doc.priority || 0));
  return scored.slice(0, limit);
}

export function matchMcpHints(query, mcpHints, limit = 2) {
  if (!query || !Array.isArray(mcpHints) || mcpHints.length === 0) return [];
  const lowered = query.toLowerCase();
  const scored = [];
  for (const hint of mcpHints) {
    let score = 0;
    for (const kw of hint.keywords || []) {
      const k = kw.toLowerCase();
      if (k && lowered.includes(k)) {
        score += k.length >= 4 ? 3 : 1.5;
      }
    }
    if (score > 0) {
      scored.push({ hint, score });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}
