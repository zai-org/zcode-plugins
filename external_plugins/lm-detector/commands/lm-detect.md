---
description: 检测一个 API 或 ZCode 已配置模型背后实际提供的大模型
argument-hint: "[provider model... | baseUrl model... [apiKey] | 保存的回答]"
skills: lm-detector
---

Use the `lm-detector` skill for this request.

Arguments: $ARGUMENTS

Choose the path from the arguments:

- **Provider + one or more models, no endpoint at all, or the user refers to models configured in ZCode**
  (for example `my-provider my-model`): call `list_zcode_models` first if the provider name or
  model ID is uncertain, then call `detect_zcode_model` with `provider`, `model` (a string or array),
  and `count: 3`. This reads the base URL, protocol and stored API key from the local ZCode config;
  never ask for the key and never print it.
- **A base URL and one or more model names** (for example `https://api.example.com/v1 gpt-6.2-sol`):
  call `detect_model` with that base URL, the model(s), `count: 3`, and the protocol that matches the
  endpoint (`responses`, `chatcompletion`, `message`, or `gemini`). If no API key is supplied, ask the
  user to set `FPD_API_KEY` (or `API_KEY`) rather than pasting it into the chat.
- **1-3 saved replies containing many integers**: call `analyze_outputs` (offline, no key needed).

Notes:

- Multiple models run sequentially and cost one full detection each; keep the list short unless the
  user asked for a scan.
- Retries default to 1 extra attempt per invalid sample; pass `retries: 0` when the user wants to
  minimize cost, or a higher value for flaky relays.
- `image: true` is experimental and only for vision-capable models.
- Local Codex CLI detection is not available through MCP; point the user to
  `npx lmfpd@latest --codex-cli -m <model>`.

Report the provider/endpoint, requested model(s), protocol, valid sample count, the most likely model,
confidence, the runner-up, retries, and the closed-set caveat. For a batch, summarize each model
separately. If the tool fails, run `check_environment` first and then explain the concrete next step
from the skill's troubleshooting table.
