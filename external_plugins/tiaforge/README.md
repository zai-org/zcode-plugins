# TIA Forge

Siemens TIA Portal engineering automation for ZCode: 6 skills, 4 slash commands and one MCP connection.

```
search docs → generate ladder-derived blocks → render for visual review → simulate with PASS/FAIL → compile/download in the real project → read back
```

## Components

| Component | What it does |
|---|---|
| Skill `tia-portal-docs` | Search 2,800+ curated TIA Portal documentation chapters served from `https://tia.hubwiz.com/ai-coding-docs/mcp` |
| Skill `laddoc-cloud` | Turn ladder logic descriptions into TIA Portal-importable SimaticML via `https://tia.hubwiz.com/lad/mcp` |
| Skill `lad-render-cloud` | Render SimaticML to PNG ladder diagrams for visual review before import |
| Skill `plc-cloud-sim` | Instruction-level cloud simulation of generated code with PASS/FAIL verdicts per test case |
| Skill `tialink-tia-portal` | Operate a real TIA Portal project (V17–V21) through the local TiaLink gateway: configure racks/networks, create FB/FC/DB/UDT, write SCL, compile, download to S7-PLCSIM Advanced, read back; read-only reverse-engineering of legacy projects into IO/block/interface/call-graph documents |
| Skill `plc-programming-ai-tutor` | One-on-one PLC programming training: PASS/FAIL by evidence per checkpoint, hints instead of answers (17-page handbook) |
| Commands `tia-status` / `tia-block` / `tia-hw-add` / `tia-verify` | Read-only status check · create one block · add one hardware module · verify writes |
| MCP server `tialink` | Streamable HTTP connection to the TiaLink gateway (`${user_config.tialink_url}`, default `http://127.0.0.1:8080/mcp`, `Authorization: Bearer ${user_config.tialink_token}`) |

## Requirements

1. **For the `tialink-tia-portal` skill / MCP server only**: a licensed **TiaLink** installation (commercial software, ¥99/month, [product page](https://tia.hubwiz.com/tia-link?utm_source=zcode-plugins&utm_medium=plugin)) on the **same Windows machine as TIA Portal V17–V21**, with the Windows account in the local *Siemens TIA Openness* group. Without a license the gateway is read-only. The other five skills work without it.
2. **For the four cloud skills**: a free API key from [tia.hubwiz.com](https://tia.hubwiz.com/?utm_source=zcode-plugins&utm_medium=plugin) (WeChat scan login → console). You paste the key into your own MCP client configuration; it is never bundled with this plugin.
3. No Node.js, Python or other runtime is required by the plugin itself.

## Network, permissions and side effects

- **Network**: the four cloud skills call `tia.hubwiz.com` MCP endpoints over HTTPS with your own API key; the `tialink` MCP server calls your configured gateway URL on the LAN. No other network access.
- **Data flow**: for the cloud skills, the code snippets you ask about (ladder logic, SCL) are sent to the tia.hubwiz.com service. For `tialink`, project data stays on your machine and LAN.
- **MCP server**: one server (`tialink`), declared in [`.mcp.json`](./.mcp.json), using ZCode's `user_config` templating. No OAuth, no remote MCP.
- **File writes**: nothing is written by the plugin itself. When you ask the agent to change a project, it writes through the TiaLink gateway into the TIA Portal project you have open, and reads back to verify. Default target is the PLCSIM simulator, not physical hardware.
- **Command execution**: skills may instruct the agent to run `curl` against the documented endpoints and, for TiaLink setup checks, the bundled `scripts/tialink-check.sh`. No hooks are declared.
- **Credentials**: no secrets are committed. The TiaLink token lives in ZCode's local plugin configuration; cloud API keys live in your own MCP client configuration.

## Third-party materials

- Documentation content served by the `tia-portal-docs` skill is a curated index of publicly available Siemens TIA Portal documentation; Siemens and TIA Portal are trademarks of Siemens AG. The service is operated by 汇智网 (hubwiz.com).
- Plugin text and skills are licensed **CC-BY-4.0** (see [LICENSE](./LICENSE)). TiaLink the software is commercial and is not covered by it.

## Support

- Issues: https://github.com/tia-forge/tiaforge-plugins/issues
- Product page: https://tia.hubwiz.com/?utm_source=zcode-plugins&utm_medium=plugin
