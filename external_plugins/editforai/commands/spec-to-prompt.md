---
description: Build a screenshot change prompt from an EditForAI spec.json export
argument-hint: <path-to-spec.json>
---

Use the `editforai_spec_to_prompt` MCP tool from the `editforai` plugin to convert the exported EditForAI spec at `$ARGUMENTS` into a complete screenshot change prompt.

If `$ARGUMENTS` is empty, ask the user for the `spec.json` path, or locate an EditForAI export in the project (its `schema` is `editforai/v1` or `editforai/v2`). Pass the file path to the tool.

Show the full returned prompt to the user in a Markdown code block. If the user asked to implement the screenshot changes, use that prompt as the task brief. Do not invent annotations that are not present in the spec.
