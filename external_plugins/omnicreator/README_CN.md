# Omni Creator — 远程 MCP 与 Agent Skills 插件

**[Omni Creator](https://omnicreator.art/)** 是一款通过自然语言输入即可修图和生图的在线 AI 图片工作台，支持换背景、去杂物、商品棚拍图、换装、重打光、图片超清放大、虚拟试穿、双图融合以及文生图。

- **远程 MCP 端点**：`https://omnicreator.art/mcp`（Streamable HTTP + OAuth 2.1 DCR）
- **官网**：`https://omnicreator.art`
- **联系支持**：`support@omnicreator.art`

## 6 个远程工具

| 工具名 | 鉴权 | 功能说明 |
|---|---|---|
| `get_overview` | 免登录 | 读取实时功能说明、积分规则与支持格式 |
| `list_capabilities` | 免登录 | 列出全部 10 种修图/生图模式与对应积分价目 |
| `generate_image` | OAuth 2.1 | 文生图（支持 `1:1` / `4:3` / `3:4` / `16:9` / `9:16`） |
| `edit_image` | OAuth 2.1 | 传入附件或公网 HTTPS 图片链接，用一句话改图（换背景/去杂物/商品图/换装/重打光/放大/试穿/双图） |
| `check_task_status` | OAuth 2.1 | 查询进行中任务状态并获取高清成品图直链 |
| `get_account_quota` | OAuth 2.1 | 查询当前账号余额、会员状态及每日 +6 签到资格 |

## 积分与安全说明

- 新账号 Google 登录后送 **6 欢迎积分**，每日签到固定再领 **+6 积分**（标准 1K 图每次仅需 **2 积分**；失败任务不扣分）。
- 2K / 4K / 8K 及高阶模型需有效订阅；所有提示词与输入/输出图片均经过安全内容审核。

## 许可证

MIT
