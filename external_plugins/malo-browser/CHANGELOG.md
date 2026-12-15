# Changelog

## 0.5.1

2026-12-14。评审全修轮：修掉七处经独立复核确认的缺陷——登录密码守卫的覆盖缺口、数值参数被强转、`type` 没有时长上限、
登录控件自动识别选错、启动清扫误删、账户预检与运行时口径不一、按键表两处边界错误。工具清单（27 个）、事件名与能力清单不变。
对外收紧的行为（数值参数、`type` 时长、登录自动识别、Python 账户预检）与新增的事件字段（`reason`）在各条内写明。

- **`login` 的 GET 密码守卫补齐子框架与弹窗两条路，弹窗目标地址过导航闸门。**此前守卫与通用导航闸门只监听主框架的
  `will-navigate` / `will-redirect`：表单 `target` 指向 iframe 的 GET 提交会把明文密码带进子框架地址，`target=_blank` 的
  提交则让密码原样进入 `setWindowOpenHandler`，被原样写进 `navigation.popup_blocked` / `popup_adopted` 事件与动作结果；
  adopt 模式更是只要地址以 http(s) 开头就 `loadURL`，内嵌 credentials 的地址照样打开。现在登录期间同时监听
  `will-frame-navigate`（子框架导航同样在提交前拦下并回 `unsafe_get_form`），并给弹窗处理挂上密码审查——地址带着刚输入的
  密码的弹窗不开，只回报脱敏后的地址，同样回 `unsafe_get_form`；两样都在登录结束时撤下。弹窗目标地址先过导航闸门，被拒的
  不 adopt。**没有把主框架的「只放 http/https」套到子框架上**：隐藏窗口的真实 Electron 实测，页面自带的 `blob:` / `data:`
  iframe 会触发 `will-frame-navigate`，只放 http(s) 会把它们拦掉；而 `file:` 与内嵌 credentials 的 iframe 地址在导航开始前
  就被 Chromium 拦掉、根本不触发这个事件。所以子框架这一侧只留登录期间的密码守卫，不加会话级的子框架闸门。
- **被闸门拦下的地址不再把 credentials 写进事件与结果。**`navigation.blocked` / `redirect_blocked` / `popup_blocked` 与
  `result.popup.url` 里，URL 内嵌的用户名与口令换成 `%5Bredacted%5D`；被拒的弹窗事件新增 `reason` 字段。
- **数值参数只认 JSON 数字。**工具参数的 `readInteger` 与 `POST /v1/sessions` 的 `width` / `height`、
  `/v1/profiles/prune` 的 `min_idle_days`、`/v1/profiles/:name/import` 的 `session_cookie_ttl_days` 此前都先过一遍
  `Number()`：`assert {count: null}` 被当成 `count: 0`（页面没有该元素时断言假通过），`navigate {timeout_ms: "1000"}`、
  `snapshot {max_items: true}` 被静默接受，`min_idle_days: null` 被当成 0——配合 `apply: true` 会删掉全部闲置 profile。
  现在字符串、布尔、`null`、数组一律 400 并点名字段；`GET` 路由的查询串仍在入口处显式转成数字。
- **`type` 有逐字等待总时长上限，Python 客户端的超时跟着算。**服务端 `type` 此前没有任何总时长约束（5000 字符 ×
  1000 ms 可跑约 5000 秒，一直占着会话与租约），Python 客户端却只等 130 秒，在服务端正常执行时先报读超时。现在服务端
  要求 字符数 × `delay_ms` ≤ 120000 毫秒，超出即 400 `E_UNSUPPORTED`（写进工具清单与文档）；Python 客户端按
  码点数 ×（`delay_ms` + 每字符 10 ms 余量）计算 `type` 调用以及 `run_steps` 里 `type` 步骤的超时。
- **`login` 自动识别只在密码框所在的表单里找控件。**此前用户名会回退到全页第一个 `input[type=text]`（常见是顶部搜索框），
  提交按钮找不到「登录 / sign in」文案时取全页第一个可见 button（可能是 Cookie 横幅的接受按钮），页头的「登录」链接或
  排在前面的「使用 Google 登录」按钮也会被选中。现在先定位密码框及其所属 `<form>`，在表单内先认提交控件、再认带登录文案的
  元素；密码框不在任何表单里才看全页。表单里找不到用户名输入框或提交按钮就如实回 `login_fields_not_found` /
  `submit_button_not_found`，不去页面别处猜；显式给的 `*_selector` 不受表单范围限制。
- **启动清扫不再误删仍在使用的租约目录。**保留期此前只看到 `downloads` / `artifacts` 目录本身的 mtime（遍历深度 3），
  而持续追加的 `events.jsonl` 或后来才写完的文件不刷新所在目录的 mtime，重启后可能把刚写过的租约目录当成过期删掉。现在
  按目录树里最新文件的修改时间算（深度 4）。原有「按最新的那个文件算」用例其实被写文件时刷新的目录 mtime 兜住了，
  修正为真的只让文件是新的；另补 `events.jsonl` 持续追加的场景。
- **Python 账户预检与运行时加载器收口到同一份契约。**预检此前接受目录布局、目录里的旧格式单账户文件和
  `MALO_ACCOUNTS_DIR`，而运行时只读 `MALO_BROWSER_ACCOUNTS` 指向的单个 `schema_version: 1` 文件并拒绝目录——预检会对
  运行时根本加载不了的配置报 ready。收口方向是收紧预检，不给运行时加载器加新入口：`list_accounts(accounts_file=None)`
  只认这一种文件布局，`MALO_ACCOUNTS_DIR` 与「`accounts.json` 不存在就退到同级 `accounts/` 目录」的回退一并去掉
  （`list_accounts` 的关键字参数由 `accounts_dir` 改名为 `accounts_file`）。新增跨语言一致性用例：同一组输入（合法文件、
  空账户文件、目录、旧格式、未知顶层字段、明文密码、权限过宽、缺成功条件、不同源、文件不存在）下，预检 CLI 与
  `loadAccountProfile` 给出同一结论。
- **按键表两处边界错误。**`isSupportedKey` 用 `key in NAMED_KEYS` 会把原型链上的 `toString` / `constructor` /
  `__proto__` 当成具名键，随后读不存在的属性抛 `TypeError`；现只认自有键，`press` 对这类键回 `E_UNSUPPORTED`。
  `keyEventText` 按 UTF-16 长度判定可打印字符，emoji 等 BMP 之外的字符被接受却在 `type` / `press` 里静默不输入（返回值
  仍按码点数报已输入）；现按码点判定，这类字符同样带 text 发 keyDown（真实 Electron 实测 🚀 / 𝕏 落进输入框）。
  Shift 只转换字母的大小写且结果必须仍是一个码点（`"ß".toUpperCase()` 是 `"SS"`）；数字与标点在 Shift 下原样输入的
  行为不变，补了用例钉住。

验证：typecheck、620 条 vitest 用例（44 文件，0.5.0 为 550 条 / 42 文件）、46 条 Python 客户端离线用例（0.5.0 为 42 条）
全绿；另起隔离数据目录、隔离端口的隐藏 daemon 在真实 Electron 45.1.0 上端到端验证了本轮修复（`target=iframe` 与
`target=_blank` 的 GET 提交被拦且 `events.jsonl` 零明文、`blob:` / `data:` iframe 照常加载、带 credentials 的弹窗不 adopt、
emoji 经 `type` 落进输入框、`type` 总时长边界、`count: null` 与 `width: "1280"` 回 400）。

## 0.5.0

安全加固、性能与上下文预算优化、多消费方隔离及零密钥账户预检；工具清单（27 个）、事件名与能力清单不变。

- **`login` 拦截 GET 表单密码泄露，修正 `credentials_used` 与 `success_selector` 可见性契约。**此前密码框带 `name` 且表单以 `GET` 提交时，明文密码会被序列化进 URL 查询串并进入 `final_url`、`events.jsonl`、会话摘要与浏览器历史；现提交前检测到显式 `method="get"`（含按钮 `formmethod="get"`）且密码框带 `name` 时直接拒绝（`ok: false, reason: "unsafe_get_form", credentials_used: false`），同时在登录期间挂载 `will-navigate` / `will-redirect` 拦截器拦下任何未写 `method`（HTML 默认 GET 且未被页面脚本 `preventDefault`）或重定向把密码带进 URL 的导航，保持单页应用 `<form onSubmit>` 零影响。`credentials_used` 改为如实反映是否真的向页面输入了凭据（未找到登录框或提交前被拒时为 `false`）；`success_selector` 改为要求匹配元素实际可见（不再把常驻 `display:none` 的隐藏节点误判为已登录）。
- **消除 `navigate` 双重静默等待与 Python 客户端冷启动轮询延迟，补足客户端超时余量。**`settleNavigation` 将 `networkAlmostIdle` 从静默计时起点改为就绪布尔条件，`quietFor` 从最后一次 DOM 变化或导航开始起算，静态页 `waited_ms` 从约 1.12 秒降至约 600–700 毫秒，而加载后继续改 DOM 的页面仍等待最后一次变化后满 600 毫秒。`malo_client.py` 冷启动轮询从固定睡 1.5 秒改为自适应退避（`0.1s` → `0.25s` → `0.5s`）；基础长操作超时上调至 `130.0s` 并按入参 `timeout_ms` / `ms` 自动附加余量，避免 `120000ms` 顶格等待在服务端正常返回前先触发客户端 socket 超时。
- **动作后观测开关（`observe` / `observe_steps`）与 `snapshot` 总字符预算（`max_total_chars`）。**全部 14 个动作工具新增可选布尔参数 `observe`（默认 `true`；设为 `false` 时跳过动作后轻量页面观测并返回 `observation: null`）；`run_steps` 新增 `observe_steps`（默认 `true`；设为 `false` 时中间动作步骤默认跳过观测，仅最后一步或显式 `observe: true` 的步骤执行观测）。`snapshot` 新增 `max_total_chars`（默认 `32000`，范围 `1000`–`200000`），跨全部分区与嵌套 iframe 快照限制序列化总体积，超预算时自动裁剪末尾内容并标记 `total_truncated: true`。
- **独立 `broker_file` 冷启动端口隔离与零密钥账户/状态预检 CLI。**`ensure_daemon` / `acquire_lease` / `open_session` 新增显式 `daemon_port` 参数：对尚未运行的非默认 `broker_file`，未传 `daemon_port`（且 broker 文件未记录独立端口）时直接 fail-loud 提示传入 `daemon_port` 或手动带端口启动，杜绝静默落回并占住默认端口 `7410`。`malo_client.py` 新增 `list_accounts()`、`daemon_status()` 及命令行入口（`python3 clients/python/malo_client.py accounts --json`、`status --json`），校验仓库外账户文件权限与同源约束，仅输出账户 ID、域名、profile 与 `has_username` / `has_password` 布尔就绪态，绝不暴露任何密钥或 token。
- **仓库根 `marketplace.json` 图标改为相对路径 `./assets/malo-browser/icon.png`**，与仓库验收闸对齐。

## 0.4.3

Codex 插件完整兼容与三端安装指引收口；浏览器运行时行为、工具清单（27 个）、事件名与能力清单不变。

- **补齐 Codex 仓库根直装与完整插件元数据。**新增 `.agents/plugins/marketplace.json`（`.gitignore` 放行该清单，其余 `.agents/` 仍忽略），Codex 用户可直接通过 `codex plugin marketplace add Lumos-789/malo-browser && codex plugin add malo-browser@malo-browser` 安装。`.codex-plugin/plugin.json` 补齐 `interface.logo`、`interface.composerIcon`、`interface.defaultPrompt`、`interface.brandColor`、`interface.websiteURL`，并将 `capabilities` 对齐 Codex 枚举 `["Interactive", "Read", "Write"]`；单测 `malo-tools.test.ts` 新增对 `.codex-plugin/plugin.json` 与 `.agents/plugins/marketplace.json` 的防漂移断言。
- **插件缓存副本判定覆盖仓库根直装与 DSH 形态。**`clients/python/malo_client.py` 的 `_require_runtime_here()` 与 `_repo_version()` 新增识别 Codex / ZCode / DSH 插件缓存目录（即使带 `package.json` 或由 `MALO_REPO` 误指），既不会误杀运行中的旧 daemon，也会明确提示不要在缓存目录里 `npm install` 并引导设置 `MALO_REPO` 指向本地源码仓（附离线单测）；`scripts/pack-dsh-bundle.sh` 同步纳入 `clients/`，与文档口径一致。
- **重写双语 README 安装章节，面向三端用户给出即抄即用指引。**`README.md` 与 `README_CN.md` 顶部安装区按 Codex / ZCode / DSH 分节给出完整安装、升级、卸载命令与本地运行时构建步骤；`skills/malo-browser/SKILL.md` 补充插件缓存与 Codex 沙盒 loopback 权限说明。

## 0.4.2

整体优化轮：修复四处功能正确性缺陷、收口 HTTP 路由与工具参数校验为单一事实源，并降低外部用户安装插件后首次拉起运行时的门槛；工具清单（27 个）、事件名与能力清单不变。

- **修复 `importProfileLogin` 永久锁死 profile 活跃计数并补齐互斥。**此前登录态导入复用 `ProfileStore.touch()`，在写入登记的同时把 `active` 活跃引用计数加 1 却永不释放，导致导入后的 profile 无法被 `clear`（409 `E_PROFILE_LOCKED`）或 `prune`，只能重启 daemon。现拆出 `ProfileStore.recordUse(name, { registerActive, countSession })` 与容量预检 `assertCanCreate`：导入在 `withProfileLock` 锁内先检查 profile 上限（不留下孤儿分区），导入后只更新时间戳、不占活跃计数也不计会话数；`pruneProfiles` 在锁内复核闲置时间，不会误删刚刚完成导入的 profile。

- **修复 `wait_for` 在 `state: "hidden"` 与 `timeout_ms: 0` 下的边界错误。**`wait_for` 等元素隐藏时，元素不在 DOM 中此前会一直轮询直到超时，与 `assert` 的 `hidden` 语义相反；`timeout_ms: 0` 此前直接跳过检查判超时。现 `state: "hidden"` 对不存在的元素立即成立（与 `assert` 一致），`timeout_ms: 0` 执行一次即时检查。

- **`observe` / `snapshot` / `extract` 纳入 `BrowserSession.running()` 生命周期保护，且 `login` 不再吞掉会话关闭异常。**三项读操作进行期间计入 `inflight`（不被空闲回收），会话关闭时立刻以 `E_SESSION_NOT_FOUND` 终止；`login` 在执行动作期间遇到 `E_SESSION_NOT_FOUND` 直接透传，不再伪装成 `ok: false` 的 200 响应。

- **强制执行工具清单的 `additionalProperties: false`，直连路由统一委托给 `invokeMaloTool`。**此前清单声明了 `additionalProperties: false`，但运行时会静默忽略拼错的参数名（如 `timeoutMs`）与非布尔开关（如 `"false"`）；直连路由（`/navigate`、`/observe`、`/actions`、`/events`、`/login`、`/watch`）与 `/tools/*` 各维护一套校验且尺寸边界已漂移。现所有会话工具与直连路由共用 `assertKnownToolArgs` 与 `invokeMaloTool` 单一校验入口（`POST /v1/profiles/prune` 同步收紧 `apply` 为布尔值），未知参数与类型错误统一返回 400 `E_BAD_REQUEST`；已删除的 `wait_for.human`、`login.mode=watch`、`login.focus/keep_visible` 以及整页动作误传 `frame` 保留定向迁移提示。

- **Python 客户端加固与外部安装体验优化。**`MaloSession.call()` 在发请求前先检查 `lease._ensure_usable()`（心跳失败后立即明确报租约失效，`session.close()` 收尾照常兜住不抛）；`_default_call_timeout` 补齐 `navigate` / `wait_for` / `assert` / `sleep` 及 `run_steps` 内的 `navigate`，并对非法类型 / `None` / 非有限数值回退默认值（交给服务端报 400，不在客户端抛 `TypeError`/`ValueError`）；`open_session` 与 `new_session` 透传 `popup` / `permissions` / `track_holder`。客户端新增 `MALO_REPO` 环境变量解析，让市场安装的插件副本也能自动定位并拉起本地已构建的源码仓 daemon。

- **一键准备脚本与技能/文档收口。**`package.json` 新增 `npm run setup`（`npx install-electron && npm run build`）和 `npm run build:daemon`（仅编主进程）；`SKILL.md` 与双语 README 以 Agent 浏览器运行时为主线，明确 `ffmpeg`/`ffprobe` 仅演示录制模式需要，把 Demo 录制模式收成外链段落；清理 `src/` 中两处内部项目注释残留，统一 `docs/malo-tools.md` 示例路由。

验证：typecheck、533 条 vitest 用例（41 文件）、30 条 Python 客户端离线用例（Python 3.14 与系统 Python 3.9 各一遍）、`npm run smoke:malo` 与 `npm run smoke:toolbar`、`public_release_gate`、`simplify_gate`、`plugin_acceptance` 全绿，并经独立子代理交叉审计闭环 6 项发现。

## 0.4.1

0.4.0 发布后一轮深度审查及其返工的修复：十处缺陷、一处失败说明与一批文档更正，工具清单、事件名与能力清单不变。
其中四处收紧落在文档早已写明、实现却没做到的地方——选择器语法错误回 400、参数上界、不报假成功、密码框的值读不到。

- **Python 客户端在全新克隆里能走通主路径。**`electron` 包没有安装脚本：`npm install` 只装包，二进制要到
  第一次 `require('electron')` 才下载，而客户端直接读 `node_modules/electron/path.txt`——照技能说明装完
  依赖一启动就报「仓未装依赖……`npm install`」，再跑一遍 `npm install` 什么也不会变。现在缺什么就点名补它的
  命令：没装依赖报 `npm install`，包在而二进制没下载报 `npx install-electron`，没有构建产物报 `npm run build`。
  用例兼容 Python 3.9（此前在 3.9 下整个用例文件导入失败）。传了非默认 `broker_file` 而端口已被占用时
  （多半是多 agent 共用的 daemon），报错如实说明本客户端按独立的 broker 文件找 daemon、不复用也不拉起，
  独立 data-dir 的 daemon 要先手动带端口启动，并指向文档；拒绝冷启动的端口行为不变。

- **Python 客户端可以不让 daemon 跟踪持有者进程。**`acquire_lease(..., track_holder=False)` 发出的租约请求
  不带 `holder_pid`：daemon 不再在这个进程退出时回收租约，租约回到按 TTL 回收（窗口正显示给人的会话仍有
  `--visible-grace-seconds` 宽限，默认 30 分钟）。给「一条命令一个进程、会话要跨命令存活」的调用方用：它们的
  每条命令都是短命进程，默认的持有者跟踪会在第一条命令退出后几秒内把会话连同窗口收走，下一条命令连租约
  端口都连不上。代价是这类调用方忘了 `release` 时，窗口要等 TTL（默认 5 分钟）或宽限期过去才回收，所以用了
  它的程序必须自己保证收尾时显式关闭会话。默认行为不变：不传 `track_holder` 仍带本进程 PID，`open_session`
  不接这个开关。同一进程对同一个 `agent_id` 重复申请拿到的是同一份租约，跟不跟踪以最后一次申请为准。
  适用场景与代价写进两份 README、`docs/malo-browser.md`「会话跨命令存活」、Python 客户端 README 与技能说明。

- **`wait_for` 的 `timeout_ms` 按清单以 120000 为上界。**服务端此前只校验非负，给 120001 会越过清单声明的
  上界一直等下去；超出即 400。

- **`login`：选择器语法错误回 400，不再被轮询吞成超时。**`username_selector`、`password_selector`、
  `submit_selector`、`success_selector`、`error_selector` 在填凭据之前先做一次语法预检，非法即 400
  `E_BAD_REQUEST` 并点名是哪个字段，页面不被碰、不记 `login.started`。不带凭据时，缺省与 `auto` 模式的报错
  改为说明 `login` 现在只做密码登录、要由人登录请调用 `watch` 工具显示页面；显式 `mode: "password"` 的报错不变。

- **`login` 不再把上一次失败留下的报错当成这一次的结果。**登录失败后在同一个页面用对的凭据重试，此前仍返回
  `ok=false`、`reason=login_error`，而 `final_url` 已经是登录成功页：点提交后、导航提交之前，页面上还留着上一次的
  报错文案，`login` 的第一次采样读到它就立刻判失败，排在 `success_selector` 与 `success_url_contains` 之前（带不带
  它们都一样）。现在点提交之前先读一次页面作基线，只认这次提交之后才出现的报错：出现了基线里没有的报错文案或
  `error_selector` 新命中，或者换了文档之后同一句还在且登录表单也还在，才判 `login_error`；残留的那几句消失
  不算报错变了。登录页与成功页模板里一句命中报错正则的静态文字（如「登录失败？请联系客服」）也不再导致误判，
  即使它与上一次失败留下的报错同页并存。分不清新旧的两种情况如实等满 `timeout_ms` 再回 `login_error`：
  同一个文档里同一句报错原样不动（单页应用重新提交、页面自己不清旧报错——此前是踩着残留文案立刻判失败），
  以及换了文档、报错还在、登录表单没了而成功条件一直没出现。默认的成功启发式认不出「只把表单藏起来、密码框
  还留在 DOM 里」的单页应用，这种页面要给 `success_selector` 或 `success_url_contains`（一直如此）。

- **失败截图不再把请求挂死。**动作在参数校验阶段瞬间失败、页面恰好正在提交导航时（`run_steps` 里点了提交按钮、
  下一步参数不合法必然如此），失败截图的 `Page.captureScreenshot` 永远不返回：这条请求一直占住会话和租约——租约
  每个回收点都被续期、会话不被闲置回收——直到有人关掉会话才回一个 404，调用方既拿不到真正的原因，也拿不到截图。
  现在会话里的截图调用都带 3000 ms 的截止时间（动作、断言、导航失败的证据截图，以及 `observe mode=screenshot`；
  健康截图实测最慢 241 ms）：证据截图拿不到就按没有截图返回，动作带着原错误回来；`observe mode=screenshot` 超时
  返回 504 `E_STEP_TIMEOUT`。被放弃的那条命令不妨碍同一会话之后的截图。

- **`upload_file` 不再对不存在的文件报成功。**此前不校验路径，不存在的文件或目录也返回「uploaded」，页面拿到
  一个 size=0 的空文件。现在路径不存在、不是普通文件或不可读都返回 400 并点名路径与原因，顶层与 iframe
  两条路径共用同一检查。

- **下载落盘保留中文等非 ASCII 文件名。**此前 ASCII 字母数字以外的字符整段折成下划线，「年度报告.pdf」落成
  「<时间戳>-_.pdf」。现在只替换文件系统不允许的字符（斜杠、反斜杠、控制字符，兼顾 Windows 的 `<>:"|?*`），
  时间戳前缀与目录不变。

- **`extract` 的 `html` 与 `attributes` 两个模式不再带出密码框的值。**契约一直写「密码框的值永远读不到」，做到的
  只有 `text` 模式与 `snapshot`：受控组件（React 一类）会把输入写回密码框的 `value` 属性，
  `extract {mode: "html"}`（选密码框本身，或选任何包含它的容器）与 `extract {mode: "attributes"}` 就原样返回——
  `fill` 填进去的、人在 `watch` 窗口里输入的密码都会这样进入读取结果。现在这两个模式里密码框的 `value` 一律是
  `[redacted]`（属性名不区分大小写，iframe 里的密码框同样处理），其他属性与其他输入框不变。`html` 模式改为在一份
  脱离页面的副本上序列化：页面上的真节点不动，也不执行页面里自定义元素的构造函数。只认原生
  `input[type=password]`；页面自己把密码抄到别处（例如切成明文的「显示密码」）不在其列。

- **daemon 启动的两处如实。**broker 文件指向的 pid 还活着而 `/health` 不应答时，提示不再写「结束该进程」——
  这个 pid 多半是被复用的无关进程；改为说明不要结束它，确认端口上没有 daemon 后把 broker 文件改名或删除再启动。
  启动日志的「闲置 profile 的网页缓存 N 个」只算这次真的删掉了缓存的 profile（此前每个闲置 profile 无条件计数）。

- **`package-lock.json` 与 `package.json` 同步。**锁文件根条目缺 `engines.dsh`、`peerDependencies`、
  `peerDependenciesMeta`，全新克隆 `npm install` 之后工作区即变脏、之后的 `git pull` 被拒；补齐这 9 行，
  依赖版本不变。

- **`--mode=record` 对非 fixture 页的失败说明点名原因与出路。**record 跑的是内置 fixture 的固定脚本，对别的
  页面（带不带 `--plain` 都一样）只能等 20 秒后以 `E_SELECTOR_NOT_FOUND` 退出，报错只有「找不到可见元素」。
  现在报错与失败证据的 `error.message` 里说明只认内置 fixture 页（要先 `npm run build` 并起 fixture 静态服务）、
  要录任意页面按 `schemas/scene.schema.json` 写场景再用 `--mode=app --autorun=<scene> --scenes=<dir>`；原始报错
  原样留在前面，退出码、错误码与对内置 fixture 页的录制结果不变。

- **补上三处一直没有单元测试守着的承诺。**密码框不回显、导航闸门（只放行不带凭据的 http/https）、右键菜单的
  「后退 / 前进」没有历史时不可点——此前把这些实现改坏，用例照样全过。现在 `validateUrl`、页面自己发起的导航与
  服务端重定向过闸门、snapshot 与 extract 页面脚本里的密码框脱敏（脚本在用例里真的执行；`html` / `attributes`
  两个模式连同「副本不动真节点」在上面条目里一并补上）、菜单项的 `enabled` 各自有用例。

- **`npm run smoke:malo` 里被上界改坏的断言修好，并多守两个模式。**给 `wait_for.timeout_ms` 加上界时把冒烟脚本里
  一条已有断言改坏了：它用 600000 验证「`human` 条件已删除」，现在先被上界检查拦下、文案对不上，整条冒烟失败。
  该调用去掉 `timeout_ms`。登录页补上受控组件把输入写回 `value` 属性的行为，`extract` 的 `html` 与 `attributes`
  两个模式的脱敏进冒烟（未修复的构建上这条断言失败）。登录一节另起一张服务端判定的登录页（表单 POST，密码不进
  页面脚本）：错误凭据由服务端重新渲染出报错后，同一页面用对的凭据重试必须判成功；`run_steps` 点提交后紧跟一个
  参数不合法的步骤必须在 15 秒内带着真正的原因返回，之后的截图照常。这两条在未修复的构建上分别在「同页重试被判成
  失败」与「整批请求挂住」处失败。

- **仓根新增 `.release-gate.json`。**公开发布闸的 pre-push 钩子会把导航闸门用例里的一条测试数据（把真实主机藏在
  用户信息里的 URL）当成个人邮箱，拦住推送。用例改用保留域名；提交 `1166dd9` 的新增行里还留着原写法，而钩子逐个
  提交扫新增行，所以按闸的约定在仓根记一条带理由的例外，只放行 `email` 规则在该测试文件上的命中。

- **文档与帮助文案更正。**`package.json` 描述与 `docs/malo-browser.md` 的工具数由 26 改回 27，并把
  `package.json`、仓根 `marketplace.json` 与两份 docs 的工具数纳入防漂移用例。`--help` 与技能说明把
  `--mode=stage` 写成「可见」，实际默认窗口模式是 `hidden`，与 README 统一为要看到窗口传 `--window-mode=inactive`。
  README 的控制 API 示例补上 `scene.load`、`recorder.start` / `recorder.stop`（原示例照做是 400
  `E_SCENE_NOT_FOUND`，也不出片）。`docs/malo-tools.md` 的 `drag` 参数名改成清单里的 `from_x` / `from_y` /
  `to_x` / `to_y`；`docs/accounts.md` 写明 `success_selector` 与 `success_url` 都配时两个都要满足；
  `docs/malo-browser.md`「不做」删掉早已完成的改名一条；技能说明的 sanity gate 去掉 `npm test` 已包含的
  `test:client`。独立 data-dir 一节与 Python 客户端 README 写明：daemon 要先手动带端口启动、客户端只按 broker
  文件找，`--mode` / `--data-dir` / `--daemon-port` 由客户端管理、经 `daemon_args` 传入会被拒。安装段补上
  `npm install` 不下载 Electron 二进制（先跑一次 `npx install-electron`，`ELECTRON_MIRROR` 指向镜像），Python 3 的
  用途写全（fixture 静态服务、Python 客户端与它的离线用例）。`docs/malo-tools.md` 的 `extract` 一节与两份 README
  的 0.4.1 说明写明 `html` / `attributes` 两个模式的脱敏。

- **补记 0.4.0。**v0.4.0 的最后一个提交（仓库根目录带市场清单）没有进当时的条目：仓库根目录新增
  `marketplace.json`，本仓库可以直接当 ZCode 插件市场添加（添加插件市场时拖入本仓库目录；命令行先
  `zcode plugins marketplace add Lumos-789/malo-browser`、再 `zcode plugins install malo-browser@malo-browser -s user`），
  ZCode 的安装来源从 `malo-browser@dev-oss-projects` 改为它；DSH 用 Release 附带的预构建安装包 `malo-browser-<版本>-dsh.tgz`。

验证：typecheck、526 条 vitest 用例、29 条 Python 客户端离线用例（Python 3.9 与 3.14 各一遍）、隔离 daemon 的
端到端探针（隐藏会话，覆盖上述每一项；登录段与上传段按 `scripts/malo-smoke.mjs` 复刻）全绿。第二批另有：
record 模式在临时克隆里对非 fixture 页（带与不带 `--plain`）仍以退出码 2 结束、报错与失败证据点名原因与出路，
对内置 fixture 页的录制结果不变；两份 README 的控制 API 代码块原样执行，每条都是 200 且输出目录生成录像与
证据；新增用例在把对应实现逐个改坏时全部变红。返工另有：`extract` 的两个模式在隔离 daemon 加仓内 React 构建的
受控密码页上，修复前读得到明文、修复后读不到；fixture 页与实验页上不含密码框的 html / attributes 读取结果
修复前后逐字节一致；脱敏用例在把实现逐个改坏的十种情形下全部变红；冒烟脚本只把「把窗口显示出来」一步换成
不显示（验证时不许出现可见窗口）后，修复前在 `wait_for` 断言处失败、修复后整条通过；未修改的原脚本之后在复测中
按原名整段跑通（`npm run smoke:malo`，退出码 0，status passed，含把窗口显示出来的 watch 段）；发布闸门的当前
内容扫描与模拟推送扫描均通过。持有者跟踪开关（`track_holder=False`）另有：Python 客户端
离线用例增至 29 条，新增的三条在把实现改回「永远带 PID」与「不跟踪时连 `holder` 也不带」时变红；隔离 daemon
（独立 data-dir 与端口，租期 12 秒、可见宽限 30 秒）上的探针量到：带 `holder_pid` 的租约在持有进程退出 3.9 秒后
以 `holder-exited` 回收；不带时隐藏会话 15.0 秒、可见会话 44.7 秒后以 `expired` 回收；每 5 秒一次工具调用的租约
一直活着，最后一次调用后 15 秒才回收；一条 25 秒的请求跑完时租约仍在；新进程凭存下的租约重挂、关会话、释放，
日志是 `client-release`。默认参数（租期 300 秒、宽限 1800 秒）下另量过：不 close 的可见会话在每个 TTL 边界被
宽限续一期，最后一次活动后 1814 秒以 `expired` 回收，回收后端口归还、页面渲染进程退出；一条只靠每 2 秒一次
工具调用、没有心跳线程的 330 秒命令没有触发回收；不带开关的租约在持有进程退出后数秒内（实测 1 秒）以
`holder-exited` 回收。

复测后的返工（`login` 的报错判定与失败截图的截止时间）另有：登录流程用例由 11 条补到 30 条，截图截止时间 9 条，
vitest 共 526 条；把实现逐个改坏时对应用例变红（登录：整体回退与 4 种局部改坏；截图：3 种）。隔离隐藏 daemon 加
探针站点上，同页重试的三个变体（不带选择器、`success_selector`、`success_url_contains`）修复前 3/3 误判为
`login_error`、修复后两轮 6/6 判成功，错误凭据照旧是 `login_error`；页面模板里一句命中报错正则的静态文案，
修复前登录成功也被判失败、修复后判成功。挂死的请求：`run_steps` 修复前 3/3 挂到客户端 12 秒超时，修复后 6/6
约 3.1 秒带着原错误返回；失败动作的高频循环修复后 60 次与 40 次两轮无一挂住（都是 3.0 秒回 400；复测记录里
修复前分别挂住 58 次与 39 次）；在租期 6 秒、闲置 4 秒的 daemon 上，修复前请求挂满 20 秒、租约每个回收点都被
续期、会话一直在列，修复后请求 3.4 秒返回、会话 7.5 秒被闲置回收、租约 8.0 秒过期，与同刻创建的对照租约一致；
被截止的那次失败之后，同一会话的截图 40 ms 照常返回。冒烟（只把显示窗口那一步换成不显示的副本）在修复后的
构建上三轮通过，两条新断言分别在基线构建与「只修登录」的构建上失败；未修改的原脚本在这次返工后没有再跑
（不许出现可见窗口）。

## 0.4.0

破坏性变更：删除「人在窗口里给智能体发信号」这一套信号能力。把页面显示给人看的能力（`watch`）
保留——有头模式下弹出真实页面窗口，人可以拖动、缩放、看页面；删掉的只是人向 agent 发信号的通道。

删除

- **右键菜单的「完成 / 暂停 / 停止」三项与标题里的「[人机状态]」前缀**：人机信号管线整体删除
  （`human-signals.ts`、全部 `human.*` 事件、会话摘要的 `human` 字段）。`watch` 窗口的右键菜单因此
  只剩后退 / 前进 / 重新加载与系统的剪切 / 复制 / 粘贴 / 全选；标题只显示「页面标题 — 地址」。
  窗口的显示、拖动、缩放、关窗续活不受影响。
- **`wait_for` 的 `human: true` 条件**：不再有可等的信号。`human` 不再是条件，只传 `human` 得到的是
  「缺条件」的 400 `E_UNSUPPORTED`（`wait_for 需要 selector 或 text`），与其他未知参数一致。
  顺带修复：`wait_for` 带 `frame` 此前会被 human 分支里的一条残留校验误拒（报「wait_for human 不接受
  frame 参数」），与文档写明的「支持 frame」相反；该分支删除后恢复为文档行为。
- **409 错误码 `E_PAUSED_BY_HUMAN` / `E_STOPPED_BY_HUMAN`**，以及「暂停 / 停止期间动页面被拦、
  观察类放行」的整套拦截逻辑。
- **`login` 的 watch 模式**（人登录后点完成）：语义依赖已删除的完成信号。`mode: "watch"` 或带
  `focus` / `keep_visible` 返回 400，提示改用 `watch` 显示页面、由人自行登录，登录态落在会话指定的
  profile 里（不再报成「未知模式」这类含糊错误）。password 模式不变。

保留（相对 0.3.1 无变化）

- **`watch` 工具与它的全部行为**：`show` 显示 / 收起、`focus` 与 `--allow-focus` 契约、`width` /
  `height` 调视口、人点红钮后会话换隐藏窗口续活、优先副屏层叠落屏、Dock 图标临时亮出、
  `--visible-grace-seconds` 租约宽限、`watch.shown` / `watch.hidden` / `window.closed` 事件、
  会话摘要 `visible` 字段、「窗口显示给人看的会话不回收」。
- 演示舞台线、Dock 图标、录屏、档案与登录态导入均不变。session 工具数仍为 27；能力清单
  `features` 没有人机信号相关条目，不变。
- `npm run smoke:toolbar` 保留，改为验证标题栏 + 菜单项（导航与编辑，无信号项）+ 关窗续活。

登录墙与人机校验：运行时内不自动处理。要人操作的页面用 `watch` 显示给人自己操作，登录态靠档案
沉淀或从已登录的 Chromium 导入。两份 README、`docs/` 与技能说明已按此口径改写。

验证：typecheck、439 条 vitest 用例、23 条 Python 客户端离线用例、隔离 daemon 真浏览器 smoke 与
工具条 smoke 全绿。

## 0.3.1

- **插件副本里的客户端如实说明自己带不了运行时。**从市场装出来的插件只有技能、文档和客户端，运行时
  （Electron、构建产物）只在源码仓里。此前 daemon 没在运行时，副本里的客户端报「读不到
  `node_modules/electron/path.txt`（electron 包没装好）」，像是依赖装坏了，容易让人在插件目录里
  `npm install`。现在直接说明这里是插件副本、不带运行时，并指向源码仓（按 SKILL.md 的 Install 段 clone 并
  构建后，用源码仓的客户端或 `npm run daemon`）。源码仓里的客户端行为不变，只是未装依赖的提示补上了修复命令。

- **`npm test` 现在同时跑 vitest 和 Python 客户端两套用例**（此前只跑 vitest，客户端用例得单独记着跑）。
  客户端用例的假 daemon 此前写死版本 0.2.0：仓一升版就被客户端判成「daemon 落后、需要重启」，用例进程
  自己被 SIGTERM 掉、整套无声退出——0.3.0 发布时就是这样漏跑的。现在假 daemon 默认与被测仓同版本，用例里
  真发信号一律报错而不是杀进程。

## 0.3.0

内存与僵尸窗口治理，外加人工接管窗口的工具条改造。工具契约（27 个 session 工具、事件名、`wait_for human`、
`login mode=watch`）不变；界面行为有一处变化，见末条。

- **客户端进程一退出，租约连同窗口几秒内回收。**此前客户端崩溃、被杀或忘了 `release` 时，隐藏会话要等
  租约 TTL，正在给人看的窗口还有 30 分钟宽限——实测一个登录失败的孤儿窗口挂满半小时。现在
  `POST /v1/leases` 新增可选的 `holder_pid`（正整数，持有者进程的 PID），daemon 每 5 秒探测一次，进程已退出
  就立刻回收这份租约名下的全部会话与窗口，不等 TTL、也不给可见宽限。Python 客户端自动带本进程 PID。
  daemon 看不到这个 PID（客户端在另一个进程命名空间里）就不跟踪，这份租约退回按 TTL 回收；同一持有者换
  进程接手同一份租约时，跟踪跟着换到新进程。不带 `holder_pid` 的旧客户端与手写 curl 行为不变。能力清单新增
  `lease.holder_exit`。

- **daemon 少一个常驻进程。**Python 客户端此前经 `node_modules/.bin/electron`（一个 node 包装脚本）拉起
  daemon，包装进程作为父进程一直挂着（实测 46 MB）。现在按 electron 包自己的解析方式（`path.txt` +
  `dist/`）直接启动 Electron 可执行文件，并去掉环境里的 `ELECTRON_RUN_AS_NODE`（带着它 Electron 会退化成
  普通 node，起不了 daemon）。手动 `npm run daemon` 的方式不变。

- **人工接管窗口去掉网页工具条：原生标题栏 + 右键菜单。**此前每个可见窗口顶上单独挂一条网页工具条
  （地址栏、翻页按钮、完成 / 暂停 / 停止），各养一个约 80 MB 的渲染进程——实测 4 条工具条就是 4 个进程
  共 331 MB；Electron 里每个 `WebContentsView` 必然独占一个渲染进程（同源、同分区也不共享），省不掉只能拆。
  现在窗口只有原生标题栏，标题实时显示 `[人机状态] 页面标题 — 地址`；在页面上右键弹出菜单：完成 /
  暂停（暂停中显示「继续」）/ 停止在最上面，其后是后退 / 前进 / 重新加载，最后是系统的剪切 / 复制 / 粘贴 /
  全选。停止后三个交接项全部变灰。人机信号语义不变。

  **界面行为变化：没有地址栏了。**人在接管窗口里不能再输网址跳转，导航交给 agent；右键菜单里保留了后退 /
  前进 / 重新加载。agent 应提醒人「在页面上右键，选完成」——skill 文档已写明。

- **并行可见窗口不再完全重叠，且优先落副屏。**此前每个窗口第一次显示都摆到主屏工作区正中，并行几个 agent
  各开一个窗口时完全叠在一起、只看得见最上面那个（2026-11-30 回测实测）。现在第一个窗口仍在正中，之后同时
  显示的窗口沿对角线逐级错开 44px（够露出下面窗口的标题栏），右下放不下再往左上；关掉的窗口腾出的台阶给
  下一个窗口复用；空隙不足时按空隙缩小步长，哪一级都不出工作区（窗口比工作区还高的轴不错开）。有副屏时
  全部落在副屏，只有一块屏才用主屏——主屏可用区放不下的窗口（1440×900 的页面在内置屏上仍比可用区高，
  被系统压矮、页面底部看不见）在副屏上是完整的。位置仍只在第一次显示时定，人拖动过的不被拉回来。层叠按
  daemon 进程各自计数，另一个 data-dir 的 daemon（录屏专用实例）与它同时显示时仍可能重叠。

- **Dock 图标。**macOS 上 Dock 里露出的不再是 Electron 自带图标，换成马喽坐在 CRT 前的像素图标
  （主体取自 `assets/malo-browser/icon.png`，按 macOS 图标网格重排：1024 画布、824 圆角底板，
  `resources/app-icon.png`）。daemon 平时不在 Dock，有可见窗口亮出时带的就是它——从后台态切回 Dock
  那一下系统会把图标重置成 app 自带的，所以每次亮出之后重设。`npm run package` 打出的 .app 用同一张图
  做应用图标。Cmd+Tab 切换器里显示的仍是 Electron 图标：系统给切换器用的应用图标取自 app 包，
  要有自己的 .app 才会换。

## 0.2.0

一次完整 review 后的修复与补齐：运行时的稳定性、边界与 agent 工具层。含三处契约变更，见末尾。

会话生命周期

- **会话关闭时页面真的被销毁。**此前只关窗口，页面视图连同渲染进程一直活到 daemon 退出
  （实测 0 会话时仍挂着 4 个渲染进程约 460MB）。匿名会话的磁盘数据因此也能在关闭时清掉。
- **页面在会话之外被销毁时会话自行收尾。**典型是经 CDP 调试口关掉页面目标：此前关会话的流程
  会在中途抛错、走不到关窗口，窗口成僵尸，daemon 退出时给已死页面换宿主抛未捕获异常（2026-11-26
  日志里的致命错误）。现在记一条 `page.destroyed`、归还名额，之后访问它得到带原因的 404。
- **daemon 不再因为某个会话里的未捕获异常整体退出。**异常连同完整栈记进日志，其余 agent 的会话
  不受影响；录制、跑场景这些一次性进程照旧出错即退出。
- **窗口显示给人的会话所属租约到期宽限。**此前「窗口显示给人看就不回收」只在会话层，租约层
  5 分钟没请求就连同人正在用的窗口一起收走。新增 `--visible-grace-seconds`（默认 1800，0 = 不宽限）。
- Python 客户端默认起后台线程续租（按 TTL 的三分之一），`release()` 时停；心跳失败后的调用带原因
  报「租约已失效」。

边界

- **CDP 调试口。**启动时醒目告警（它没有鉴权：本机任何进程连上都能操作这个 daemon 的全部会话与
  已登录档案），`/health` 暴露 `debug_port`；客户端的 `open_session` 不再默认要求调试口，必须显式传。
  这条通道保持可用但不再是无感默认。
- **登录态导入 `domains` 必填。**不填等于把源浏览器里所有站点的登录态整包搬进来，不再是默认值。
- **`focus: true` 默认拒绝。**daemon 以 `--allow-focus` 启动才接受；窗口默认只以不抢焦点的方式出现。
- **登录态档案。**上限 64 → 256（本机已用 43）；启动时清掉闲置 profile 的网页缓存
  （`--profile-cache-idle-hours`，默认 72；实测数据目录 3.3G 里 95% 是缓存）；可选按天数过期删除
  （`--profile-ttl-days`，默认关）；`profiles` 新增 `prune`（默认只预览，`apply=true` 才删）；
  登记文件损坏时明确报错；profile 的互斥锁与「创建中」登记改为全 daemon 一份，跨租约并发
  清理 / 创建同名档案不再竞态；清理时分区目录删不干净报 `E_PROFILE_CLEAR_FAILED` 且保留登记。
- **会话级权限白名单。**创建会话时给 `permissions` 逐项放开 11 项页面权限（剪贴板、全屏、定位、
  通知、摄像头麦克风等），其余默认拒绝；能打开外部应用、读写文件系统、抓屏、碰硬件的权限不可放开。

Agent 工具

- **iframe 内容可见可操作。**`snapshot.frames` 列出所有看得见的 iframe（带序号与位置）并在层数、
  数量上限内返回嵌套内容——同源、跨域（独立进程）、多层嵌套都读得到。`click` / `fill` / `hover` /
  `select` / `focus` / `scroll` / `scroll_into_view` / `wait_for` / `upload_file` / `extract` / `assert`
  新增 `frame` 与 `frame_url`，在指定 iframe 里操作，坐标自动换算到顶层视口。同源 iframe 里可以
  上传文件，跨域的明确拒绝。
- **人工交接按钮。**watch 窗口的工具条新增「完成 / 暂停 / 停止」：完成由 `wait_for {"human":true}`
  或 watch 模式的 `login` 取走；暂停、停止期间动页面的工具返回 409（`E_PAUSED_BY_HUMAN` /
  `E_STOPPED_BY_HUMAN`），观察类不受影响。会话摘要带 `human` 状态。
- **按键。**命名键（回车、Tab、方向键、F1–F12 等）补齐虚拟键码，只认 keyCode 的页面收得到；
  可打印键带 Shift 语义；修饰键位掩码的含义写进工具说明。新增 `type`：逐字符发按键事件。
- **滚轮。**落点从视口左上角 (10,10) 改为视口中心（后台页面左侧的固定导航栏不再被误滚），可用
  x / y 指定落点；返回前等滚动位置稳定。
- **`snapshot`。**新增 `widgets` 分区（tab、option、menuitem、switch 等靠 role 表达语义的组件）与
  `sections` 参数（只采集点名的分区）；`interactive[].rect` 的 x/y 改为中心点，另给 `left` / `top`。
- **弹窗。**`window.open` 仍不开新窗口，但目标地址记进事件并随触发它的动作结果返回
  （`popup.url` / `popup.adopted`）；创建会话时给 `popup=adopt` 可让弹窗地址在当前页面打开。
- **事件留档。**会话事件同时追加到 `artifacts/events.jsonl`（写满 5 MiB 后只补一条截停标记），
  创建会话的响应带 `events_log`；`events` 分页返回 `next_after` 游标与 `dropped` 断档数。
- `history` 动作改用 `navigationHistory`（原接口已弃用）。

客户端与工程

- Python 客户端：`session.call` 按工具在 daemon 侧的最长等待推算超时（此前固定 120 秒，人机登录
  一定客户端先超时），读超时不再混进「连不上」；日志走 stderr；`daemon_args` / `MALO_DAEMON_ARGS`
  在冷启动时追加 daemon 参数；本仓比运行中的 daemon 新且它没有租约时自动重启让新代码生效。
  新增离线用例 `npm run test:client`。
- `malo-smoke` 默认自起临时数据目录的隔离 daemon，跑完即停；不再碰正式的 `~/.malo-browser`。
  新增实验页与 iframe 页，覆盖上述全部行为。
- 会话核心 `browser-session.ts` 从 1833 行拆到 526 行：导航、观察、快照、提取、断言、登录、动作
  各自成模块。
- daemon 日志的租约行带 agent 名；技能说明与两份插件清单改为 agent 运行时打头；工具参考拆成
  `docs/malo-tools.md`。

契约变更

- `snapshot` 的 `interactive[].rect`：`x` / `y` 由左上角改为元素**中心**（与 `extract mode=rect`
  一致）；左上角改用 `left` / `top`。
- `POST /v1/profiles/:name/import` 的 `domains` 由可选改为必填。
- `watch` / `login` 的 `focus: true` 默认被拒绝（400），需要 daemon 以 `--allow-focus` 启动。

验证：399 单元测试、19 条客户端离线用例、typecheck、隔离 daemon 真浏览器 smoke、工具条 smoke 全绿。

## 0.1.18

- **租约按持有者隔离。**`POST /v1/leases` 新增可选 `holder`（1-128 字符）：带了它的
  请求只和「同 `agent_id` + 同 `holder`」的租约复用。此前同 agent 名的多个进程共用
  一个租约，先跑完的 `release` 会把并行进程的会话一起放掉。Python 客户端
  `acquire_lease` 自动带进程级 holder，并要求 daemon 具备 `lease.holder` 能力
  （`features` 新增该项）；不带 holder 的调用沿用按 agent 名复用，两者互不接管。
- **并发冷启动只拉起一个 daemon。**客户端 `ensure_daemon` 加数据目录级启动锁，
  就绪判据从「端口开着」改为「broker.json 的 token 被运行中的 daemon 认」——端口被
  别的进程占着、文件里是陈旧 token 时明确报错并给出排查命令，不再拉起也不复用。
  daemon 侧加 Electron 单实例锁，多出来的进程在碰任何存储之前退出。此前 N 个进程
  同时冷启动会拉起 N 个 Electron、N-1 个因端口冲突退出。
- **长操作不再被回收腰斩。**租约上还有请求在处理中时到期不回收而是续一期；有操作
  正在进行、或窗口显示给人看的 session 不被空闲回收。关闭 session 时进行中的操作
  立刻以 `E_SESSION_NOT_FOUND` 失败，不挂在已销毁的页面上。此前一条跑得比 TTL 长的
  请求会让连接直接断开、客户端拿不到任何诊断。
- **人关掉窗口不结束会话。**页面视图换一个隐藏窗口接着托管，事件流记一条
  `window.closed`，下次 `watch` 原样弹回。此前窗口销毁后 `watch` 静默无效，还回报
  `window: "shown"`。窗口只在第一次显示时居中，之后位置归人管（拖动过的不被拉回）。
- **工具条按需创建。**agent 驱动的隐藏会话不再预建工具条渲染进程，到第一次给人看
  时才建，页面视口不变。
- **限额与启动清扫。**每 lease 默认 session 数 4→16（`--max-sessions`），新增 daemon
  全局上限 `--max-sessions-total`（默认 64），`GET /v1/state` 带 `session_budget`。
  每次启动清掉上次运行遗留的匿名 partition 与超过 `--artifact-ttl-hours`（默认 168）
  的租约目录：匿名 partition 在会话关闭时仍被 Chromium 握着、进程退出前又写回来，
  此前无界累积。profile 的 partition 永不触碰。
- `GET /v1/sessions` 的会话摘要新增 `visible`（窗口此刻是否显示在屏幕上）。

## 0.1.17

- **`.codex-plugin/plugin.json` 描述对齐 `.zcode-plugin`。**Codex 清单的 description
  停在 agent runtime 加入前的措辞（没提 profile 持久登录态、26 个 session 工具与
  网络抓包），`interface.shortDescription` / `longDescription` 同步补上 daemon 的
  隔离会话与工具数。
- **防漂移测试：**`.codex-plugin` 的 description 必须与 `.zcode-plugin` 逐字相同，
  且其中的 session 工具数 === MALO_TOOLS 长度。运行时无改动。

## 0.1.16

- **extract `max_chars` 上限三处对齐：0-2000000。**0.1.13 回流时 dispatch（tools.ts
  readInteger）与 session 钳制（browser-session）已提到 2M，MALO_TOOLS 清单滞留
  20000——超 20k 的调用在清单层是非法值而实现允许。清单改 2000000 对齐，默认 4000
  不变。
- **两道防漂移测试：**① extract 清单上限 === dispatch 校验上限（上限值原样放行、
  越界 400 报错点名同一上界）；② `.zcode-plugin` 三处 description（英文 /
  i18n.en / i18n.zh-CN）的 session 工具数 === MALO_TOOLS 长度——0.1.14 新增 drag
  后曾漏改 25→26，靠发版前 review 才抓到。
- **publicLease 双份实现合并：**daemon.ts 与 broker-server.ts 的同形函数留
  broker-server 一份导出，daemon 改 import（依赖方向不变，签名收窄为
  version/features/leaseTtlSeconds 结构参数）。

## 0.1.15

- 新图标：1-bit 黑白像素家族视觉——马喽背影坐在 CRT 前看浏览器窗口；六插件共享
  同一像素家族。无代码改动。

## 0.1.14

- **fill 落地链：回执以元素真实值为准，不再报假成功。**判例是 ep014 抖音发布页作品
  标题框——受控组件吞掉合成输入，fill 两次回 `filled 19 chars` 而值从未落地。现在
  正路（click 聚焦 + selectAll/Backspace + CDP insertText）打完先回读元素值：
  没落地换 JS `el.focus()` 重打；再不行用原生 value setter + `input`/`change` 事件
  注入（React/Vue 受控组件的标准通路，绕过输入管线）；三层之后仍不符报
  `E_FILL_NOT_LANDED`（HTTP 400，非敏感字段带期望/实际值证据）。密码框的值比对在
  页面内完成只回 boolean——校验可用且明文永不回传（extract/assert 的脱敏口径不变）。
  `verify:false` 显式关闭校验，留给会改写输入的页面。
- **新增 `drag` action：按下 → 插值移动 → 释放。**滑块/裁切框这类监听 pointer/mouse
  序列的自定义组件靠逐步事件驱动，一步跳到位不触发；`from_x/from_y/to_x/to_y` 四坐标
  + `steps`（1-100，默认 12，步进带间隔），CDP `Input.dispatchMouseEvent` 全程左键。
- **`click` 支持按可见文本定位：`text` + `nth`。**子串匹配、最内层可见元素优先（父容器
  因包含子文本也会命中，点叶子才准）；与 `selector` 同给时 selector 是搜索范围。专治
  无类名无 id 的裸 span（判例：抖音内容管理的「编辑作品」入口）。
- **`extract` 新增 `mode: "rect"`。**返回元素盒子，`x/y` 为中心点可直接喂给
  click/drag；`left/top/width/height` 齐全。此前 rect 只有 snapshot 的 interactive
  才带，非交互元素（裸 span/滑块轨道）取不到坐标。
- **fixture 增「发布实验室」**：覆盖层吞点击的受控输入（fill 兜底链靶场）、pointer
  滑块（drag 靶场）、裸 span 按钮（click text 靶场）；smoke 补五段断言（兜底落地
  19/30 计数、不可填元素 E_FILL_NOT_LANDED 负控、裸 span 点击、rect 提取、拖到 80%
  档）。单测 291 绿（+3：drag CDP 序列、drag/extract rect manifest、text/verify 路由）。

## 0.1.13

- **可见窗口一律带原生标题栏，行为一致。**演示舞台（scene 演示 / phase0 spike）与
  录制窗此前是无边框窗口，与本轮定下的桌面准则冲突——「只要前台就要有框、Dock
  能选到」。现在 `StageWindow` 默认 `frame: true`（显式传 `frame: false` 才无框，
  全仓无人再传），phase0 舞台同样改带框；`watch` / `login` 人工接管窗、Director
  窗原本就有框，不受影响。录制与截图产物只取页面内容，是否有框不影响画面。
  动态 Dock（0.1.9）对演示舞台 `inactive` / `focused` 模式同样生效。
- **回流部署端 0.1.8 的 daemon 改进（tools/common 仓先行两 commit，此前未回流）。**
  - 租约按活动续期：lease 收到任何已鉴权请求即续期，长批任务不会跑到 TTL 被收走
    端口；`--idle-exit-seconds=<n>`（默认 1800，0=不退出）让无租约且无请求的 daemon
    自行退出并清理 broker.json。
  - 版本能力握手：`/health`（broker 与 lease 两级）返回 `version` + `features`
    （由 observe schema 推导），客户端可在启动前判断能力（如
    `observe.screenshot_clip`）。lease `/health` 保持不鉴权且不泄露
    `lease_id` / `agent_id`（沿用 0.1.12 审查定谳的信息最小化口径）。
  - `--proxy-server=<url>`：app ready 前挂 Chromium 浏览器级代理开关，daemon 各
    session / partition 生效。
  - `extract` 的 `max_chars` 上限 20 000 → 2 000 000（部署端并行会话先行改动，
    随本轮回流；`observe` 的 20 000 上限不变）。
  - `observe` 的 `clip_selector`（只截某个元素，0.1.8 前部署端先行功能）回流：
    `observe(mode=screenshot, clip_selector)` 与 `GET /observe?clip_selector=` 均可，
    返回 `screenshot_clip` 实裁矩形；选择器不存在/尺寸 0 → `E_SELECTOR_NOT_FOUND`
    不静默退回整屏。业务侧（yewu-shot）依赖 `/health` 的
    `observe.screenshot_clip` 能力位做启动前校验，此前源码仓缺此功能导致能力位为空。

## 0.1.12

- **登录态导入的坏帧不再能炸掉 daemon。**`POST /v1/profiles/:name/import` 连接源 CDP
  的 WebSocket 后，一条非 JSON 文本帧或二进制帧会在 `onmessage` 里抛 `SyntaxError` 并
  升级为进程级 uncaughtException——daemon 的 fatal 处理走 `app.exit(2)`，整个进程连同
  所有 lease/session 一起下桌。现在坏帧只废掉本次 import：以
  `E_IMPORT_SOURCE_UNREACHABLE`（502）reject 并关闭连接，进程存活。
- **`webSocketDebuggerUrl` 连接前补回环复核。**该地址来自源端点 `/json/version` 响应，
  此前只校验了 HTTP `cdp_url` 的回环边界就直接连 WS，「loopback only」安全边界在 WS
  这一跳有个缺口。现在与 `cdp_url` 同口径复核 hostname，非
  127.0.0.1 / localhost / ::1 直接 400 `E_BAD_REQUEST` 拒绝，且不发起 WS 连接。
- **`clearProfile` 与并发 `create` 同名 profile 的竞态消除。**此前 clearProfile 入口读
  一次 `activeCount` 后，在 clearStorageData / clearCache / 删分区目录 / 删记录的 await
  窗口里穿插同名 create，新 session 会落进正被清空的分区、profiles.json 记录被删、磁盘
  留孤儿分区。现在按 profile 名做进程内互斥：clear 的「占用检查+清理」关键段与 create
  的「登记占用」段共用同一把锁，create 在启动 BrowserSession 之前先登记「即将占用」，
  clear 因此看得见还没 touch 的并发 create（报 `E_PROFILE_LOCKED`），create 失败即撤销
  登记不空拒后续 clear。
- **`extract` 的 `attributes` 逐项校验、fail-loud。**此前非字符串条目被 filter 静默
  丢弃，与同文件 `domains` / `url_prefixes` / `upload_file.files` 的逐项 400 口径不一致；
  现在任一非字符串/空串条目直接 400 `E_BAD_REQUEST` 并点名非法项。

## 0.1.11

- **文档与实现对齐（无行为变化）。**`SKILL.md` 不再把 login 的自动隐藏写到 `watch`
  头上——`watch` 窗口保持可见直到显式再调 `watch`（`show:false`）收起，`login`
  成功才自动隐藏（`keep_visible: true` 例外），与两版 README 一致；`docs/malo-browser.md`
  登录交接规则里的同款失实一并改正，并补上 0.1.8 起存在的
  `POST /v1/profiles/:name/import`（说明 + curl 示例）；`README_CN.md` 补译英文版
  0.1.8 起就有的「Profile 登录态导入」整章（参数、返回字段、错误码、隐私边界）；
  `login-import.ts` 去掉两个无外部消费者的 `export` 修饰符。

## 0.1.10

- **`POST /v1/profiles/:name/import` 的 `domains` 改为逐项校验、fail-loud。**此前
  `[""]` / `[123]` 这类非法条目会被静默过滤成空数组，而空数组在域过滤层等于「匹配
  所有域」——即调用方以为只迁指定域的 cookie，实际全量导入了所有域（隐私边界被击穿）。
  现在任一非法条目直接 400 `E_BAD_REQUEST` 并点名非法项；`domains` 传非数组或空数组
  仍报 400。同时把 `.zcode-plugin` / `.codex-plugin` manifest 与 `package-lock.json`
  根版本从滞留的 0.1.7 同步到当前版本，`SKILL.md` 动作工具枚举补上 0.1.7 新增的
  `upload_file`。

## 0.1.9

- **Human-visible windows now get a Dock icon while they are on screen.** The daemon
  keeps running as an accessory app exactly as before (no Dock icon, no focus stealing,
  no programmatic activation), but the moment a session window is shown for a human
  (`watch` / login handoff) the macOS Dock icon appears, so a window buried behind
  other apps can be raised again by clicking it; the icon disappears once no visible
  window is left. Offscreen and ghost windows never surface an icon and recordings
  stay fully headless. The only focus change is the one the user makes by clicking
  the Dock icon.

## 0.1.8

- **New profile login import: `POST /v1/profiles/:name/import`.** Seeds a persistent
  profile with cookies read live from another Chromium's DevTools endpoint
  (`cdp_url`, loopback `http://` only), so a logged-in daily Chrome hands its login
  state to a malo profile without re-typing credentials. The daemon connects to the
  source browser-level WebSocket, calls `Storage.getCookies`, and writes each cookie
  through the Electron cookie store of the target partition — this crosses the
  Chrome/Electron keychain encryption boundary that makes raw profile-file copies
  unreadable. Optional `domains` allowlist filters which cookies move (equal,
  subdomain, or parent matches); `session_cookie_ttl_days` (default 180) re-stamps
  session cookies as persistent so imported logins survive daemon restarts (`0` keeps
  them session-only). The response reports
  `cookies_total / cookies_matched / cookies_written / cookies_failed` with up to 20
  per-cookie errors (e.g. `__Host-` prefix rejections). Import merges, never clears;
  only cookies move (localStorage / IndexedDB stay in the source). Source unreachable
  → 502 `E_IMPORT_SOURCE_UNREACHABLE`; zero matched cookies → 400 `E_IMPORT_EMPTY`.

## 0.1.7

- **New `upload_file` tool.** Sets files on an `input[type=file]` through CDP
  `DOM.setFileInputFiles`, so the input may stay visually hidden; a site whose upload
  button opens a native picker still needs that button clicked first. `selector` must
  match an input and `files` are absolute paths on the host running the browser. A
  missing selector fails as `E_SELECTOR_NOT_FOUND` (400 on the lease endpoint) like the
  other action tools, and the tool is allowed inside `run_steps`. The manifest now
  declares 25 session tools.

## 0.1.6

Full review pass; every item below was reproduced before fixing.

### Isolation and security

- **Shared-profile sessions no longer cross-wire downloads or network state.** Electron
  keeps one `webRequest` listener and one permission handler per session, and
  `will-download` fires for every webContents in the partition. Two sessions on the same
  `profile` used to fight over `setSavePath` (a download started in A could land in B's
  `downloads/`) and the newer session silently disabled the older one's failure
  tracking. Handlers are now installed once per Electron session and dispatched by
  webContents id (`src/main/malo/partition-hooks.ts`); a download with no owner is
  cancelled.
- **The demo stage now blocks redirects, not just navigations.** Server-side 3xx emits
  `will-redirect`, which was never hooked, so an allowlisted origin could 302 to an
  arbitrary one and the remaining steps ran there. Both events share one gate now.
- **`goto` obeys the scene allowlist.** `webContents.loadURL` does not emit
  `will-navigate`, so tool-initiated navigation was unchecked; the runner now asks the
  host policy first (`assertNavigationAllowed`).
- **`${env:NAME}` is limited to `SCENE_*`.** A third-party scene could interpolate any
  `process.env` value (cloud keys, tokens) into a URL or form field, and the allowlist
  was declared by that same scene. All three interpolation implementations share the
  same rule now (the third one, `interpolateScene`, had no guard at all).
- **`demo://` validates the scene id.** The protocol handler used the URL segment as the
  containment root, so `demo://scene/..%2Fprivate%2Fcredential.json` served files one
  level above the scenes root. It now applies `SCENE_ID_PATTERN`, and a 404 no longer
  echoes the resolved filesystem path to the page.
- **`--data-dir=~/.malo-browser` actually expands `~`** instead of creating a literal `~`
  directory (`--out` and `--scenes` too).
- Data dir and session dirs are created 0700; run reports, failure screenshots and
  encoded takes are 0600 (the legacy evidence writer was 0644).
- `GET /health` on a lease endpoint no longer enumerates `lease_id` / `agent_id`
  without a token.

### Recording and evidence

- **A rejected take no longer claims "no video was written"** while a playable mp4 sits
  on disk: the failed-evidence warning names the file and says it failed self-checks.
- Frame temp dirs (`<take>-frames`, `<take>-seq`) are cleaned even when encoding is
  rejected, so a failed take stops leaving hundreds of JPEGs behind.
- `ffmpeg` / `ffprobe` now run with timeouts (120s metadata probe, 250ms/frame encode,
  20min ceiling) and are killed instead of hanging `stop()` forever. Whole-file decode
  passes (blackdetect, ssim) scale their timeout with the video length, so a long take
  is not failed by a flat cap; a buffer overflow reports itself instead of posing as a
  timeout.
- `capture.timeline_frames` reports the encoder's slot count instead of duplicating
  `video.frames`.
- The `steps_completed` / `steps_within_take` checks only consider steps executed inside
  the take; borrowing the whole scene's step list could pass a take that ran nothing.
- A failed evidence write no longer leaves the recorder stuck in "recording".

### Demo pipeline

- **Director shortcuts can no longer kill the app.** Every shortcut rejection used to
  reach the process-level `unhandledRejection` handler, which calls `app.exit()`; a
  routine "no scene loaded" or "nothing to step back to" ended the session. Shortcuts now
  surface the error in the UI.
- **`goto` / `login` no longer break every later visual step.** Navigation drops the
  injected overlay, and only load/switch re-injected it, so `goto` → `click` failed with
  `TypeError: … reading 'click'`. The overlay is now installed on demand (and re-injected
  after navigation as a best-effort step, so a landing page that redirects again cannot
  fail the take); `reset` / `stop` / `prev` recover too.
- `recorder.start` refuses while a scene is still loading instead of recording a
  half-initialised page.
- `runner.load()` is awaited, removing the load/start race that surfaced as
  "场景尚未就绪" on slow or redirected scenes.
- A failed `scene.load` no longer leaks an untracked `BaseWindow`.
- The documented-but-rejected scene fields now parse: `fill.target_text`,
  `press.modifiers`, and x/y coordinates for `click` / `fill` / `highlight` /
  `spotlight` / `mask` (and `target_text` survives normalization instead of being
  dropped).
- `scroll.behavior: smooth` is implemented; `annotate.position` now places the label
  where it says.
- Director step indexing uses one convention (last executed step), so a paused run no
  longer shows the completed step as both "current" and "next"; `app.error` no longer
  inherits a stale step index and screenshot.
- Blackout state is cleared on scene load and on a same-URL scene switch; leaving
  fullscreen re-applies the active scene's viewport instead of the pre-fullscreen one.

### Tools

- Action errors no longer carry the code twice
  (`E_SELECTOR_NOT_FOUND: E_SELECTOR_NOT_FOUND: …`).
- A selector with invalid syntax is `E_BAD_REQUEST` (400) on every tool instead of a
  misleading `E_STEP_TIMEOUT` (504).
- `extract` with an invalid selector is a 4xx instead of HTTP 200 with `count: 0` and an
  undeclared `error` field.
- `assert value` on a password input is rejected; comparing the redacted literal made
  `value: "[redacted]"` pass regardless of the real value.
- `press` validates the key name instead of reporting success for `Enterr`.
- `run_steps` rejects `login` (it can open a handoff window and type credentials) as the
  docs always claimed, and the docs now also list `close`.
- `network_capture` recovers after a failed `Network.disable` instead of being stuck.
- `ProfileStore` writes recover after one failed write instead of failing forever.

### Docs and packaging

- README/README_CN corrected where they contradicted the code: download policy (the agent
  runtime accepts downloads into the session dir, it does not need a scene policy),
  password redaction (`snapshot` returns `""` + `sensitive`, `[redacted]` is the
  interactive text), failed-step screenshots (only `assert`), `--data-dir=~`, and the
  scene-variable/`SCENE_` rule.
- `docs/malo-browser.md`: mutually exclusive login success heuristic, partition dir
  without the `persist:` prefix, updated `run_steps` blocklist, new permission/mode notes.
- The published field contract `schemas/scene.schema.json` accepts the same step fields
  as the runtime (`target_text`, `modifiers`, coordinate targets), and a unit test now
  fails when the two schemas drift apart — that drift is how the fields became
  documented-but-rejected in the first place.
- `SKILL.md`: `EADDRINUSE` advice distinguishes control / broker / lease, invalid
  selector is `E_BAD_REQUEST`, added `E_NAV_BLOCKED` and the `SCENE_` rule.
- `package.json` `files` now ships `docs/` and `schemas/`, which the bundled skill links
  to (the DSH bundle is still installed from the prebuilt Release tarball because `out/`
  is gitignored); `scripts/pack-dsh-bundle.sh` stages the same two directories.
- `package-lock.json` root version caught up with `package.json`.

Tests: 232 → 254.

## 0.1.5

- `scripts/pack-dsh-bundle.sh` builds and packs the prebuilt DSH bundle attached
  to the GitHub release. The DSH plugin is installed from that asset, because
  `out/` is gitignored and a source install would leave `index.js` pointing at a
  compiled entry that does not exist yet.

- Added the `network_capture` and `responses` session tools: subscribe to URL prefixes,
  navigate/interact, then poll the captured XHR/fetch response bodies. Capture reuses the
  page driver's single CDP attach (no second debugger, no focus change); the Network
  domain is enabled lazily with 64 MiB/8 MiB response buffers and disabled when the
  subscription clears.
- Records keep every response's metadata in one 500-entry window, while bodies are kept
  only for subscribed hits up to 200 records and a 16 MiB budget. Each body is capped at
  1 MiB (`body_truncated`); base64 payloads report `body_error: "binary"` instead of a
  lossy UTF-8 decode, and queued bodies report `"pending"`. Query envelopes use
  `has_more`, not `truncated`, so they cannot be confused with `body_truncated`.
- Capture state is session-private and in memory only: bodies never reach logs, evidence,
  traces or run reports, and `MaloNetworkInfo` is unchanged. A capture subsystem failure
  surfaces as `E_CAPTURE_UNAVAILABLE` (`ok: false`) instead of an empty list.

## 0.1.4

- `--mode=record` now leaves failed evidence for every pre-encode throw, including
  opening the stage. An unreachable page writes `<out>/<label>.evidence.json` with
  `status: "failed"`, `video: null`, the real Chromium code (`ERR_CONNECTION_REFUSED`),
  the failing `error.step`, the steps captured so far and any partial `artifacts`; the
  original error and exit code 2 are unchanged. Covered by
  `tests/unit/phase0-failed-evidence.test.ts`.
- `resolveTool` keeps resolving `ffmpeg`/`ffprobe` from `PATH` first and only then from
  the documented Homebrew/local directories; a real miss now throws a typed
  `DemoError` (`E_FFMPEG_MISSING`, exit 3) and the policy is unit-tested via
  `resolveToolOnPath`.

## 0.1.3

- Removed `docs/phase0-report.md`, `docs/phase1.md`, `docs/phase1b.md`: internal
  engineering reports, never linked from the README, the skill or any test.
- Removed `scripts/baseline_chrome.py`. It rebuilt a Chrome baseline from the
  author's private `~/recorder-pipe` virtualenv, so it could not run on another
  machine; `scripts/compare.cjs` still compares two recordings.

## 0.1.2

- `README.md` is English again and `README_CN.md` is its Chinese translation with
  the same section structure (install / run / scene scripts / recording and
  evidence / control API / troubleshooting / side effects / limitations). Both were
  re-checked against the current code for commands, flags, ports, paths and artifact
  names; the plugin packaging notes moved into the shared structure.
- An `assert` failure now uses the same contract as a failed `run_steps` batch:
  HTTP 200 with `result.ok: false`, per-check `expected`/`actual` on
  `result.checks` and `result.error.details.checks`, and the failure screenshot.
  Invalid arguments stay 4xx and real server failures stay 5xx. Callers that keyed
  on the old HTTP 500 must read `result.ok` instead — a 0.1.x contract change.
- App mode now leaves failed evidence when a take dies before encoding: a zero-frame
  `recordStop` (`E_RECORDER_NO_FRAMES`) and any other recorder stop failure write the
  take's `.evidence.json` with `status: "failed"`, `video: null`, `error.code` and
  `error.message` instead of only logging a line, matching `--mode=record`. Exit
  codes and control-API errors are unchanged.

## 0.1.1

- A failed step keeps one error-code prefix: `E_SELECTOR_NOT_FOUND: 找不到元素
  #m` instead of `E_SELECTOR_NOT_FOUND: E_SELECTOR_NOT_FOUND: ...` in stderr,
  the run snapshot and evidence step details.
- An autorun take that fails on a step now stops the recorder and writes
  failed evidence with the real cause, instead of exiting 2 with no artifact.
- Evidence no longer says `passed` for a run with a failed step: it records
  `status: failed`, the run error and `video.partial`, and `recorder.stop` only
  reports `E_EVIDENCE_MISMATCH` when a recording self-check fails.
- The human-handoff toolbar no longer shrinks the page: session `width`/`height`
  are the page viewport again (a 1280x800 session rendered 1280x756 before), and
  screenshots match the requested size. `npm run smoke:toolbar` checks it.
- An invalid scene lists the actual field errors in the message instead of only
  `N error(s)`.
- A busy broker/lease port points at `--daemon-port` / `--port-min`--`--port-max`
  instead of telling the user to change `--control-port`.
- Documented the handoff toolbar, `run_steps`, the session viewport rule, the
  `overlay-before` frame and the `smoke:toolbar` / `smoke:control` scripts;
  `package.json` now declares the published `files` list.

## 0.1.0

- Scene-driven Electron stage, hidden 1920x1080@30fps recording with evidence
  files, window modes, director console and loopback control API.
- `malo-browser` agent runtime: broker daemon, port leases, isolated sessions,
  page tools, `assert`, `run_steps`, login handoff, persistent profiles.
