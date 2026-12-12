# Clean Paste AI — Remote MCP Server, Agent Skills & Multi-Harness Plugin

<p align="center">
  <img src="./assets/icon.png" alt="Clean Paste AI" width="96" height="96" />
</p>

[English](./README.md) · [简体中文](./README_CN.md)

Official Remote MCP Server, Agent Skills, and cross-client plugin bundle for **[Clean Paste AI](https://cleanpasteai.com)** — connect your coding agent or writing assistant to `https://cleanpasteai.com/mcp` (**free, instant, no API key required**) to:

- **[invisible character detector](https://cleanpasteai.com/invisible-character-detector)** — scan text against 450+ hidden Unicode rules (`U+200B`, `U+202F`, Unicode Tag characters, bidi controls) and count em-dashes / smart quotes objectively without modifying input.
- **[clean paste](https://cleanpasteai.com/clean-paste)** — strip invisible Unicode characters and optionally replace em-dashes (`—`) and curly smart quotes while protecting composite Emoji (ZWJ/`FE0F`), RTL marks, CJK punctuation, and code blocks.
- **[markdown remover](https://cleanpasteai.com/markdown-remover)** — AST-clean Markdown into plain text, shading-free Word/Google Docs HTML, or Excel/Sheets TSV while preserving code blocks, generics (`Array<string>`), and LaTeX math, and stripping AI chat citation markers.
- **HTML to Clean Markdown** — convert pasted rich HTML from AI chats, Google Docs, or web pages into clean Markdown.

> **Honest Scope**: These MCP tools inspect and clean objective Unicode characters, punctuation, Markdown, and HTML formatting. They do **not** claim to detect statistical sampling watermarks. For full sentence-level Pro rewriting and long-document workflows, visit [Clean Paste AI](https://cleanpasteai.com).

---

## Remote MCP Endpoint

```text
https://cleanpasteai.com/mcp
```

- **Transport**: Streamable HTTP (`POST /mcp`)
- **Authentication**: None required (free public tools; up to 200,000 characters per call)

---

## Quick Install

### DeepSeek Harness (`dsh`)

```bash
dsh plugin --profile web add github:cleanpasteai/clean-paste-ai-mcp
```

### Claude Code / ZCode / Kimi Code CLI

```bash
# Claude Code
claude plugin marketplace add cleanpasteai/clean-paste-ai-mcp
claude plugin install clean-paste-ai@clean-paste-ai-marketplace

# Kimi Code CLI
/plugins install https://github.com/cleanpasteai/clean-paste-ai-mcp
```

In **ZCode Desktop**, open **Plugin Marketplace → Add → Add Plugin Marketplace** and enter `cleanpasteai/clean-paste-ai-mcp`.

### Cursor / VS Code / Any MCP Client

Add to `.mcp.json` (or `.cursor/mcp.json` / `.vscode/mcp.json`):

```json
{
  "mcpServers": {
    "cleanpaste": {
      "type": "http",
      "url": "https://cleanpasteai.com/mcp"
    }
  }
}
```

---

## Included Tools, Commands & Skills

### MCP Tools

| Tool | Auth / Cost | Read-Only | Purpose |
| --- | --- | --- | --- |
| `scan_text_residue` | Free · No auth | Yes | Detect 450+ invisible Unicode characters and count em-dashes / smart quotes. |
| `clean_invisible_text` | Free · No auth | Yes | Strip hidden Unicode chars & optionally normalize em-dashes / smart quotes while protecting Emoji ZWJ, CJK, and code blocks. |
| `strip_markdown` | Free · No auth | Yes | AST-clean Markdown into plain text, Word/Docs HTML (no gray shading), or Sheets TSV while preserving code & LaTeX. |
| `html_to_clean_markdown` | Free · No auth | Yes | Convert pasted rich HTML from AI chats or Google Docs into clean Markdown. |

### Slash Commands & Agent Skills

- **Commands** (`commands/`): `/clean-paste-ai:scan`, `/clean-paste-ai:clean`, `/clean-paste-ai:strip-markdown`
- **Skills** (`skills/`): `clean-paste`, `strip-markdown`

---

## Security, Privacy & Permissions

- **Zero local code execution**: No local binaries, no hooks, no shell scripts; never reads or writes local workspace files on its own.
- **Scoped network access**: Sends only the text or HTML you explicitly pass to `https://cleanpasteai.com/mcp` for stateless, in-memory edge processing (no server-side text persistence).
- **Policies**: [Privacy Policy](https://cleanpasteai.com/privacy) · [Terms of Service](https://cleanpasteai.com/terms) · [Contact](https://cleanpasteai.com/contact)

## License

Manifests, skills, commands, and configuration files in this repository are licensed under the [MIT License](./LICENSE).
