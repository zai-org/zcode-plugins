# Clean Paste AI — 远程 MCP 服务、Agent Skills 与多端插件包

<p align="center">
  <img src="./assets/icon.png" alt="Clean Paste AI" width="96" height="96" />
</p>

[English](./README.md) · [简体中文](./README_CN.md)

**[Clean Paste AI](https://cleanpasteai.com)** 官方远程 MCP 服务、Agent Skills 与多客户端插件包。接入 `https://cleanpasteai.com/mcp`（**免费、毫秒响应、免 API Key**）后，即可在各类 AI 编程工作台与智能体中直接：

- **[隐形字符检测（invisible character detector）](https://cleanpasteai.com/invisible-character-detector)**：对照 450+ 隐形 Unicode 规则（`U+200B`、`U+202F`、Unicode Tags 隐写、方向控制符等）客观扫描隐藏字符及破折号/智能引号数量。
- **[粘贴即净（clean paste）](https://cleanpasteai.com/clean-paste)**：一键清除隐形 Unicode，并按需替换英文长破折号（`—`）与弯引号，完整保护复合 Emoji（ZWJ/`FE0F`）、中文标点与代码块。
- **[Markdown 净化（markdown remover）](https://cleanpasteai.com/markdown-remover)**：基于 AST 剥离 Markdown 语法与 AI 引用残渣，保护代码块、泛型与 LaTeX 公式，支持纯文本、Word/Google Docs 无灰底富文本 HTML 与 Excel/Sheets TSV 表格输出。
- **富文本 HTML 转干净 Markdown**：将从 AI 对话框、Google Docs 或网页复制的脏 HTML 转为干净 Markdown。

> **客观边界说明**：本 MCP 仅负责客观的 Unicode 隐形字符、标点与 Markdown/HTML 格式清洗，**不宣称**检测统计采样水印。如需整段保意 Pro 改写或长文工作流，请访问 [Clean Paste AI](https://cleanpasteai.com)。

---

## 远程 MCP 地址

```text
https://cleanpasteai.com/mcp
```

- **传输协议**：Streamable HTTP（`POST /mcp`）
- **鉴权**：无需登录 / 无需 API Key（免费公开工具，单次上限 200,000 字符）

---

## 各客户端快速安装

### DeepSeek Harness（`dsh`）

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

在 **ZCode 桌面端** 打开 **插件市场 → 添加 → 添加插件市场**，输入 `cleanpasteai/clean-paste-ai-mcp` 即可安装。

### Cursor / VS Code / 通用 MCP 客户端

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

## 包含工具、命令与技能

| MCP 工具 | 费用 / 鉴权 | 只读 | 说明 |
| --- | --- | --- | --- |
| `scan_text_residue` | 免费 · 免鉴权 | 是 | 扫描 450+ 隐形 Unicode 码位与破折号/智能引号统计。 |
| `clean_invisible_text` | 免费 · 免鉴权 | 是 | 清理隐形字符与可选破折号/弯引号，保护复合 Emoji、中文标点与代码块。 |
| `strip_markdown` | 免费 · 免鉴权 | 是 | AST 级清洗 Markdown 为纯文本、无灰底 Docs HTML 或 Sheets TSV，保护代码与公式。 |
| `html_to_clean_markdown` | 免费 · 免鉴权 | 是 | 将粘贴的脏 HTML 转为干净 Markdown。 |

- **斜杠命令（`commands/`）**：`/clean-paste-ai:scan`、`/clean-paste-ai:clean`、`/clean-paste-ai:strip-markdown`
- **技能（`skills/`）**：`clean-paste`、`strip-markdown`

---

## 安全、隐私与权限边界

- **无本地代码执行**：不含本地二进制、Hooks 或 Shell 脚本，不会主动读写本地工作区文件。
- **最小网络访问**：仅将你主动传入的文本或 HTML 发送至 `https://cleanpasteai.com/mcp` 做无状态边缘内存处理，不在服务端持久化正文。
- **相关条款**：[隐私政策](https://cleanpasteai.com/privacy) · [服务条款](https://cleanpasteai.com/terms) · [联系我们](https://cleanpasteai.com/contact)

## 许可协议

本仓库中的清单、技能、命令与配置文件采用 [MIT License](./LICENSE) 开源。
