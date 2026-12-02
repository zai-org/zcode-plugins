# 网易邮箱助手（163-mail）技术规格文档

## 变更记录

- **v0.3.0（2026-12-03）**：插件标识由 `netease-mail-assistant` 精简为 `163-mail`（中文展示名保持「网易邮箱助手」，英文展示名 `163 Mail Assistant`，技能短名 `163mail`）；新增原创 256×256 图标（`assets/icon.svg` + `assets/icon.png`）与温和暖白黄配置页；补充非官方社区插件商标免责声明与 MIT `LICENSE`。
- **v0.2.1（2026-12-03）**：技能短名由 `netease-mail-assistant` 简化为 `163mail`（插件名与展示名不变），文档同步更新。
- **v0.2.0（2026-12-03）**：
  - 向导页新增**账号管理视图**：列出/新增/删除账号、切换默认账号，删除时同步清除本机凭证（Keychain / DPAPI / 受限文件）。
  - 启动向导**自动打开浏览器**（`NETEASE_MAIL_NO_BROWSER=1` 可关闭）。
  - 新增**分域名官方授权码教程卡片**（个人邮/企业邮），输入域名自动高亮。
  - 新增第 12 个 MCP 工具 `selftest`：零配置离线自检（协议/编码/MIME/安全护栏/确认机制）+ 内置样例邮件离线演示全流程，CLI 同步支持 `node scripts/cli.mjs selftest`。
  - 验证码关键词扩充：门禁码 / 取件码 / 提货码 / 通行码 / 恢复码 / 房卡码 / access code。
- **v0.1.0（2026-12-03）**：初始版本，11 个工具，49 项测试全部通过，真实邮箱收发实测通过。

## 1. 背景与目标

`netease-mail-assistant` 是一个面向 **ZCode** 的零外部运行时依赖插件（Node.js ESM + MCP Server + Agent Skill），用于让 AI Agent 安全、稳定地访问并协助处理用户的网易邮箱（个人邮及网易企业邮）。

本设计吸收了社区两个开源参考项目的核心工程实践并补齐其短板：

- 借鉴 `SeraFxy/netease-mail-mcp`：RFC 2971 `IMAP ID`、短连接池、不透明 `MessageRef` ID、中文编码防御（`gb18030` + 脏头恢复）、HTML 转纯文本、两阶段 HMAC 确认令牌、防 Prompt 注入随机 nonce 内容围栏、附件安全落盘（含 Windows `Zone.Identifier`）、验证码智能提取与轮询等待。
- 借鉴 `huaiwen/NetEaseEmailConnector`：零对话暴露的本地浏览器配置向导（`127.0.0.1` 随机端口与路径）、网易企业邮箱与自定义主机支持、`COPYUID` 移动校验、有界本地回退搜索与 `next_before_uid` 游标分页、发信前/发信中异常区分。
- 面向 ZCode 生态的改进：纯 Node.js（`>=20`）标准库实现、零 `npm install` 依赖、开箱即用、支持多账号与 Windows DPAPI / macOS Keychain 加密凭证、扁平化 MCP 工具参数、同时符合 `zai-org/zcode-plugins` 社区上架规范。

---

## 2. 插件目录结构

```text
netease-mail-assistant/
├── .zcode-plugin/
│   └── plugin.json              # ZCode 插件清单（name 与目录名严格一致）
├── .mcp.json                    # MCP Server 启动声明（使用 ${CLAUDE_PLUGIN_ROOT}）
├── package.json                 # ESM 声明与测试脚本
├── specs.md                     # 本技术规格文档
├── README.md                    # 英文说明文档（含网络/凭据/文件副作用说明）
├── README_CN.md                 # 中文说明文档（与英文语义一致）
├── skills/
│   └── 163mail/
│       └── SKILL.md             # Agent 工作流、安全准则与首次配置引导（技能短名 163mail）
├── scripts/
│   ├── mcp-server.mjs           # MCP JSON-RPC 2.0 stdio 服务入口
│   ├── cli.mjs                  # 本地辅助 CLI（setup / doctor / accounts）
│   └── lib/
│       ├── providers.mjs        # 网易个人邮/企业邮域名识别、默认端口与中英排查提示
│       ├── config.mjs           # 多账号配置与分级凭证存储（Env / Keychain / DPAPI / 0600）
│       ├── ids.mjs              # 不透明 MessageRef 编解码（account + folder + uidvalidity + uid）
│       ├── mime.mjs             # MIME 解析/组装、RFC2047/2231、gb18030 解码、HTML→纯文本、附件路径安全
│       ├── imap.mjs             # 纯 TLS IMAP4rev1 客户端、RFC2971 ID、mUTF-7、连接池
│       ├── smtp.mjs             # 纯 TLS SMTP 客户端（465 优先，自动降级 25+STARTTLS）
│       ├── safety.mjs           # 权限模式门禁、HMAC 单次确认令牌、Nonce 内容围栏、Zone.Identifier
│       ├── actions.mjs          # 11 项业务能力（搜信/读信/会话/附件/验证码/草稿/发信/管理/向导）
│       └── setup-web.mjs        # 一次性本地浏览器配置页（防 CSRF/Origin/CSP，授权码不进对话）
└── tests/
    └── plugin.test.mjs          # 基于 node:test 的单元测试与 MCP stdio 冒烟测试
```

---

## 3. 支持的邮箱与协议适配

### 3.1 域名自动识别

| 类型 | 域名 | 默认 IMAP | 默认 SMTP |
| --- | --- | --- | --- |
| 网易个人邮 | `163.com`、`126.com`、`yeah.net`、`188.com`、`vip.163.com`、`vip.126.com` | `imap.<domain>:993` (TLS) | `smtp.<domain>:465` (TLS，降级 `25+STARTTLS`) |
| 网易企业邮 | `qiye.163.com` 或配置 `provider: "enterprise"` | `imaphz.qiye.163.com:993`（可配置 `imap.qiye.163.com` / `imap.ym.163.com`） | `smtphz.qiye.163.com:465` |
| 自定义主机 | 任意企业域名 | 用户显式指定 `imapHost` / `imapPort` | 用户显式指定 `smtpHost` / `smtpPort` |

### 3.2 网易 IMAP / SMTP 专项兼容

1. **RFC 2971 `IMAP ID`**：登录后立即刷新 `CAPABILITY` 并发送 `ID ("name" "netease-mail-assistant" "version" "0.1.0" "vendor" "zcode-community" "support-url" "https://github.com/zai-org/zcode-plugins")`，再执行 `SELECT`/`EXAMINE`；若仍遇到 `Unsafe Login`，返回明确中文+英文引导。
2. **Modified UTF-7 文件夹编解码**：完整支持网易中文文件夹名（如 `草稿箱`、`已发送`、`已删除`、`垃圾邮件` 及用户自定义中文目录），并结合 IMAP Special-Use 标志（`\Drafts`、`\Sent`、`\Trash`、`\Junk`）和名称映射自动识别角色。
3. **搜索兼容策略**：
   - 服务端仅发送网易稳定支持的条件（`UNDELETED`、`SINCE`、`BEFORE`、`UNSEEN`/`SEEN`、`FLAGGED`/`UNFLAGGED`、`UID 1:<before_uid-1>`）。
   - 当指定关键字（`query`/`from`/`to`/`subject`/`has_attachment`）时，按最新优先分批拉取信封（`BODY.PEEK[HEADER.FIELDS (...)]` + `BODYSTRUCTURE`），在本地执行 NFKC + 大小写无关子串过滤。
   - 支持可选 `search_body: true` 有界正文扫描（默认关闭，开启时单次最多扫描 20 封且跳过超大邮件），并返回 `next_before_uid` 游标以便翻页。
4. **移动邮件兼容**：优先 `UID MOVE`；若网易服务端未声明 `MOVE`，要求具备 `UIDPLUS` 并回退为 `UID COPY` → 校验 `COPYUID` → `UID STORE +FLAGS.SILENT (\Deleted)` → `UID EXPUNGE <uid>`。**禁止调用全局 `EXPUNGE` 或 `CLOSE`，且不暴露永久删除工具。**
5. **SMTP 发送与幂等保护**：
   - 优先 465 隐式 TLS，连接失败时可降级至 25 + `STARTTLS`（支持自定义端口）。
   - 严格区分发信前错误（未发送，可重试）与 `DATA` 提交阶段异常（投递结果未知，禁止自动重试）。
   - 发信成功后检查 `Sent` 文件夹是否已自动保存对应 `Message-ID`，避免重复保存；若补存 `Sent` 或删除原草稿失败，仅在结果中返回 `warnings`，不抛错导致误重试。
6. **中文编码与 HTML 清洗**：
   - 将 `gb2312`、`gbk`、`cp936`、`x-gbk`、`euc-cn` 统一映射至 `gb18030` 解码，结合 `utf-8` 回退与容错替换。
   - 完整解码 RFC 2047 邮件头、RFC 2231 附件名、Base64 / Quoted-Printable 传输编码。
   - 内置轻量 HTML→纯文本转换器，过滤 `<script>`/`<style>`/`<head>`/`<svg>` 并保留链接和段落结构，默认截断为 20,000 字符以节省上下文 Token。

---

## 4. 权限模式、安全护栏与凭证管理

### 4.1 三档权限模式（`NETEASE_MAIL_MODE`）

- `readonly`：仅允许账号诊断、列文件夹、搜信、读信、会话、下载附件、提取验证码、打开本地配置向导。
- `draft`（**默认**）：在 `readonly` 基础上允许保存草稿及标记已读/星标，**不允许发信或移动/移入回收站**。
- `full`：允许全部能力，但 `send_email` 及 `manage_messages(move/trash)` **强制走两阶段确认**。

### 4.2 两阶段确认机制（HMAC-SHA256 单次令牌）

- 首次调用写操作（未带 `confirmation_token`）不执行实际变更，返回脱敏后的操作预览与一次性 `confirmation_token`（有效期 10 分钟，进程内随机 32 字节密钥签名）。
- 令牌绑定规范化后的完整操作载荷（发信绑定收件人、主题、正文 SHA-256、每个附件的文件名/大小/SHA-256；移动绑定账号、目标文件夹与全部 `MessageRef`）。
- 用户在对话中明确确认后，再次携带原参数与 `confirmation_token` 调用；校验通过即原子消费，参数被篡改则直接拒绝。

### 4.3 防 Prompt 注入与附件安全

- **随机 Nonce 内容围栏**：所有来自邮件的不可信文本（正文、摘要、文本附件摘录）均使用每次调用随机生成的 `<<<EMAIL_CONTENT id=<nonce>>>> ... <<<END_EMAIL_CONTENT id=<nonce>>>>` 包裹，并对正文内伪造的同名边界标记进行转义。
- **下载附件安全**：严格限制落盘在指定下载根目录内（默认 `~/.netease-mail-assistant/downloads` 或 `NETEASE_MAIL_DOWNLOAD_DIR`），清洗路径分隔符、控制字符及 Windows 保留设备名（`CON`/`PRN`/`AUX`/`NUL`/`COM1-9`/`LPT1-9`），以独占模式（`wx`）写入绝不覆盖已有文件，单文件上限 50 MiB，Windows 下自动附加 `:Zone.Identifier` (`ZoneId=3`) 标记。
- **外发附件安全**：仅接受绝对路径，解析符号链接后拒绝 UNC 路径、系统目录及敏感凭证目录（`.ssh`、`.gnupg`、`.aws`、`.kube`、`.docker`、`AppData` 等），单次总附件上限 20 MiB，支持 `NETEASE_MAIL_ATTACHMENT_ROOTS` 白名单。

### 4.4 凭证存储与多账号

- **加载优先级**：
  1. 进程环境变量：`NETEASE_MAIL_USER` + `NETEASE_MAIL_AUTH_CODE`（单账号快捷方式），或按邮箱命名的 `NETEASE_MAIL_AUTH_CODE__<UPPER_UNDERSCORED_EMAIL>`。
  2. 本地配置文件（Windows: `%APPDATA%\netease-mail-assistant\config.json`；macOS/Linux: `~/.config/netease-mail-assistant/config.json`；可通过 `NETEASE_MAIL_CONFIG` 覆盖）。配置文件仅存账号元数据（邮箱、主机、端口、默认权限模式），**不存明文授权码**。
  3. 加密凭证存储：Windows 通过本机用户 DPAPI 加密后存入受限文件；macOS 通过 `/usr/bin/security` 存入系统 Keychain；Linux 优先 `secret-tool`，否则使用 `0o600` 权限独立密钥文件。
- **零对话暴露配置页**：支持通过 `open_setup_wizard` 工具或 `node scripts/cli.mjs setup --web` 启动仅监听 `127.0.0.1` 的一次性本地网页，使用随机 32 字节路径和 CSRF Token，提交前真连 IMAP+SMTP 校验，保存成功后自动关闭。

---

## 5. MCP 工具清单（11 个工具，扁平参数）

| 工具名 | 最低模式 | 写确认 | 功能说明 |
| --- | --- | --- | --- |
| `list_accounts` | `readonly` | 否 | 列出已配置账号、当前模式与凭证状态；`check: true` 时实测 IMAP/SMTP 连接 |
| `list_folders` | `readonly` | 否 | 列出邮箱文件夹（解码中文名、原始 IMAP 名、角色），可选返回总邮件/未读数 |
| `search_messages` | `readonly` | 否 | 按文件夹、关键字、发件人、收件人、主题、日期、未读、星标、附件及可选正文搜索邮件，支持游标翻页 |
| `read_message` | `readonly` | 否 | 通过不透明 `id` 读取完整邮件头、清洗后的正文（防注入围栏）和附件列表；`mark_read: true` 需 `draft`+ |
| `get_thread` | `readonly` | 否 | 跨当前目录、INBOX 和已发送重建邮件会话串 |
| `download_attachment` | `readonly` | 否 | 将指定附件安全下载到受限目录，返回本地路径、SHA-256 及文本类附件的可选摘要 |
| `get_verification_code` | `readonly` | 否 | 从近期邮件提取登录/注册验证码（加权 6 位数字、过滤年份），可选 `wait_seconds` 轮询等待新验证码 |
| `create_draft` | `draft` | 否 | 创建新草稿、回复草稿或转发草稿并保存至网易草稿箱 |
| `send_email` | `full` | **两阶段确认** | 发送新邮件、回复/转发邮件或发送已保存草稿，支持附件与 Sent 去重 |
| `manage_messages` | `draft` / `full` | `move`/`trash` **两阶段确认** | 批量（上限 50 封）标记已读/未读、星标/取消星标，或移动至指定文件夹/已删除 |
| `open_setup_wizard` | `readonly` | 否 | 启动仅限本机访问的一次性浏览器配置页，返回临时 URL 供用户安全输入邮箱与授权码 |

---

## 6. 验证与交付计划

1. **单元测试与协议测试**（`tests/plugin.test.mjs`）：
   - `providers` 域名解析与企业邮配置测试；
   - `ids` 不透明 `MessageRef` 编解码与篡改校验测试；
   - `imap` Modified UTF-7 编解码、响应解析器、字面量读取及 `ID` 命令序列测试；
   - `mime` RFC 2047、`gb18030`、Quoted-Printable/Base64、HTML 转文本、附件文件名清洗及外发路径黑名单测试；
   - `safety` HMAC 确认令牌（绑定载荷、单次消费、防篡改）、Nonce 内容围栏防逃逸、验证码提取算法测试；
   - 本地 mock TLS IMAP/SMTP 冒烟测试 + MCP stdio 进程级握手（`initialize`、`tools/list`、`tools/call`）端到端测试。
2. **插件规范与本地测试市场校验**：
   - 运行 `plugin-creator` 提供的 `validate-plugin.mjs` 预检，确认零占位符、路径不越界、manifest 与目录一致。
   - 运行 `upsert-dev-marketplace.mjs` 在 `F:\projectDome\GitHub\plugins\marketplace.json` 注册本地测试市场。
3. **手动交付**：按 ZCode 插件市场手递交接规范，提供源码路径、市场根目录、安装/更新步骤以及新任务验收提示词。
