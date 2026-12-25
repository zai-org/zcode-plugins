# MangaFlow CLI（`mangaflow-cli`）

一个让 Agent 通过官方 `mangaflow` 命令行界面操作 MangaFlow 画布、剧集与成片中心的 ZCode 插件。

## 功能

- 模型与积分报价，包括按任务比较最低成本
- 画布与剧集生产：提示词、节点编辑、媒体生成、导入、流水线与恢复
- 自动剪辑与成片中心：成片剪辑、提交时配置字幕与配音、成片下载
- 时间轴、字幕文本/时间、音色与重读编辑，镜头候选试听
- 工作流批量的报价、提交、进度、暂停/停止、重试与恢复
- AI 审片、审片问题、评论、审阅链接与导出

## 依赖

- 需要安装 `mangaflow` CLI 并可用（位于 `PATH`）。
- 安装 CLI 需要 Node.js 与 npm（以 npm tarball 形式分发）。
- 需要 MangaFlow 账号：运行 `mangaflow login web` 完成授权，`mangaflow auth status` 查看状态。

技能内置安装脚本（`skills/mangaflow-cli/scripts/`）：Windows 用 `install-mangaflow-cli.bat` / `.ps1`，macOS/Linux 用 `install-mangaflow-cli.sh`。脚本以 MangaFlow 部署或产品文档提供的 manifest URL 为参数，校验 SHA-256 后安装 tarball，并核对安装版本。

## 网络访问

CLI 通过 HTTPS 访问 MangaFlow API 与网页端，返回的 `webUrl` 链接可在已登录的侧栏中打开。

## 权限与副作用

- 插件本身不保存任何凭据，认证完全由 `mangaflow` CLI 处理（`mangaflow login web`）。
- 操作会在用户已授权的 MangaFlow 工作区内创建和修改资源（画布、剧集、节点、上传、已保存的编辑）。
- 媒体生成、批量与成片任务会消耗 MangaFlow 积分。任何付费操作前，技能都会先获取并展示报价，遵循对应模块的确认方式，并在完成后汇报实际计费、退款与净积分。破坏性操作需要用户明确授权。
- 能力发现（`mangaflow capabilities`、`deployment --features`）在较旧的服务器上会平滑降级。

## 如何触发

用自然语言向 ZCode 提出请求即可，例如：

- “用 MangaFlow 建一个画布并生成第一集”
- “给这个镜头报一个成本最低的视频模型”
- “检查我的 MangaFlow 登录状态”

Agent 会在处理 MangaFlow 相关请求时自动加载 `mangaflow-cli` 技能，也可以在输入框的技能选择器中手动选择。

## 内容结构

- `skills/mangaflow-cli/SKILL.md` — 操作规则、路由与确认策略
- `skills/mangaflow-cli/commands/` — 32 篇命令参考文档
- `skills/mangaflow-cli/examples/` — 端到端示例
- `skills/mangaflow-cli/scripts/` — CLI 安装脚本

## 许可证

MIT — 见 [LICENSE](./LICENSE)。
