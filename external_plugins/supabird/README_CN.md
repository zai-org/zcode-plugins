# SupaBird

[English](README.md)

在 ZCode 中寻找帖子灵感、用你自己的风格写作，并定时发布到 X、LinkedIn、Threads、Bluesky、Instagram 和 TikTok。[SupaBird](https://supabird.io) 是社交媒体增长智能体。本插件将 ZCode 连接到 SupaBird 托管的 MCP 服务器，并提供 `supabird` 技能。该技能在发布或更改任何内容之前，会先展示文本、平台和时间并征求你的同意。

## 使用方法

1. 创建 [SupaBird](https://supabird.io) 账号，并在其中连接你的社交账号。SupaBird 是付费服务，提供免费试用。
2. 在 ZCode 中安装并启用 SupaBird。进入 MCP 设置，找到插件提供的 `supabird` 服务器，按提示开始授权。
3. 在浏览器中登录 SupaBird，同意授权，然后回到 ZCode。
4. 新建会话，试着提问「我本周的发布队列里有什么？」或「把这段内容存为 X 和 LinkedIn 的草稿：……」。

授权过期后，可在 MCP 设置中重新连接。请勿将密码或令牌粘贴到对话中。

## 权限与数据

- 需要支持工具调用的 ZCode 模型、网络连接，以及拥有 Pro 套餐或处于试用期的 SupaBird 账号。无需 API 密钥，也无需本地命令行工具。
- 远程 HTTP MCP 服务器 `https://api.supabird.io/mcp` 会接收智能体发送给工具的内容：搜索请求、帖子文本、媒体链接、时间和所选平台。浏览器授权使用 SupaBird OAuth，权限范围为 `mcp`。
- 工具会读取和更改你自己的 SupaBird 账号。定时发布和跨平台发布会在你已连接的社交账号上公开发布内容。生成灵感、写作、搜索和发布可能消耗 SupaBird 积分。
- 在 ZCode 桌面版中，部分工具结果会以交互式卡片显示，例如定时帖子、草稿和发布时段。卡片由同一服务器提供。
- 插件不包含钩子或脚本，不运行本地命令，也不写入项目文件。
- [隐私政策](https://supabird.io/privacy)、[服务条款](https://supabird.io/terms)、[工具说明](https://github.com/Farid18baku/supabird-mcp)。本插件中的文件采用 MIT 许可；不包含 SupaBird 服务本身。
