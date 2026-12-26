# AdaptOrch for ZCode

通过 AdaptOrch MCP 服务为 AI 编码代理的变更提供托管审查记录和运行证据。

## 设置

免费 MCP 访问需要 AdaptOrch API 密钥，可在 https://adaptorch.com 注册后获取。启动 ZCode 前将其设置为 `ADAPTORCH_API_KEY` 环境变量；插件会以 bearer token 形式将其发送到托管端点。

## 功能

- 根据明确请求启动 AdaptOrch 运行并跟踪其状态。
- 获取运行产物和审查证据。
- 取消运行，并查看套餐和用量。

## 网络与隐私

网络：仅 https://adaptorch.com/mcp。无本地代码执行、hooks 或文件写入。隐私：https://adaptorch.com/privacy。

## 许可证

专有许可证，Copyright (c) 2026 ClassicMate。见 [LICENSE](./LICENSE)。插件可免费安装；托管运行可能消耗套餐配额。
