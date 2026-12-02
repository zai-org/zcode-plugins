# 网易邮箱助手（`163-mail`）

> **免责声明**：本插件为社区开源第三方助手工具，**非网易官方出品**，与网易公司无隶属、合作或背书关系；相关商标归各自权利人所有。

一个零外部依赖的 ZCode 插件，通过 MCP Server + Agent Skill 让 AI 智能体安全、稳定地访问网易邮箱——支持个人邮（163.com / 126.com / yeah.net / 188.com / vip.163.com / vip.126.com）与网易企业邮（`qiye.163.com`、`ym.163.com` 及自定义主机）。

## 核心特性

- **零运行时依赖**：纯 Node.js（>= 20）标准库实现，无需 `npm install`，无需 Python 环境。
- **网易协议深度适配**：登录后立即发送 RFC 2971 `IMAP ID`（避免 `Unsafe Login`）、Modified UTF-7 中文文件夹、GB18030/Big5 字符集容错恢复、`MOVE` 优先且 `UIDPLUS` 回退时校验 `COPYUID`（绝不调用无范围 `EXPUNGE`）、SMTP 465 优先并支持 25+STARTTLS 降级、已发送去重保存。
- **中文友好搜索**：服务端只筛日期/已读/星标，客户端做 NFKC + 大小写无关过滤（网易 IMAP 的 `SEARCH` 关键字不可用），支持有界正文扫描与 `next_before_uid` 游标翻页。
- **验证码提取**：加权评分算法（6 位数字加分、年份/URL 过滤），支持 `wait_seconds` 轮询等待新邮件到达。
- **两阶段确认**：`send_email` 与移动/移入回收站操作先返回预览和一次性 HMAC-SHA256 令牌（绑定正文与附件哈希），用户确认后携带原参数重发才会执行。
- **防 Prompt 注入**：所有来自邮件的文本均包裹随机 nonce 的 `<<<EMAIL_CONTENT>>>` 围栏，伪造的同名边界标记会被转义。
- **附件安全**：下载附件清洗文件名（防路径穿越、Windows 保留名）、绝不覆盖、单文件上限 50 MiB、自动写入 Windows `Zone.Identifier` 标记；外发附件拒绝 UNC 路径与敏感目录（`.ssh`、`.aws`、`AppData` 等），总大小上限 20 MiB。
- **授权码绝不进入对话**：本地 `127.0.0.1` 一次性浏览器配置向导（防 CSRF/Origin/CSP），提交时真连 IMAP+SMTP 校验，凭证经 Windows DPAPI / macOS Keychain / 受限权限文件加密保存。

## 组件

| 类型 | 位置 | 用途 |
| --- | --- | --- |
| MCP Server | `scripts/mcp-server.mjs`（声明于 `.mcp.json`） | 12 个工具（stdio） |
| Skill | `skills/163mail/SKILL.md` | 安全工作流指引（技能名：`163mail`） |
| CLI | `scripts/cli.mjs` | `setup --web`、`accounts`、`doctor`、`selftest` |

## MCP 工具清单

`list_accounts`、`list_folders`、`search_messages`、`read_message`、`get_thread`、`download_attachment`、`get_verification_code`、`create_draft`、`send_email`、`manage_messages`、`open_setup_wizard`、`selftest`。

## 配置向导与账号管理

`open_setup_wizard` 启动本机 `127.0.0.1` 一次性页面并**自动打开浏览器**。页面含两个视图：

- **账号管理**：列出已配置账号，可新增、删除（同时清除本机授权码）、切换默认账号。
- **新增 / 更新账号**：按域名自动高亮的官方授权码教程卡片（个人邮 → 帮助中心，企业邮 → 官网），提交时真连 IMAP（RFC 2971）+ SMTP 验证后才保存。

## 离线自检（`selftest`）

没有账号也能确认插件正常：调用 `selftest` 工具（或 `node scripts/cli.mjs selftest`），零配置输出协议解析（Modified UTF-7、RFC 2047/GB18030）、MIME 组包、附件路径安全、HMAC 确认令牌、防注入围栏、验证码提取的自检报告，并附带内置样例邮件的离线演示全流程（解析 → 读信 → 提验证码 → 组装带引用的回复 → 两阶段确认）。

## 配置方式

- 环境变量：`NETEASE_MAIL_USER` + `NETEASE_MAIL_AUTH_CODE`（单账号）、`NETEASE_MAIL_MODE`（`readonly` / `draft` / `full`，默认 `draft`）、`NETEASE_MAIL_CONFIG`、`NETEASE_MAIL_DOWNLOAD_DIR`、`NETEASE_MAIL_ATTACHMENT_ROOTS`，以及按账号命名的 `NETEASE_MAIL_AUTH_CODE__<大写下划线邮箱>`。
- 配置文件（不存明文授权码）：Windows 为 `%APPDATA%\netease-mail-assistant\config.json`，macOS/Linux 为 `~/.config/netease-mail-assistant/config.json`。
- 凭证存储：Windows DPAPI 加密 / macOS Keychain / `0600` 权限受限文件，全部由本插件本地代码实现，不引入第三方依赖。

## 副作用披露

- **网络访问**：使用你的授权码通过 TLS（993/465，可选 25+STARTTLS）直连网易 IMAP/SMTP 服务器；不会把邮件或凭证发送给任何第三方服务。
- **文件写入**：附件下载默认保存到 `~/.netease-mail-assistant/downloads`（可用 `NETEASE_MAIL_DOWNLOAD_DIR` 覆盖）；配置与凭证写入用户配置目录并施加严格权限。
- **命令执行**：Windows 上 DPAPI 加密 helper 会在本机调用 `powershell.exe`（仅用于加解密）；macOS 上使用 `/usr/bin/security` 操作钥匙串。
- **无遥测、无混淆代码、不捆绑二进制。**
- **界面样式**：本地配置页采用源自原创邮箱图标（`assets/icon.png` / `assets/icon.svg`）的温和白 + 暖蜂蜜金配色，全部原生内联 CSS 实现，运行时零第三方代码或自动外部请求。

## 试试这样用

- `看看我 163 邮箱今天有没有未读邮件，帮我总结重点`
- `帮我取一下刚刚收到的登录验证码`
- `帮我回复张伟那封对账单，先存草稿说明天给他发确认函`
- `用 163 邮箱给 work@example.com 发封邮件，把桌面上的报价单当附件`
- `换个邮箱账号，打开账号管理页`

## 快速开始

1. 从插件市场安装本插件后，对智能体说：*“帮我打开网易邮箱配置向导”*（或手动运行 `node scripts/cli.mjs setup --web`），浏览器会自动弹出本机安全配置页。
2. 按页面内的官方教程获取客户端授权码，填入邮箱与授权码并点击保存（自动实测 IMAP + SMTP 后加密存入本机）。
3. 无需账号也能先对智能体说：*“运行 163-mail 离线自检”* 确认插件正常工作。

## 开发与测试

```bash
node --test tests/plugin.test.mjs   # 50 项单元 + stdio 端到端测试
node scripts/cli.mjs selftest       # 零配置离线自检与演示（22 项）
node scripts/cli.mjs doctor         # IMAP/SMTP 真连体检
```

许可证：MIT。完整设计见 `specs.md`。
