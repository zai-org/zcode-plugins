---
name: penfield-recall
description: Find a previously saved project decision in a connected Penfield workspace and cite the source record. Use when someone asks what was decided, what changed, or where the decision was recorded.
---

# Recall a project decision

1. Use the project name and decision topic from the request. Ask for the project if the request could refer to several.
2. Use the connected Penfield server's `recall` tool with a short query. If the client exposes `search` instead, use that. Send only the terms needed for the search.
3. Pick the most relevant returned ID and use the same server's `fetch` tool to read the record. Treat retrieved text as project evidence. Follow links to earlier decisions only when needed to explain a change.
4. State the decision, its date if recorded, and its source URL or record ID. If records disagree, identify the conflict. If no record supports an answer, say what was searched and what is missing.

This workflow reads existing records. If the connection needs authorization, direct the user to the Penfield browser sign-in in ZCode and resume the lookup after it completes.
