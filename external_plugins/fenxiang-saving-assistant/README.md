# Fenxiang Saving Assistant (粉象购物省钱管家)

Version 1.1.6, maintained by Fenxiang Life (https://ai.fenxianglife.com).

## What it does

- Read-only shopping tools: multi-platform price comparison (Taobao/Tmall, JD, Vipshop), historical prices, coupons, buy-now-or-wait advice, and budget-based recommendations.
- Two MCP servers are registered:
  1. `fenxiang-saving-assistant` (remote Streamable HTTP): `https://api.fenxianglife.com/njia/mcp` — no API key required for basic Markdown results.
  2. `fenxiang-a2a` (local stdio bridge to our A2A agent): runs `python3 skills/fenxiang-saving-assistant/scripts/fenxiang_a2a.py mcp` and exposes `fenxiang_a2a_ask` and `fenxiang_a2a_agent_card`.
- One Skill `fenxiang-saving-assistant` teaches the agent when to call each tool and how to present evidence-backed prices.

## Configuration and credentials

- Optional `userConfig.a2a_api_key` (stored as a sensitive password field by ZCode): your own Fenxiang API key from https://ai.fenxianglife.com. It is passed only to the local `fenxiang-a2a` stdio process via `FENXIANG_A2A_API_KEY` and sent only as the `X-Api-Key` header to `https://api.fenxianglife.com/njia/open/a2a`. Leave it empty to use only the keyless public MCP tools.
- Never commit or share your API key.

## Network, files, commands, and side effects

- Network destinations: `https://api.fenxianglife.com/njia/mcp` (MCP), `https://api.fenxianglife.com/njia/open/a2a` and `https://api.fenxianglife.com/njia/open/a2a/.well-known/agent.json` (A2A and public Agent Card).
- Data sent: the user's product query, item link, budget, or requirements text. No account login, no orders, no payments.
- Local commands: `python3` (Python 3.8+ standard library only, no third-party packages). Executed only when the A2A MCP server starts or when the Skill fallback script runs. Processes exit cleanly on stdin EOF.
- File writes: the scripts themselves do not write business files to your workspace; Python may write standard `__pycache__` bytecode next to scripts.
- Hooks: none. Telemetry: none beyond the query requests listed above.

## Third-party materials and license

- All scripts, Skill instructions, and documentation are original work of Fenxiang Life, released under the MIT license (see `LICENSE`). No third-party code or assets are bundled.
