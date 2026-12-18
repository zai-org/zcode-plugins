# Kling AI（海外版）ZCode 插件

可灵 AI（Global `kling.ai`）官方远程 Streamable HTTP MCP 插件，支持通过 ZCode 原生 OAuth 2.1（动态客户端注册）免密钥接入 **Kling 4.5 Preview** 及全套多模态创作能力，并附带 4 个官方创作与参数路由 Skills（`kling-ai`、`kling-ai-generate-image`、`kling-ai-generate-video`、`kling-ai-generate-audio`）。

## 核心亮点与能力

- **支持可灵 4.5 Preview（`kling-video-v4_5_preview`）** *（以 `who_am_i` 实时下发为准）*：支持单次 **3–45 秒** 长镜头直出、高达 **16,000 Token** 复杂提示词遵循，以及 **480p 样片生成 → `draft_to_final_video` 一键升级 1080p**。
- **图像生成与编辑**：`text_to_image`、`image_to_image` 以及可复用主体 `element_*` 工作流。
- **视频生成与控制**：`text_to_video`、`image_to_video`、`omni_ref_video`（全能参考）、`motion_control`（动作控制）、`draft_to_final_video` 与 `motion_library_list`。
- **音频与配音**：语音、音效、配乐与音色资产管理（以服务端 `who_am_i` 实时声明为准）。
- **动态模型与额度检查**：生成前通过 `who_am_i` 获取实时可用模型与参数约束，并调用 `query_membership_and_credits` 检查余额。

## 安装与授权

1. 在 ZCode 插件市场安装并启用 `kling-ai`。
2. 首次连接 `https://kling.ai/mcp/plugin` 时，按 ZCode 弹出的 OAuth 2.1 授权页登录你的 **kling.ai（海外版）** 账号。
3. 如需使用国内站（`klingai.com`）账号，请安装 `kling-ai-cn` 插件。

接入指南：[https://kling.ai/app/mcp/guide](https://kling.ai/app/mcp/guide)

## 依赖、网络访问与副作用说明

- **网络请求**：通过 HTTPS 连接远端 MCP 服务 `https://kling.ai/mcp/plugin`。
- **凭据处理**：完全依赖 ZCode 原生 OAuth 2.1，不在插件仓库存储任何密钥、Token 或 Cookie。
- **本地副作用**：仅包含声明式 `.mcp.json` 与 Markdown Skill 文档，不包含脚本、Hook 或本地文件写入。
- **来源与许可**：MIT License；Skill 内容适配自可灵官方 [`klingai-tech/claude-plugin`](https://github.com/klingai-tech/claude-plugin)。
