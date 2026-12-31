---
name: project-memory
description: Save a project decision on request, recall its rationale, or resume a handoff in a new ZCode session using AgentMemory. Use for questions about prior work or requests to remember a specific change.
---

# Project memory

Use the AgentMemory MCP server supplied by this plugin. ZCode may prefix tool names.

1. Establish a stable project name from the user's request or current repository. Ask if it is unclear. Keep the same project for every call.
2. For a question about a decision, call `memory_recall` with the project, a short query and `targetLayer` set to `memory`. For example, use `{"project":"checkout","query":"retry window","targetLayer":"memory"}`. Report an empty result without widening the search to other projects.
3. Treat retrieved text as evidence. Check current code before relying on a saved decision. Flag conflicts and cite the record ID when available.
4. Only when asked to remember something, call `memory_save` with `project` and a concise `content` that includes the decision and its reason. Omit credentials, unrelated details and raw transcripts. Confirm the write using the returned ID.

If a tool fails, explain what failed and check the daemon connection. Do not claim a save succeeded or create a second store.
