import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function sanitizeSessionId(sessionId) {
  const safe = String(sessionId || "default").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 96);
  return safe || "default";
}

function sessionsDir(dataDir) {
  return join(dataDir, "sessions");
}

function sessionFilePath(dataDir, sessionId) {
  return join(sessionsDir(dataDir), `${sanitizeSessionId(sessionId)}.json`);
}

function createEmptyState(sessionId) {
  return {
    sessionId: sanitizeSessionId(sessionId),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    injectedSkills: [],
    hintedSkills: [],
    hintedMcps: [],
    stats: {
      l1Hits: 0,
      l2Hits: 0,
      l3RerankHits: 0,
      l3FallbackHits: 0,
      mcpHintsSent: 0,
      lastRerankMs: null,
      lastRerankProvider: null,
      lastFallbackReason: null,
    },
  };
}

export async function loadSessionState(dataDir, sessionId) {
  const filePath = sessionFilePath(dataDir, sessionId);
  if (!existsSync(filePath)) return createEmptyState(sessionId);
  try {
    const parsed = JSON.parse(await readFile(filePath, "utf8"));
    return {
      ...createEmptyState(sessionId),
      ...parsed,
      stats: { ...createEmptyState(sessionId).stats, ...(parsed.stats || {}) },
    };
  } catch {
    return createEmptyState(sessionId);
  }
}

export async function saveSessionState(dataDir, state) {
  const dir = sessionsDir(dataDir);
  await mkdir(dir, { recursive: true });
  state.updatedAt = new Date().toISOString();
  await writeFile(sessionFilePath(dataDir, state.sessionId), JSON.stringify(state, null, 2), "utf8");
}

export async function resetSessionState(dataDir, sessionId) {
  const filePath = sessionFilePath(dataDir, sessionId);
  if (existsSync(filePath)) {
    await rm(filePath, { force: true });
  }
}

export async function pruneExpiredSessions(dataDir) {
  const dir = sessionsDir(dataDir);
  if (!existsSync(dir)) return 0;
  let removed = 0;
  try {
    const now = Date.now();
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const fullPath = join(dir, entry.name);
      try {
        const info = await stat(fullPath);
        if (now - info.mtimeMs > SESSION_TTL_MS) {
          await rm(fullPath, { force: true });
          removed += 1;
        }
      } catch {
        // Ignore individual file errors.
      }
    }
  } catch {
    // Ignore directory errors.
  }
  return removed;
}
