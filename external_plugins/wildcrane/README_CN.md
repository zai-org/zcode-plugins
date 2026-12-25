# WildCrane（ZCode 插件）

约 50 行 `STUDIO.md` 就能搭出个人 AI 工作室——随时看预览、对话精调，跨电脑与手机使用本地 ZCode（[wildcrane.ai](https://wildcrane.ai/)）。

## 插件能力

- **Skills**（`discuss-goal`、`task`、`wildcrane`）：在 ZCode 中讨论并整理新目标、处理已有 WildCrane 任务、打开本地 WildCrane 设置页。
- **MCP Server**（`wildcrane`）：将 ZCode 连接到本机运行的开源 WildCrane Runner（`wildcrane-runner`）。

## 环境要求

- `PATH` 中需安装 **Node.js 24+**。
- 一个免费的 [WildCrane](https://app.wildcrane.ai/) 账号，用于登录并绑定本地项目目录。

## 使用方式

1. 在 ZCode 对话中打开 WildCrane 设置（输入 `/wildcrane` 或让助手打开 WildCrane 设置），在浏览器 `localhost` 页面完成登录并绑定本地项目文件夹。
2. 在对话中说明需求或工作室工作流（触发 `discuss-goal`），WildCrane 会保存目标并返回 `https://app.wildcrane.ai/` 链接，方便在电脑与手机上审阅可视化 Preview 并对话精调。
3. 任务均在本机通过你现有的 ZCode 执行，源码与宿主凭据始终保留在本地电脑。

## 网络访问、下载与隐私说明

- **本地 Runner 下载与自动更新**：首次启动时，`server/dist/start.mjs` 会从 npm 官方仓库下载开源的 `wildcrane-runner` 包并进行 SHA-512 完整性校验，随后在本地运行；不会读取或上传宿主 Agent 凭据。
- **涉及的网络端点**：
  - `https://registry.npmjs.org`（或本地配置的 npm 源）：下载并校验 `wildcrane-runner` 与 `wildcrane`（`akb`）更新。
  - `https://api.ai4kanban.dev`：同步任务、Preview 与已登录的 WildCrane 账号状态。
  - `http://127.0.0.1`（`localhost`）：在浏览器中打开本地设置页面。
- **开源仓库与协议**：基于 [Apache-2.0](./LICENSE) 协议开源，源码见 [wildcrane-ai/wildcrane](https://github.com/wildcrane-ai/wildcrane)。
