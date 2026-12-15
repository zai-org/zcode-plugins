# ZCode Token Usage Statusbar（Token 用量状态栏）

在 ZCode 里查看模型速度、token 用量、上下文容量、套餐额度与 Git 状态。

> **重要提示：** 安装悬浮状态条会**修改 ZCode 桌面客户端的 `app.asar`**（注入加载器与浮层；补丁可移除且保留备份）。安装成功后必须**完全退出并重开 ZCode**，只关闭窗口不算退出。本地查询只读取用量数据库；显式开启可选移动端中继后，统计会经 ZCode 官方中继转发，范围见下文。如果只要查询工具、不要状态条，见[关闭或移除](#关闭或移除)。

## 你能得到什么

- 桌面悬浮状态条：生成速度（tok/s）、本轮 / 会话 / 今日 token 用量、缓存命中率、子代理明细、上下文容量、套餐额度 chip、Git 状态 chip。悬停看明细，⚙ 面板可调整显示项。额度源按实测证据分级：未经实测的源带「实验性」徽标、默认不凭 key 自动激活（可在 ⚙ 面板打开）；单个源连续查询失败会暂停它的自动查询，面板里可「立即重试」。
- 每条回答末尾自动追加逐问速率行：tok/s、首字延迟、输出 token、生成耗时、会话累计。
- `/usage` 命令（today / week / models / current）、`token_usage` MCP 工具，以及一个教会智能体查询用量的技能。
- 源码能力：宿主模型设置中的「⚡ 拉取模型」在确认保存前检测勾选模型，可提示路径修复、补齐有依据的模型配置和工具历史兼容性警告。检测会请求当前供应商、可能消耗额度；正式渠道可用范围及操作边界见[用户指南（中文）](https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/docs/user-guide.md#拉取模型与确认检测)。
- **宠物素材库**（仅桌面端，入口在 **⚙ → 像素伙伴**）：支持粘贴 Awesome Codex Pet / Petdex 安装命令或链接在线解析安装（只生成计划，不执行命令）以及本地导入 ZIP；经逐项校验后保存在本机 `~/.zcode/zusage-pets/`，支持 V1/V2 图集、悬停打招呼、拖拽方向动画、16 向环视、缩放与窗口内自由停放。仓库与分发包不含任何第三方或同人素材，首次启用需完全重启 ZCode（见[宠物素材库指南](https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/docs/user-guide.md#宠物素材库)）。

## 环境要求

- Python **3.8+**，仅标准库，无需安装任何 pip 包。
- Hook 命令按 `zcode-python` → `python3` → `python` → `py -3` 自动回退（候选解释器低于 Python 3.8 时自动跳过；`zcode-python` 是 ZCode 自带的托管解释器——机器没有独立安装 Python 时，比如 Windows 上 `python3`/`python` 是静默失败、退出码 9009 的 Microsoft Store 存根，它是唯一能跑通的候选）。stdio MCP 服务由 ZCode 内置的 `zcode-python` 直接启动——需桌面 **3.19.0 及以上**，且预装工具已下载完成（宿主把预装工具的 bin 目录放在 MCP 子进程 PATH 首位）：不再经 `node` 中转，也无需手工改 `.mcp.json`。更旧的桌面版或预装工具尚未就绪时没有 `token_usage` MCP 工具；状态条、Hook 与 `/usage` CLI 不受影响，技能会退回 CLI。
- 以前用过独立安装器（`install.py`）？它可能把同一个 MCP 服务注册进了 `~/.zcode/cli/config.json`，导致每个会话各拉起两份 `usage_mcp.py`。插件会在会话启动时移除这些遗留注册（历史名 `zcode-token-usage-statusbar` / `token-usage` / `zusage`），且仅当其指向本插件运行目录或插件目录内的 `usage_mcp.py`；带自定义键（如 `env`）的条目与其它条目一律保留。插件自己的 `.mcp.json` 继续提供 `token_usage` 工具；需要保留可把 `ZUSAGE_KEEP_LEGACY_MCP` 设为任意非空值（如 `1`）。

## 安装与首次运行

1. 从插件市场安装本插件并保持启用。
2. 新建或重新打开会话，插件会自动安装 / 修复状态条。**这一步会修改 `app.asar`，请确认信任此项目。**
3. **完全退出并重开 ZCode。**

自动安装始终开启（旧配置 `plugin_auto_install_overlay` 与环境变量 `ZUSAGE_PLUGIN_AUTO_INSTALL` 已不再读取）；`/uninstall-overlay` 会留下卸载豁免标记，是阻止自动重注入的唯一出口。待重启/有新版本时状态条 ⚙ 齿轮显示红点（点进 ⚙ 面板「插件更新」分区后消失），也可在该分区直接点「重启 ZCode」；不再注入会话内文字提醒（自动安装失败的故障提示、远控中继补装提示，以及卸载豁免后每个插件版本一次的 Zero-Patch 运行模式说明除外）。自动安装失败时执行 `/install-overlay` 按输出排查，成功后仍需完全重启。状态条、工具栏 chip 或回答末尾的速率行不显示时，新开一个会话运行 `/zusage-doctor`：它只读、不改任何文件，逐项报告哪里不对并给出对应的修法。

GitHub 访问受限时，改用 `https://gitcode.com/tanranran/zcode-token-usage-statusbar.git#plugin-releases-gitcode` 添加市场（同一份经过校验的正式 Release；需本机装有 Git，地址里的 `.git` 不能省）。

## 移动端远程控制页面

在打开远控页面的浏览器中，用 Tampermonkey 等脚本管理器[安装正式版油猴脚本](https://github.com/ByteRax/zcode-token-usage-statusbar/releases/latest/download/zusage-mobile.user.js)。在桌面状态栏的 **⚙ → 维护 → 移动端远程控制** 开启「推送状态栏数据到远控页」（默认关闭）。同一分区也可复制「正式版脚本链接」。随后开启 ZCode 自带的「移动端远程控制」，打开 `https://zcode.z.ai/remote/`。

脚本链接指向最新正式 Release 的资产，随桌面插件发版一起更新。请搭配支持同一中继协议的桌面插件。桌面正式渠道的功能可用性以对应 Release 说明为准。从旧版本升级：旧脚本的更新地址已失效，请在脚本管理器里删除旧脚本后从上面的链接重新安装一次。安装、数据范围与排障见[移动端远程控制页面指南](https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/docs/user-guide.md#手机远控页面)。

## 工作原理与副作用

| 方面 | 行为 |
|---|---|
| Hook | `SessionStart` 同步运行文件、检查更新、未注入时自动安装，并清理 `~/.zcode/cli/config.json` 中独立安装遗留的 MCP 注册（仅限指向本插件 `usage_mcp.py` 的条目，改前在同目录留备份）；`PromptSubmit` 记录提问时间戳并追加逐问速率行。 |
| MCP 服务 | `.mcp.json` 以 stdio JSON-RPC 启动 `usage_mcp.py`，提供 `token_usage(scope)` 工具，只读本地用量数据库。 |
| 文件写入 | `~/.zcode/zcode-token-usage-statusbar/`（运行文件、配置、会话状态；凭据文件权限 `0600`）；ZCode 客户端目录内的补丁与备份（`app.asar`）；`~/.zcode/zusage3` 中的浮层设置；`~/.zcode/zusage-pets/`（仅在添加宠物或调整「我的宠物」设置时写入；卸载插件不会删除）；仅当存在独立安装遗留的 MCP 注册时改写 `~/.zcode/cli/config.json`（移除条目并在同目录留 `.zusage-mcp.bak` 改前备份，见上表 Hook 行）。卸载插件不删除个人配置。 |
| macOS 上 ZCode 自动更新 | 现版本不再重签 `ZCode.app`。旧版本状态条会重签（导致 ZCode 自带的自动更新失败，点「重启并更新」后打开的还是旧版本）：被旧版重签过的机器运行 `/zusage-doctor` 查看「ZCode 自动更新」一行；恢复方法是完全退出 ZCode，从 [ZCode 官网](https://zcode.z.ai) 下载最新版覆盖安装，再新建或恢复一个会话让状态条自动装回（之后完全退出并重开一次）。 |
| 网络 | 本地统计查询只读 SQLite，不主动上传用量；显式开启的移动端中继另见下表说明。套餐额度 chip 默认开启（⚙ 面板可关）：在**内存中**解密宿主持有的 OAuth 凭据，直连 BigModel / Z.ai 用量端点展示套餐额度；凭据绝不写入配置、日志或诊断。预估费用在常驻进程内每 12 小时匿名同步公开模型单价（`models.dev`）与美元汇率（只下载不上传，设 `"pricing": {"fetch": false}` 可彻底关闭）。插件更新会从已配置来源下载代码（更新日志卡片从 GitHub/GitCode 接口拉取 Release 说明）。在宠物素材库主动执行在线解析安装时，仅直连指定画廊域名（`api.github.com`、`raw.githubusercontent.com`、`petdex.dev`、`assets.petdex.dev`），不执行粘贴命令，不发送凭据或安装统计。可选的 SSH/WSL 远端查询走你自行配置的连接通道；插件不解密复用宿主密码或私钥口令，也不自动部署。Git chip 只在本机只读执行 `git` 查询（不 fetch、不联网）。 |
| 提示词增强 | 仅在主动增强或测试时，将草稿发送给相应的模型供应商，可能消耗额度或产生费用。 |
| 远控页面用量推送 | 默认关闭，仅显式布尔 `mobile_relay.enabled: true` 启用，经官方中继 `wss://zcode.z.ai/api/v1/remote/ws2` 推送，本项目不新增自有服务器。插件载荷无端到端加密，服务端可见；下行包括当前远控会话标识与数值统计、所属主机的今日及项目聚合（可能包含其他会话贡献），不含正文、工作区路径或凭据。远控页面上行仅含显示偏好与代际计数。此开关只控制插件扩展，不影响官方远控普通消息。 |
| 执行的命令 | 随插件分发的 Python 脚本；`git`（只读状态查询）；仅对你配置过的远端查询使用 `ssh`/`wsl.exe`。 |
| 第三方代码 | 不捆绑任何第三方代码——纯 Python 3.8 标准库 + 原生 JavaScript（Electron 主进程 CommonJS）。MIT 许可证；源码在 [ByteRax/zcode-token-usage-statusbar](https://github.com/ByteRax/zcode-token-usage-statusbar)。 |

SSH/WSL 远端会话需要在每台远端手工部署同版本 `zusage.py`；远端、额度源与多窗口的完整说明见[用户指南](https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/docs/user-guide.md)。

## 关闭或移除

- `/uninstall-overlay`——移除状态条，保留卸载豁免标记，保留个人配置。
- `/uninstall-overlay` 之外没有关闭自动安装的开关（恒开）；只保留查询工具请用它。
- `"answer_rate_line": false`——关闭逐问速率行（下一问生效）。
- `"enhance_enabled": false`——在状态条 ⚙ →「提示词增强」→「增强提示词按钮」关闭，隐藏工具栏按钮并禁用新测试。
- `"restart_notice": false`——关闭更新/待重启的红点提醒（状态条 ⚙ 与「插件更新」项；命令行输出与故障提示不受影响）。
- `"quota_enabled": false`——停止套餐额度查询并隐藏额度 chip（此后不再读取凭据）。
- `"insights_entry_enabled": false`——隐藏左侧主导航的「上下文洞察」入口（ZCode 4.0+ 扩展视图）。「上下文组成」标签页、`/context` 与弹层「上下文明细」按钮照常可用。在状态条 ⚙ →「通用」→「显示『上下文洞察』入口」关闭，切换后数秒内生效，无需重启。
- `"auto_compact_patch": false`——关闭自动压缩上下文阈值注入（v188 起默认开；建议用 ⚙ 面板开关）。给客户端引擎打按版本白名单的补丁，使压缩触发点成为可配置的窗口百分比；关闭开关即还原引擎字节。只影响桌面客户端，终端 CLI 不受影响。
- `"plugin_auto_update": false`——关闭更新检查。
- `"mobile_relay": {"enabled": false}`——停止插件握手公告、统计查询及快照推送，默认关闭；不影响官方远控，无需另行关闭远控页面上行。
- 彻底移除：先关自动更新，执行 `/uninstall-overlay`，再在 ZCode 设置里卸载插件并完全重启。**只卸载插件不会移除状态条。**

## 配置

默认运行配置在 `~/.zcode/zcode-token-usage-statusbar/config.json`——只合并需要修改的字段。除上述开关外还覆盖远端目标、额度源与显示选项；见 [`config.example.json`](https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/config.example.json) 与[用户指南](https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/docs/user-guide.md)。

**WorkBuddy 数据源（可选）**：`"host": "workbuddy"`（或 `"auto"`）可让查询改读 `~/.workbuddy/workbuddy.db`（会话级上下文与 credit）与会话正文 `projects/*/*.jsonl`（逐请求 token / 缓存 / 思考 / credit / 工具调用）；文件在别处时用 `"hosts": {"workbuddy": {"db_path": "..."}}` 或环境变量 `ZUSAGE_WORKBUDDY_DB`，CLI/MCP 也可单次 `--host workbuddy` / `host: "workbuddy"` 覆盖。缺省仍是 `zcode`；WorkBuddy 没有 asar 链，状态条改走 CDP 注入输入卡。详见 [docs/hosts.md](https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/docs/hosts.md)。

## 源码与许可证

MIT — [ByteRax/zcode-token-usage-statusbar](https://github.com/ByteRax/zcode-token-usage-statusbar)。欢迎中英文 issue 与 PR。致谢与第三方许可见[根 README](https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/README.zh-CN.md#致谢与第三方许可)。

更新落盘后，状态条脚本、统计查询与主进程模块自动热重载、无需刷新页面；客户端注入壳等冷文件变更需完全退出 ZCode 再打开，详见[用户指南](https://github.com/ByteRax/zcode-token-usage-statusbar/blob/main/docs/user-guide.md#更新与热加载的生效方式)。
