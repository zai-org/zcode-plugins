# ReWords AI

[English Documentation](./README.md)

通过 [ReWords AI](https://rewordsai.app) 远程 MCP 服务器，在 ZCode 内直接无痕修改、翻译、擦除与提取成品图片（PNG、JPEG、WebP）中的文字，高度保留原有字体风格、透视、光影与背景细节。

适用于出海产品截图本地化、落地页配图改字、海报/电商商品图多语言翻译、菜单与标识文字替换等场景，覆盖 50+ 种语言，无需回源文件重做设计。

## 包含组件

| 组件类型 | 名称 | 说明 |
| --- | --- | --- |
| **MCP 服务器** | `rewords`（`https://rewordsai.app/mcp`） | Streamable HTTP 远程 MCP 服务，支持浏览器 OAuth 2.1 授权（PKCE + 动态客户端注册）与交互式原图/改后对比预览卡片（`ui://rewords/editor-card.html`）。 |
| **Skill（技能）** | `get-started` | 引导完成 OAuth 账号连接、查询积分余额，并跑通首次图片改字或 OCR 任务。 |
| **Skill（技能）** | `edit-image-text` | 指导 Agent 精准选择改字、50+ 语种图片翻译、文字/水印擦除及 OCR 工具。 |
| **Command（命令）** | `/rewords-ai:edit` | 替换图片中的指定文字，或干净擦除多余文字/水印。 |
| **Command（命令）** | `/rewords-ai:translate` | 将图片中的可见文字翻译为目标语言，同时保持原版式与风格。 |
| **Command（命令）** | `/rewords-ai:ocr` | 免费提取图片中的可见文字（不修改图片，消耗 0 积分）。 |

## MCP 工具列表

| 工具名 | 积分消耗 | 交互界面 | 用途 |
| --- | --- | --- | --- |
| `extract_image_text` | 免费（0 积分） | 无 | 识别并提取图片中的可见文字行与位置，支持 50+ 种语言。 |
| `edit_image_text` | 10（`1k`）/ 20（`2k`）/ 30（`4k`） | 有（`ui://rewords/editor-card.html`） | 替换指定文字、整图翻译为目标语言，或干净移除文字/水印。 |
| `get_edit_job_status` | 免费（0 积分） | 有（`ui://rewords/editor-card.html`） | 查询已提交编辑任务的状态，获取成品图片下载链接。 |
| `get_account_credits` | 免费（0 积分） | 无 | 查看已连接 ReWords AI 账号的可用积分与已解锁清晰度（`1k`/`2k`/`4k`）。 |

## 快速上手

1. 在 ZCode 插件市场安装并启用 **ReWords AI**。
2. 新建会话，调用任意斜杠命令或直接提出图片改字/翻译需求（例如使用 `/rewords-ai:translate` 或输入“把 https://rewordsai.app/images/cases/store-before.jpg 中的文字翻译成中文”）。
3. 首次使用时，ZCode 会打开浏览器引导你通过 OAuth 2.1 登录授权 ReWords AI 账号（权限范围：`rewords:read`、`rewords:write`），无需手动复制填写 API Key。
4. 新注册账号默认获赠 10 免费试用积分（可完成 1 次 1K 高保真改图）；纯文字提取（`extract_image_text`）永久免费。

### 图片输入说明

由于 `rewords` 为远程 HTTP MCP 服务，调用时请传入**公网可访问的 HTTPS 图片链接**（`image_url`，支持 PNG/JPEG/WebP，8 MB 以内）或**宿主会话传入的图片附件**（`image`）。远程服务无法直接读取本机磁盘路径。

## 网络访问、权限与副作用说明

- **访问的远程端点**：
  - `https://rewordsai.app/mcp`（MCP Streamable HTTP JSON-RPC 接口）
  - `https://rewordsai.app/.well-known/oauth-protected-resource` 与 `https://rewordsai.app/.well-known/oauth-authorization-server`（OAuth 元数据发现）
  - `https://rewordsai.app/oauth/register`、`/oauth/authorize`、`/oauth/token`（OAuth 2.1 DCR + PKCE 授权流程）
  - `https://rewordsai.app/mcp/execute/:id` 与 `/mcp/poll/:id`（由交互卡片 `ui://rewords/editor-card.html` 携带单任务作用域令牌调用，用于轮询渲染进度与原图/改后对比）
- **本地命令与文件写入**：本插件**不含本地可执行程序、不含 Hooks、不含 Shell 脚本**，不会主动读取或修改本地工作区文件。
- **数据与计费副作用**：仅将你主动提交给 `extract_image_text` 或 `edit_image_text` 的图片发送至 ReWords AI 进行处理；调用 `edit_image_text` 会按清晰度扣除已连接账号积分（`1k` 扣 10、`2k` 扣 20、`4k` 扣 30）。本插件不在 ZCode 内处理支付或订阅扣费。
- **隐私与条款**：[隐私政策](https://rewordsai.app/privacy-policy) · [服务条款](https://rewordsai.app/terms-of-service) · [邮件支持](https://rewordsai.app/email-support)

## 许可协议

本目录中的插件清单、命令与技能文档采用 [MIT License](./LICENSE) 开源；`https://rewordsai.app` 远程服务由 ReWords AI 依据其服务条款运营。
