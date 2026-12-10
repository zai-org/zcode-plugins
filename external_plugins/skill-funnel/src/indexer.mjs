import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

const DEFAULT_MCP_HINTS = {
  github: {
    description: "GitHub MCP tools for repositories, pull requests, issues, and workflow runs.",
    keywords: ["github", "pull request", "github issue", "pr review"],
  },
  context7: {
    description: "Context7 MCP tools for querying up-to-date library and framework documentation.",
    keywords: ["context7", "library docs", "api docs", "official docs"],
  },
  playwright: {
    description: "Playwright MCP tools for headless browser automation and page inspection.",
    keywords: ["playwright", "browser automation", "headless browser"],
  },
  "plugin:jev-decisions:jev": {
    description: "TypeSafe Jev calibrated judgment tools for verification, screening, reranking, and completion gates.",
    keywords: ["jev", "jev_", "verify claims", "screen untrusted", "completion gate", "calibrated probability"],
  },
};

function stripQuotes(value) {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseListValue(raw) {
  if (Array.isArray(raw)) {
    return raw.map((item) => stripQuotes(String(item))).filter(Boolean);
  }
  if (typeof raw !== "string") return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    return trimmed
      .slice(1, -1)
      .split(",")
      .map((item) => stripQuotes(item))
      .filter(Boolean);
  }
  return trimmed
    .split(",")
    .map((item) => stripQuotes(item))
    .filter(Boolean);
}

export function parseSkillMarkdown(content, fallbackName) {
  const normalized = content.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return {
      frontmatter: { name: fallbackName, description: "" },
      body: normalized.trim(),
    };
  }
  const endMarker = normalized.indexOf("\n---", 4);
  if (endMarker < 0) {
    return {
      frontmatter: { name: fallbackName, description: "" },
      body: normalized.trim(),
    };
  }
  const rawBlock = normalized.slice(4, endMarker);
  let bodyStart = endMarker + 4;
  if (normalized[bodyStart] === "\n") bodyStart += 1;
  const body = normalized.slice(bodyStart).trim();

  const lines = rawBlock.split("\n");
  const fields = {};
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim() || /^\s*#/.test(line)) {
      i += 1;
      continue;
    }
    const keyMatch = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!keyMatch) {
      i += 1;
      continue;
    }
    const key = keyMatch[1];
    const rest = keyMatch[2].trim();

    if (rest === ">" || rest === "|" || rest === ">-" || rest === "|-") {
      const folded = rest.startsWith(">");
      const blockLines = [];
      i += 1;
      while (i < lines.length && (/^\s+/.test(lines[i]) || lines[i].trim() === "")) {
        blockLines.push(lines[i].replace(/^\s{1,4}/, ""));
        i += 1;
      }
      fields[key] = (folded ? blockLines.join(" ").replace(/\s+/g, " ") : blockLines.join("\n")).trim();
      continue;
    }

    if (rest === "") {
      const listItems = [];
      let j = i + 1;
      while (j < lines.length) {
        const sub = lines[j];
        if (!sub.trim()) {
          j += 1;
          continue;
        }
        const itemMatch = sub.match(/^\s+-\s+(.*)$/);
        if (itemMatch) {
          listItems.push(stripQuotes(itemMatch[1]));
          j += 1;
          continue;
        }
        if (/^\s+/.test(sub)) {
          j += 1;
          continue;
        }
        break;
      }
      fields[key] = listItems.length > 0 ? listItems : "";
      i = j;
      continue;
    }

    fields[key] = stripQuotes(rest);
    i += 1;
  }

  return {
    frontmatter: {
      name: typeof fields.name === "string" && fields.name.trim() ? fields.name.trim() : fallbackName,
      description: typeof fields.description === "string" ? fields.description.trim() : "",
      when_to_use: typeof fields.when_to_use === "string" ? fields.when_to_use.trim() : "",
      paths: parseListValue(fields.paths),
      triggers: parseListValue(fields.triggers),
      mcp_servers: parseListValue(fields.mcp_servers),
      mode: typeof fields.mode === "string" && ["auto", "path-only", "manual"].includes(fields.mode.trim())
        ? fields.mode.trim()
        : "auto",
      priority: Number.isFinite(Number(fields.priority)) ? Number(fields.priority) : 0,
    },
    body,
  };
}

const IGNORED_SUBDIRS = new Set([".git", "node_modules", "__pycache__", ".venv", "venv", "dist", "build"]);

async function collectBundledFiles(skillDir, maxFiles = 24, maxDepth = 3) {
  const collected = [];
  async function walk(currentDir, relPrefix, depth) {
    if (depth > maxDepth || collected.length >= maxFiles) return;
    let entries;
    try {
      entries = await readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (collected.length >= maxFiles) break;
      if (entry.name.startsWith(".") || IGNORED_SUBDIRS.has(entry.name)) continue;
      const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (depth === 0 && entry.name.toLowerCase() === "skill.md") continue;
      if (entry.isDirectory()) {
        await walk(join(currentDir, entry.name), relPath, depth + 1);
      } else if (entry.isFile()) {
        collected.push(relPath);
      }
    }
  }
  await walk(skillDir, "", 0);
  const rank = (p) => {
    if (p.startsWith("references/")) return 0;
    if (p.startsWith("templates/")) return 1;
    if (p.startsWith("scripts/")) return 2;
    return 3;
  };
  return collected.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

export async function readSkillFromDir(skillDir, scope, rootPath) {
  const skillFile = join(skillDir, "SKILL.md");
  if (!existsSync(skillFile)) return null;
  let info;
  try {
    info = await stat(skillFile);
  } catch {
    return null;
  }
  const raw = await readFile(skillFile, "utf8");
  const parsed = parseSkillMarkdown(raw, basename(skillDir));
  const fm = parsed.frontmatter;
  const searchSummary = [fm.description, fm.when_to_use].filter(Boolean).join(" — ").slice(0, 360);
  const referenceFiles = await collectBundledFiles(skillDir);

  return {
    id: fm.name,
    name: fm.name,
    description: fm.description,
    whenToUse: fm.when_to_use,
    searchSummary,
    paths: fm.paths,
    triggers: fm.triggers,
    mcpServers: fm.mcp_servers,
    mode: fm.mode,
    priority: fm.priority,
    scope,
    rootPath,
    dir: resolve(skillDir),
    file: resolve(skillFile),
    mtimeMs: Math.round(info.mtimeMs),
    bodyBytes: Buffer.byteLength(parsed.body, "utf8"),
    references: referenceFiles,
  };
}

export async function scanSkillsDirectory(dirPath, scope) {
  if (!dirPath || !existsSync(dirPath)) return [];
  let entries;
  try {
    entries = await readdir(dirPath, { withFileTypes: true });
  } catch {
    return [];
  }
  const found = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const childPath = join(dirPath, entry.name);
    let isDir = entry.isDirectory();
    if (!isDir && entry.isSymbolicLink()) {
      try {
        isDir = (await stat(childPath)).isDirectory();
      } catch {
        isDir = false;
      }
    }
    if (!isDir) continue;
    const record = await readSkillFromDir(childPath, scope, resolve(dirPath));
    if (record) found.push(record);
  }
  return found;
}

export async function discoverMcpHints(config) {
  const hints = [];
  const cliConfigPath = join(config.home, ".zcode", "cli", "config.json");
  let customHints = {};
  const customHintsPath = join(config.home, ".zcode", "lazy-skills", "mcp-hints.json");
  if (existsSync(customHintsPath)) {
    try {
      const parsed = JSON.parse(await readFile(customHintsPath, "utf8"));
      if (parsed && typeof parsed === "object") customHints = parsed;
    } catch {
      customHints = {};
    }
  }

  if (existsSync(cliConfigPath)) {
    try {
      const raw = await readFile(cliConfigPath, "utf8");
      const parsed = JSON.parse(raw.replace(/^\uFEFF/, ""));
      const servers = parsed?.mcp?.servers || {};
      for (const [name, server] of Object.entries(servers)) {
        if (!server || typeof server !== "object") continue;
        if (server.enabled === false) continue;
        if (name === "skill-funnel" || name.endsWith(":skill-funnel")) continue;
        if (server.alwaysLoad === true) continue;
        const meta = customHints[name] || DEFAULT_MCP_HINTS[name] || {
          description: `Deferred MCP server "${name}" (load tools via LocalToolSearch when relevant).`,
          keywords: [name, ...name.split(/[-_:/]+/).filter((part) => part.length >= 2)],
        };
        hints.push({
          id: name,
          serverName: name,
          description: meta.description,
          keywords: Array.isArray(meta.keywords) ? meta.keywords : [name],
          deferred: true,
        });
      }
    } catch {
      // Ignore malformed user config and proceed with skill indexing.
    }
  }

  // Also include enabled plugin MCP hints if configured in customHints or known built-in plugins.
  if (existsSync(cliConfigPath)) {
    try {
      const raw = await readFile(cliConfigPath, "utf8");
      const parsed = JSON.parse(raw.replace(/^\uFEFF/, ""));
      const enabledPlugins = parsed?.plugins?.enabledPlugins || {};
      for (const [pluginKey, enabled] of Object.entries(enabledPlugins)) {
        if (!enabled) continue;
        if (pluginKey.startsWith("jev-decisions@")) {
          const meta = customHints["plugin:jev-decisions:jev"] || DEFAULT_MCP_HINTS["plugin:jev-decisions:jev"];
          hints.push({
            id: "jev",
            serverName: "plugin:jev-decisions:jev",
            description: meta.description,
            keywords: meta.keywords,
            deferred: true,
          });
        }
      }
    } catch {
      // Ignore parse issues.
    }
  }

  return hints;
}

export async function buildIndex(config) {
  const byId = new Map();
  const rootStats = [];
  for (const root of config.roots) {
    const items = await scanSkillsDirectory(root.path, root.scope);
    rootStats.push({ scope: root.scope, path: root.path, count: items.length });
    for (const item of items) {
      if (!byId.has(item.id)) {
        byId.set(item.id, item);
      }
    }
  }
  const skills = [...byId.values()].sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
  const mcpHints = config.enableMcpHints ? await discoverMcpHints(config) : [];
  return {
    version: 1,
    builtAt: new Date().toISOString(),
    projectDir: config.projectDir,
    roots: rootStats,
    skills,
    mcpHints,
  };
}

export async function loadOrRefreshIndex(config, maxAgeMs = 15000) {
  const cachePath = join(config.dataDir, "index-cache.json");
  if (existsSync(cachePath)) {
    try {
      const info = await stat(cachePath);
      if (Date.now() - info.mtimeMs <= maxAgeMs) {
        const cached = JSON.parse(await readFile(cachePath, "utf8"));
        if (cached && cached.projectDir === config.projectDir && Array.isArray(cached.skills)) {
          return cached;
        }
      }
    } catch {
      // Rebuild cache below.
    }
  }
  const fresh = await buildIndex(config);
  try {
    await mkdir(dirname(cachePath), { recursive: true });
    await writeFile(cachePath, JSON.stringify(fresh, null, 2), "utf8");
  } catch {
    // Cache persistence is best-effort.
  }
  return fresh;
}

export async function loadSkillBody(skillRecord) {
  const raw = await readFile(skillRecord.file, "utf8");
  return parseSkillMarkdown(raw, skillRecord.name).body;
}
