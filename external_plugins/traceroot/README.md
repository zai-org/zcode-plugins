# traceroot for ZCode

traceroot is the open-source platform that continuously improves your AI agents. This plugin lets ZCode read your agent's traces, detector findings and evaluation runs over MCP, search the traceroot docs, and use four skills to add tracing, send a first trace, use the traceroot CLI and run offline evaluations.

中文文档：[README_CN.md](./README_CN.md)

## Components and how to trigger them

| Component | How to trigger it |
|---|---|
| MCP server `traceroot` | Ask about your agent's traces, sessions, findings, alerts, dashboards, datasets or evaluation runs. Needs sign-in. |
| MCP server `traceroot-docs` | Ask how to do something in traceroot. Searches the public documentation, no sign-in. |
| Skill `traceroot-instrument-repo` | "Add traceroot tracing to this project" (Python or TypeScript/Node.js). |
| Skill `traceroot-quickstart` | "Send a first traceroot trace" to check an API key and SDK setup. |
| Skill `traceroot-cli` | "What happened in this trace?" or "Which evaluation runs exist?" from the terminal. |
| Skill `traceroot-eval` | "Write an evaluation for this agent" with datasets, scorers and LLM judges. |

## Dependencies

- A traceroot account, on [traceroot Cloud](https://app.traceroot.ai) or your own self-hosted instance. The bundled MCP server address is for traceroot Cloud.
- For the skills: the `traceroot` Python package or the `@traceroot-ai/traceroot` npm package in your own project, and the `traceroot-cli` npm package for the CLI skill.

## Credentials

- **MCP server `traceroot`:** OAuth sign-in in the browser. You choose one project, and the connection can read only that project. The plugin stores no token. Disconnect under Account settings, Connected assistants in traceroot.
- **SDK and CLI skills:** your project reads `TRACEROOT_API_KEY` from its environment. The CLI signs in through the browser.

## Network access

| Host | Used for |
|---|---|
| `mcp.traceroot.ai` | The `traceroot` MCP server. |
| `app.traceroot.ai` | Sign-in, trace upload from the SDKs, and CLI requests. |
| `traceroot.ai` | The docs MCP server and documentation. |
| npm registry, PyPI | Only when you install the SDK or the CLI. |

## Permissions, commands and side effects

- Nothing runs at install time. The plugin has no hooks and no bundled scripts.
- The MCP tools read data. One tool, `submit_feedback`, sends feedback to the traceroot team, and only when you ask for it.
- The instrumentation, quickstart and evaluation skills edit files in your workspace and can install the SDK. They run commands through ZCode's shell tool.
- After you add tracing, your application sends its model and tool calls, including inputs and outputs, to the traceroot instance you configured.

## Source and license

The skills come from [traceroot-ai/traceroot-skills](https://github.com/traceroot-ai/traceroot-skills), maintained by traceroot. Apache-2.0, see [LICENSE](./LICENSE).
