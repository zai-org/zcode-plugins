import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

function readKeyFromLocalEnvFile(home, varName) {
  const envPath = join(home, ".zcode", "skill-funnel.env");
  if (!existsSync(envPath)) return "";
  try {
    const lines = readFileSync(envPath, "utf8").split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const cleaned = line.startsWith("export ") ? line.slice(7).trim() : line;
      const eq = cleaned.indexOf("=");
      if (eq <= 0) continue;
      const key = cleaned.slice(0, eq).trim();
      if (key !== varName) continue;
      let val = cleaned.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      return val.trim();
    }
  } catch {
    return "";
  }
  return "";
}

function parseNumber(raw, fallback, min, max) {
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function parseBoolean(raw, fallback) {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const lowered = String(raw).trim().toLowerCase();
  if (lowered === "true" || lowered === "1" || lowered === "yes") return true;
  if (lowered === "false" || lowered === "0" || lowered === "no") return false;
  return fallback;
}

export function resolvePluginDataDir(env = process.env) {
  const fromEnv = env.ZCODE_PLUGIN_DATA || env.CLAUDE_PLUGIN_DATA;
  if (fromEnv && fromEnv.trim()) return resolve(fromEnv.trim());
  return join(homedir(), ".zcode", "local-plugins", ".skill-funnel-data");
}

export function loadConfig(env = process.env, projectDir = "") {
  const home = homedir();
  const providerRaw = (env.SKILL_FUNNEL_RERANK_PROVIDER || "jev").trim().toLowerCase();
  const rerankProvider = ["jev", "openai-compatible", "none"].includes(providerRaw) ? providerRaw : "jev";
  const extraDirs = (env.SKILL_FUNNEL_EXTRA_SKILL_DIRS || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => (item.startsWith("~/") ? join(home, item.slice(2)) : resolve(item)));

  const resolvedProjectDir = projectDir
    ? resolve(projectDir)
    : (env.ZCODE_PROJECT_DIR || env.CLAUDE_PROJECT_DIR || "").trim()
      ? resolve((env.ZCODE_PROJECT_DIR || env.CLAUDE_PROJECT_DIR).trim())
      : "";

  const roots = [];
  if (resolvedProjectDir) {
    roots.push({ scope: "project", path: join(resolvedProjectDir, ".zcode", "lazy-skills") });
  }
  roots.push({ scope: "user-lazy", path: join(home, ".zcode", "lazy-skills") });
  roots.push({ scope: "user-agents", path: join(home, ".agents", "skills") });
  for (const dir of extraDirs) {
    roots.push({ scope: "extra", path: dir });
  }

  return {
    home,
    projectDir: resolvedProjectDir,
    dataDir: resolvePluginDataDir(env),
    roots,
    rerankProvider,
    typesafeApiKey: (
      env.SKILL_FUNNEL_TYPESAFE_API_KEY ||
      env.TYPESAFE_API_KEY ||
      readKeyFromLocalEnvFile(home, "TYPESAFE_API_KEY") ||
      ""
    ).trim(),
    typesafeBaseUrl: (env.TYPESAFE_BASE_URL || "https://api.typesafe.ai").trim(),
    jevModel: (env.JEV_MCP_MODEL || "jev-latest").trim(),
    localLlmBaseUrl: (env.SKILL_FUNNEL_LOCAL_LLM_BASE_URL || "").trim(),
    localLlmApiKey: (env.SKILL_FUNNEL_LOCAL_LLM_API_KEY || "").trim(),
    localLlmModel: (env.SKILL_FUNNEL_LOCAL_LLM_MODEL || "").trim(),
    rerankTimeoutMs: parseNumber(env.SKILL_FUNNEL_RERANK_TIMEOUT_MS, 5500, 300, 15000),
    autoInjectThreshold: parseNumber(env.SKILL_FUNNEL_AUTO_INJECT_THRESHOLD, 0.75, 0.1, 0.99),
    hintThreshold: parseNumber(env.SKILL_FUNNEL_HINT_THRESHOLD, 0.35, 0.05, 0.95),
    enableMcpHints: parseBoolean(env.SKILL_FUNNEL_ENABLE_MCP_HINTS, true),
    maxInjectBytes: 12 * 1024,
    maxSingleBodyBytes: 6 * 1024,
    maxAutoBodiesPerTurn: 2,
    maxHintsPerTurn: 4,
    candidateLimit: 80,
  };
}
