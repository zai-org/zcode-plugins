# Birthday Website Maker MCP

用于在线生成和预览生日惊喜网页的远程 MCP 服务，支持免登录直接接入。

## 相关页面

- [电子生日贺卡制作（Birthday Website Maker）](https://birthdaywebsite.app/)
- [线上虚拟生日蛋糕（Virtual Birthday Cake）](https://birthdaywebsite.app/virtual-birthday-cake)
- [带音乐的电子生日贺卡（Digital Birthday Card with Music）](https://birthdaywebsite.app/digital-birthday-card-with-music)

## 远程连接信息

- 服务地址：`https://birthdaywebsite.app/mcp`
- 协议格式：Streamable HTTP（JSON-RPC 2.0）
- 鉴权方式：免登录，无需额外配置密钥

在支持 Streamable HTTP 的 MCP 客户端中填写上述服务地址即可连接并调用工具。

## 工具与参数表

服务内置 3 个实时工具，覆盖资源查询、惊喜页创建与公开摘要读取：

| 工具名称 | 访问属性 | 参数说明 | 返回内容与用途 |
| --- | --- | --- | --- |
| `list_birthday_music_and_sections` | 只读 | 无必填参数 | 返回 9 首免费歌曲、支持语种（`en`、`zh`、`ja`、`ko`）及页面板块信息。 |
| `create_birthday_surprise_website` | 创建 | `recipient_name`（必填，字符串）：收件人姓名 | 生成生日惊喜网页，返回公开分享链接 `/g/{id}`、私密编辑链接 `edit_url` 与交互卡片。 |
| `get_birthday_website_preview` | 只读 | `gift_id`（必填，12 位字符串）：礼物页面 ID | 按 12 位 `gift_id` 查询对应生日网页的公开摘要。 |

## 使用流程

1. 调用 `list_birthday_music_and_sections`，查看 9 首免费歌曲以及 `en`、`zh`、`ja`、`ko` 语种和板块选项。
2. 传入必填参数 `recipient_name` 调用 `create_birthday_surprise_website`，获取公开分享链接 `/g/{id}`、私密编辑链接 `edit_url` 与交互卡片。
3. 需要查看已创建页面的公开信息时，传入 12 位 `gift_id` 调用 `get_birthday_website_preview` 获取公开摘要。

## 技术支持

如有使用问题或建议，请发送邮件至 `support@birthdaywebsite.app`。

## 开源协议

本项目采用 MIT 协议。

## 网络访问、依赖与副作用说明

- **网络请求**：仅通过 HTTPS（Streamable HTTP JSON-RPC 2.0）连接至 `https://birthdaywebsite.app/mcp`。
- **鉴权与密钥**：免登录，无需任何 API Key 或本地环境变量。
- **本地文件 / 命令 / Hook**：无。本插件仅包含声明式清单、Markdown 指令与技能文档以及远程 MCP 配置（`.mcp.json`）。
- **副作用**：调用 `create_birthday_surprise_website` 会在 `birthdaywebsite.app` 创建用户指定的生日页面并返回公开分享链接 `/g/{id}` 与私密编辑链接 `edit_url`；其余两个工具（`list_birthday_music_and_sections` 与 `get_birthday_website_preview`）均为只读查询。
- **交互界面**：`create_birthday_surprise_website` 返回 MCP Apps 交互预览卡片（`_meta.ui.resourceUri`：`ui://birthdaywebsite/gift-card.html`）。
- **素材与许可**：品牌图标（`assets/icon.png`）为 Birthday Website Maker 原创素材；插件清单与文档采用 MIT 许可。
