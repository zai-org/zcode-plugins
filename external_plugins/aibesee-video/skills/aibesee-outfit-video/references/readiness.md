# AIBeSee 连接就绪检查（ZCode）

执行需要线上数据的步骤前，按以下顺序判断本插件提供的远程 MCP 服务（`aibesee`，`https://jimeng.yunzhi-union.cn/aibesee-open/mcp`）是否可用：

1. 检查当前会话的工具列表里是否存在 AIBeSee 工具（如 `connection_status`、`get_creation_options`、`get_balance`）。
2. 若存在，优先调用 `connection_status` 核对已登录账号与已授权限。
3. 若尚未授权或工具不可用：
   - **可独立完成的策划任务**：直接按 [独立交付模板](standalone.md) 完整交付，末尾用一句话说明在 ZCode 完成授权后可实时报价并出片。
   - **仅限线上能力的请求**：引导用户在 ZCode「设置 → MCP 服务器 → 插件提供的服务器」找到 **AIBeSee 创意视频工作室** 的 `aibesee` 服务，点击「打开授权」完成微信扫码 OAuth 授权，然后在当前任务输入框发送 `/reload` 刷新连接；绝不编造余额、素材 ID、报价或任务编号。
