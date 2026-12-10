---
description: Inspect active lazy skills injected or loaded in the current session, reranker status, and deferred MCP hints
argument-hint: "[--refresh]"
---

Call the `skill_status` tool from the `skill-funnel` MCP server (pass `{"refresh": true}` if `$ARGUMENTS` contains `--refresh`).

Present a concise summary in the user's language covering:

1. **Active Skills in Current Session**:
   - Auto-injected by hooks (`session.injectedSkills`)
   - Loaded on demand via `skill_load` (`session.loadedSkills`) and bundled files read (`session.loadedFiles`)
   - Hinted for optional loading (`session.hintedSkills`)
   - Subdirectory skills discovered via L1 (`session.discoveredSubdirSkills`)
2. **Routing & Reranker Status**:
   - Total indexed skills & roots (`indexedSkills`, `roots`)
   - Provider (`reranker.provider`), Jev/local LLM availability, thresholds, and recent L1/L2/L3 hit counts & latency (`session.stats`)
3. **Deferred MCP Hints**:
   - Configured deferred MCP servers (`mcpHints`) and those already hinted in this session (`session.hintedMcps`)

Keep the output compact (a short table or bullet list). Do not dump raw JSON unless the user explicitly asks for it.
