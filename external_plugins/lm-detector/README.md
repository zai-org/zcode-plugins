# LM Detector (Dubias) — ZCode plugin

Unofficial ZCode plugin for [Dubias](https://github.com/Ikaleio/dubias) (formerly **lm-detector**), the model-fingerprint detector published as [`lmfpd`](https://www.npmjs.com/package/lmfpd) and exposed by the `fpd` command.

The plugin asks a model to write about 300 integers from 1–355, compares the number distribution with a reference bank, and ranks the closest known models. It is useful when a relay, proxy, or third-party API may return a different model than the one advertised.

> This is a community project. It is not affiliated with, endorsed by, or maintained by the Dubias authors or Z.ai. The upstream project is MIT-licensed; see [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).

## Features

- Detect the model behind a live OpenAI Responses, OpenAI Chat Completions, Anthropic Messages, or Google Gemini API.
- Detect providers and models already configured in ZCode, using the base URL and API key saved locally by ZCode.
- Scan up to 8 models sequentially in one request and get a per-model summary.
- Control sample count, rounds, retries, streaming, strict mode, reasoning effort, and service tier.
- Optional tokenizer probe for reference only (it does not change the model ranking).
- Experimental image mode that draws the prompt as a PNG.
- Offline scoring of 1–3 saved replies; no network or API key required.
- Environment diagnostics before the first run.

## Requirements

- ZCode Desktop with plugin support.
- **Node.js 22 or newer** available on the ZCode host. The MCP server is a dependency-free Node script.
- Network access from the host to the npm registry on first use. The plugin runs `npx lmfpd@latest`, which downloads about 37 MB of CLI and reference data.
- Network access to the API you want to test.
- An API key for direct endpoint detection. For `detect_zcode_model`, the key saved in ZCode is used locally.

## Install

### From the official Community marketplace

If this plugin is accepted into the ZCode Community section, open **Plugin Marketplace → Community**, find **LM Detector (Dubias)**, and install it.

### From this repository (Personal marketplace)

1. Open **Plugin Marketplace → Add → Add plugin marketplace**.
2. Enter the repository as `your-github-name/zcode-dubias-detector` (or its Git URL).
3. Open **Personal → zcode-dubias-detector → LM Detector (Dubias)** and click **Install**.
4. Manage or disable it later under **Settings → Plugins**.

After installation, create a new task. Plugin capabilities are loaded into new sessions.

## Usage

The plugin contributes a slash command, a skill, and an MCP server.

### Slash command

```text
/lm-detect <provider> <model>
/lm-detect <baseUrl> <model> [apiKey]
```

Examples:

```text
/lm-detect my-provider my-model
/lm-detect https://api.example.com/v1 gpt-6.2-sol
```

### Ask the agent

- “用 lm-detector 检测 ZCode 里「my-provider」的 my-model 是不是真的。”
- “扫描「my-provider」的两个已配置模型，比较实际返回的模型。”
- “检测 https://api.example.com/v1 的 gpt-6.2-sol，协议 chatcompletion。”
- “离线分析这 3 段回答，每段约 300 个整数。”

### MCP tools

| Tool | Purpose |
| --- | --- |
| `list_zcode_models` | List providers, protocols, base URLs, and model IDs configured in ZCode. Never returns API keys. |
| `detect_zcode_model` | Detect one or more models using a ZCode provider's saved base URL, protocol, and API key. |
| `detect_model` | Detect an arbitrary endpoint with explicit `baseUrl`, `model`, and `apiKey`. |
| `analyze_outputs` | Score 1–3 saved replies offline. |
| `check_environment` | Check Node, npx, and whether the `lmfpd` CLI can start. |

Typical direct detection:

```json
{
  "baseUrl": "https://api.example.com/v1",
  "model": "gpt-6.2-sol",
  "api": "chatcompletion",
  "count": 3,
  "repeat": 1,
  "retries": 1
}
```

Typical ZCode-configured detection:

```json
{
  "provider": "my-provider",
  "model": ["my-model", "my-model-b"],
  "count": 3
}
```

## How it works

Each sample asks the model to produce a sequence of integers from 1 to 355. Models differ in their preferred values, ranges, last digits, and transition patterns. Dubias compares the reply with a reference bank and returns the closest candidates.

The result is a **closed-set ranking**, not an identity proof:

- An out-of-bank model still receives a nearest-neighbor guess.
- Calibrated confidence requires three valid samples. One or two samples produce a ranking without confidence.
- A small gap between the top candidates means the fingerprint is not decisive.
- The tokenizer probe is reference only and never changes the ranking.
- Use this alongside billing records, response metadata, and the provider's own documentation.

## ZCode-configured providers

`list_zcode_models` and `detect_zcode_model` read the local ZCode provider configuration from:

```text
~/.zcode/v2/provider_config.json
```

If that file is unavailable, the plugin falls back to `config.json` in the same directory. The plugin does not modify ZCode configuration and does not switch the active model.

Set `LM_DETECTOR_ZCODE_DIR` to point at a different configuration directory containing `provider_config.json` or `config.json`.

## Security and privacy

- API keys are read from the arguments or from `FPD_API_KEY` / `API_KEY` for direct detection, or from the local ZCode configuration for `detect_zcode_model`.
- Keys are passed to the child `fpd` process through environment variables, not command-line arguments, and are redacted from tool output.
- Keys are never written to disk, logs, or the final report.
- `list_zcode_models` returns provider names, base URLs, protocols, and model IDs, but never key values.
- The plugin has no telemetry.
- Offline analysis writes a temporary input file and deletes it after the run.
- The plugin executes the third-party `lmfpd` npm package through `npx`. To pin a version, set `FPD_PACKAGE=lmfpd@<version>`; to use a local executable or `bin/fpd.js`, set `FPD_BIN`.

Network destinations:

- npm registry / npm cache on first run and when `npx` resolves `lmfpd@latest`;
- the API endpoint you ask the plugin to test.

The plugin sets `FPD_NO_UPDATE_CHECK=1` and `NO_UPDATE_NOTIFIER=1` for child processes, so the upstream CLI does not perform its own update check during plugin runs.

## Request volume and cost

Approximate requests per model:

```text
count × (1 + retries) × repeat
```

- `count` defaults to 3.
- `retries` defaults to 1 and applies only to invalid samples (HTTP errors, timeouts, refusals, truncation, too few numbers).
- `repeat` defaults to 1.
- `tokenizer: true` adds about 12 short requests.
- Multi-model detection multiplies the total by the number of models.

Every request is a real request to the selected provider and may be billed. The plugin does not retry successful samples.

## Configuration reference

| Variable | Purpose |
| --- | --- |
| `FPD_API_KEY` / `API_KEY` | API key fallback for `detect_model`. |
| `FPD_BIN` | Path to a local `fpd` executable or `bin/fpd.js`; skips `npx`. |
| `FPD_PACKAGE` | npm spec to execute, default `lmfpd@latest`. |
| `FPD_NPX_JS` | Path to npm's `npx-cli.js` when automatic detection fails. |
| `LM_DETECTOR_ZCODE_DIR` | Directory containing ZCode `provider_config.json` / `config.json`. |

## Limitations

- Closed-set ranking; not a proof of identity.
- The reference bank was sampled with text prompts. Image mode is experimental and may shift results.
- Models that refuse the challenge, are heavily filtered, or truncate the reply produce no usable sample.
- The plugin needs Node.js and network access; it is not a pure-Python or zero-dependency binary.
- The upstream package and reference bank change over time; results may change between versions.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| CLI cannot start | Run `check_environment`; verify Node ≥ 22, npm registry access, and `FPD_BIN` if set. |
| 401 / 403 | Verify the key, model name, and provider entitlement. |
| 404 / 400 | Try another protocol (`chatcompletion`, `message`, `gemini`); verify the base URL and `/v1` or `/v1beta` path. |
| Timeout | Increase `timeoutSeconds`, disable streaming, or keep retries enabled. |
| Too few valid numbers | The model may have refused or been truncated; try another model name or increase retries. |
| No ZCode provider found | Run `list_zcode_models`; set `LM_DETECTOR_ZCODE_DIR` if ZCode uses a different config directory. |
| Provider has no key | It may use OAuth; use `detect_model` with an explicit key. |

## Development

The MCP server is a single dependency-free ES module:

```text
mcp/server.mjs
```

Check its syntax:

```bash
node --check mcp/server.mjs
```

For local marketplace testing, point a ZCode marketplace entry at this directory, refresh the market, and reinstall/update the plugin. Plugin capabilities load in a new task.

## Upstream and license

- Upstream: [Ikaleio/dubias](https://github.com/Ikaleio/dubias) (formerly `Ikaleio/lm-detector`), MIT, Copyright (c) 2026 xqy2006.
- npm package: [`lmfpd`](https://www.npmjs.com/package/lmfpd), same project.
- This plugin is an unofficial wrapper. It does not bundle upstream source code; it invokes the published CLI at runtime.
- Plugin license: MIT. See [LICENSE](./LICENSE) and [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).

Version: 0.3.0
