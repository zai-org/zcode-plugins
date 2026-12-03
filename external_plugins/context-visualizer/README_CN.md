# Context Visualizer（上下文占用可视化）

[English](README.en.md) | 简体中文

一个 ZCode 插件：分析会话的 model-io 日志与本地使用统计库，回答每个 ZCode 用户都会问的问题——

- **我的上下文窗口被什么占用了？** 系统提示词、工具定义、工具结果、思考推理、注入内容各占多少？
- **哪些工具是"僵尸"？** 定义随每次请求发送（固定税），却从未被调用过一次。
- **该停用哪个插件/MCP server？** 按使用次数 × 定义开销综合排名，直接给出停用后每请求可省多少 tokens。
- **窗口百分比按哪个模型算？** 窗口大小按 ZCode 内置模型规则自动检测（GLM-5.3 → 1M、多数模型 → 200k 等），无需手动设置。

## 功能

- **侧栏常驻按钮**（`nav.primary` 插槽）：一键打开交互面板
- **总排行视图**（默认）：跨全部会话聚合的工具消耗排行榜、全量会话排行（本地使用统计库，含已轮转日志的会话）、插件停用建议
- **会话明细**：每次请求的上下文填充图（缓存/新输入）、分类占用构成、工具结果 Top、最大单项、工具成本账单
- **零调用工具清单**：定义税照付却从未调用的工具，按开销排序并标注来源（内置 / 插件 / MCP）
- **插件安装成本预览**：安装前"称重"——拉起插件的 MCP server、枚举工具 schema、估算每请求开销
- **原生交互视图**：通过 `::visualize` gen-ui 通道在聊天中内嵌仪表盘卡片（无需 MCP）
- **`/context-usage` 命令与技能**：Agent 触发，返回文字摘要 + 交互视图

## 使用方式

1. 打开侧栏「上下文占用」按钮，或在会话中输入 `/context-usage`
2. 面板默认显示总排行；点击会话行下钻明细；「重算」获取最新数据
3. CLI：`node scripts/analyze-context.mjs [--session <前缀>] [--gen-ui] [--list]`

## 数据来源与口径

- 数据：ZCode 本地的 `~/.zcode/cli/rollout/model-io-*.jsonl`（每次 API 请求记录）与 `~/.zcode/cli/db/db.sqlite`（使用统计）。**纯本地读取，无任何网络请求。**
- 总量：来自请求的真实 usage（input + cache_read），准确。
- 分类值：按字符量比例估算并以真实总量校准；图片/视频按固定值估算。
- 窗口大小：读取 ZCode 内置模型规则缓存按序合并检测；无法识别时回退 200k 并明确标注。

## 安装要求

- ZCode Desktop（面板需要桌面端沙箱）
- Node.js ≥ 18（MCP server 与 CLI）

## 开发

```bash
npm install        # 安装构建期依赖（@modelcontextprotocol/sdk、ext-apps、esbuild）
node build.mjs     # 产出 mcp/server.mjs 与 ui/panel.html（运行时零依赖的打包产物）
```

源码结构：`scripts/analyze-lib.mjs`（分析核心）→ 三端复用（CLI / MCP 面板 / gen-ui fragment）。
构建产物已随包提交（`mcp/server.mjs`、`ui/panel.html`），运行时不需要 node_modules。

## License

Apache-2.0
