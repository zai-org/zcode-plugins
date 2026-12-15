<p align="center"><img src="assets/malo-browser/icon.png" width="88" height="88" alt="Malo Browser 图标"></p>

<h1 align="center">Malo Browser</h1>

基于 Electron + Chromium 的 agent 浏览器运行时：常驻 daemon 分发端口租约，多个 agent
可以并行驱动相互隔离的浏览 session——结构化快照（含 iframe）、物理输入、可复用的登录态、
可在不抢焦点前提下显示给人的会话窗口（watch），每一步都有明确的成败结论。同一个仓库也承载
它脱胎而来的脚本化网页演示工具：
把网页演示拆成 Stage（给观众看）和 Recorder（固定规格录制），不 fork 浏览器内核，
演示流程用场景脚本编排，配 Director 控制台与本地控制 API。

当前版本 0.5.1：无头录制、CDP 物理交互、覆盖层、1080p30 出片、
证据文件、最小 `.app`，以及[agent 运行时](#malo-browseragent-运行时)。

## 安装

### 快速开始（在你的 Agent 宿主里装插件）

安装插件后，你的 Agent 就会获得 `malo-browser` 技能、协议文档和 Python 客户端。
Electron 浏览器运行时本身在本地源码仓里构建（见下方[准备本地运行时](#准备本地运行时)；
装好插件后，也可以直接让 Agent 按技能指引帮你把运行时装好）。

#### Codex（CLI 与桌面 App）

```bash
codex plugin marketplace add Lumos-789/malo-browser
codex plugin add malo-browser@malo-browser
```

- 推荐直接填 GitHub 仓库 `Lumos-789/malo-browser`（如果本地已装过 `node_modules/`，不要把
  已构建的本地目录直接添加为市场，否则目录型市场会把 `node_modules/` 一并拷进插件缓存；
  干净未装依赖的本地克隆目录则可用 `codex plugin marketplace add /path/to/malo-browser`）。
- Codex 桌面端操作路径：**插件 → 添加市场（Add marketplace）** → 填入
  `Lumos-789/malo-browser`（或选本地目录）→ 安装 **Malo Browser**。
- 升级 / 卸载：GitHub 市场运行
  `codex plugin marketplace upgrade malo-browser && codex plugin add malo-browser@malo-browser`
  （本地目录市场先 `git pull`，再重跑 `codex plugin add malo-browser@malo-browser`）；
  卸载用 `codex plugin remove malo-browser@malo-browser`。

#### ZCode

```bash
zcode plugins marketplace add Lumos-789/malo-browser
zcode plugins install malo-browser@malo-browser -s user
```

- ZCode 桌面端操作路径：**插件市场 → 添加插件市场** → 填入 `Lumos-789/malo-browser`
  （或拖入未装 `node_modules/` 的干净本地克隆目录）→ 安装 `malo-browser`。
- 升级 / 卸载：
  `zcode plugins marketplace update malo-browser && zcode plugins update malo-browser@malo-browser`
  / `zcode plugins uninstall malo-browser@malo-browser`。

#### DSH（DeepSeek Harness）

DSH 需要**预构建**安装包（直接从 Git 仓库装会缺编译产物 `out/`），每个 GitHub Release
都附带 `malo-browser-<版本>-dsh.tgz`：

```bash
dsh plugin --profile web add https://github.com/Lumos-789/malo-browser/releases/download/v0.5.1/malo-browser-0.5.1-dsh.tgz
```

### 环境要求

- Node 22 行的 22.12 及以上、24.x，或 26 及以上（`engines` 为
  `^22.12.0 || ^24.0.0 || >=26.0.0`，不含 23 与 25 行）。该范围已写进
  `package.json`，版本不满足时包管理器在安装阶段就给出明确提示（yarn 直接失败；
  npm / pnpm 默认打印 EBADENGINE 警告、`engine-strict` 下失败），不会拖到
  vite / vitest 深处才炸出难懂的错误。
- `PATH` 上有 ffmpeg 与 ffprobe——仅演示录制模式需要，纯用 agent 浏览器运行时不依赖
  （先查 `PATH`，再回退到 Homebrew / 本地安装目录；录制模式缺失时以退出码 3 结束）。
- macOS 是已验证路径：窗口模式与录制在 macOS 上实测，隐藏模式使用 accessory 激活策略。
- Python 3 用于起内置 fixture 静态服务（`python3 -m http.server`）、Python 客户端及其离线用例
  （`npm test` 会跑）。
- git。

### 准备本地运行时

```bash
git clone https://github.com/Lumos-789/malo-browser.git
cd malo-browser
npm install
npm run setup
```

`npm run setup` 会先下载 Electron 二进制（`npx install-electron`），再执行 `npm run build`
（用 tsc 编译主进程、用 vite 打包 fixture 与 director 控制台；只跑 daemon 时也可用
`npm run build:daemon` 只编主进程）。`npm run typecheck` 只做类型检查、不产物；
`npm test` 跑 vitest 单元测试和 Python 客户端的离线用例；`npm run test:client` 只跑客户端这一套。

单独跑 `npm install` 不会下载 Electron 二进制（本仓锁定的 `electron` 包没有安装脚本；
`ELECTRON_MIRROR` 可以把下载指向镜像）。从插件副本（Codex / ZCode / DSH 缓存）导入
`clients/python/malo_client.py` 时，设置环境变量 `MALO_REPO=<源码仓路径>` 即可让它自动
从本地源码仓拉起 daemon——不要在插件缓存目录里跑 `npm install`。

### 插件形态与目录结构

仓库既是应用也是插件载体，不复制第二份源码。

- Codex：`.codex-plugin/plugin.json`（清单、图标与默认提示语）+ 仓根
  `.agents/plugins/marketplace.json`（Codex 市场清单）。
- ZCode：`.zcode-plugin/plugin.json` + 仓根 `marketplace.json` +
  `assets/malo-browser/icon.png`（512×512）。
- DSH：`package.json`（声明 `dsh.bundle`、`engines.dsh` 与 optional 的
  `@deepseek-ai/*` peerDependencies）、`cordis.patch.yml`、`index.js`
  （`bundledSkillDir` 挂载 `skills/`），由 `scripts/pack-dsh-bundle.sh` 打成 Release
  预构建 tarball。
- 三端共享：`skills/malo-browser/SKILL.md`、`clients/python/malo_client.py`、
  `docs/malo-browser.md`、`docs/malo-tools.md`。

## 运行

先另开一个终端起 fixture 页面（默认演示目标）：

```bash
python3 -m http.server 4788 --bind 127.0.0.1 --directory out/fixture
```

默认：无头后台录制，10 秒。

```bash
npx electron . --mode=record --seconds=10 --out=evidence --label=hidden
```

默认录制不显示窗口、不抢焦点、不占 Dock（macOS 下 `setActivationPolicy('accessory')`），
可以一边录一边继续用电脑。

| 命令 | 作用 |
|---|---|
| `npm run setup` | 下载 Electron 二进制并执行 `npm run build` |
| `npm run build` | 编译主进程（tsc），打包 fixture 与 director（vite） |
| `npm run build:daemon` | 只编译主进程（供 daemon 使用） |
| `npm run typecheck` | 主进程 + renderer 类型检查，不产物 |
| `npm test` | vitest 单元测试 + Python 客户端的离线用例 |
| `npm start` | Director 控制台 + Stage；Stage 以 `inactive` 显示，不抢焦点 |
| `npm run start:control` | 同上，并启动本地控制 API（`http://127.0.0.1:7317`） |
| `npx electron . --mode=record --seconds=10` | 无头录制（默认） |
| `npx electron . --mode=record --window-mode=inactive --seconds=10` | 可见但不抢焦点录制 |
| `npx electron . --mode=record --plain --seconds=10` | 不做交互，只录静态页（对照用） |
| `npx electron . --mode=app --autorun=report-review --scenes=fixtures/scenes` | 无头跑完整场景并出片 |
| `npx electron . --mode=app --director-check` | 隐形校验 Director 与 preload 桥接 |
| `npx electron . --mode=app --headless=true --control-api=true` | 全无窗口后台实例，只留控制 API 与录制 |
| `npx electron . --mode=stage --window-mode=inactive` | 可见 Stage，手动体验页面 |
| `npm run daemon` | malo-browser 后台 broker，向多个 agent 分发隔离 session |
| `npm run smoke:malo -- <broker.json> <fixture-url>` | 跑 malo-browser 多 agent / 多 session 真实链路 |
| `npm run smoke:toolbar` | 无头校验会话窗口的原生标题栏（标题同步、右键菜单的导航与编辑项、后退/前进/刷新、零额外渲染进程） |
| `npm run smoke:control -- report-review` | 对已启动的控制 API 跑一遍加载场景 → 录制 → 校验 evidence |
| `npm run package` | 打一个 `.app`（`dir` 目标，不生成安装包）到 `dist/`（Apple Silicon 为 `dist/mac-arm64/Malo Browser.app`） |
| `./scripts/run-phase0.sh` | 跑 Phase 0 主证据（hidden + inactive） |

`--mode=stage` 跟随 `--window-mode`，而它的默认值是 `hidden`；要真正看到 Stage，
请显式传 `--window-mode=inactive`（或 `focused`）。

常用参数：`--url`、`--width`、`--height`、`--out`、`--label`、`--keep-frames`、
`--window-mode=hidden|inactive|offscreen|ghost|focused`、`--focus-emulation=false`、
`--control-api=true`、`--control-port`、`--headless=true`、`--scenes`、`--autorun`、
`--plain`。参数拼错会直接报错退出；`--help` 打印完整说明，`--version` 打印版本号。

本地控制 API 只绑回环地址，启动时生成随机 token 并写到 `<out>/control.json`（0600）。
路由与 curl 示例见下文「应用控制 API」一节。

### 窗口与焦点模式

Phase 0 实测：

| 模式 | 行为 | 可录制 | 可交互 |
|---|---|---|---|
| `hidden`（默认） | 不显示窗口 | 是 | 是（带焦点仿真） |
| `hidden` + `--focus-emulation=false` | 不显示窗口 | 是 | 否，点击会被丢弃 |
| `inactive` | 显示窗口但不抢焦点 | 是 | 是 |
| `offscreen` | 显示到屏幕外 (-12000, -12000) | 是 | 是 |
| `ghost` | 显示但透明度 0 | 是 | 是 |
| `focused` | 显示窗口并抢焦点 | 是 | 是 |

无头模式必须配合 `Emulation.setFocusEmulationEnabled`（默认开启），否则 CDP 物理点击
不会生效。

### malo-browser（agent 运行时）

`malo-browser` 是给 agent 用的后台 Web 执行层：一个常驻 daemon 管理端口租约，每个
agent 拿一个稳定端口，同一端口下可以开多个相互隔离的 session。默认没有可见窗口，
不抢焦点、不抢屏、不切 Space；截图只在显式请求或动作失败取证时生成。

```bash
npm run daemon            # 或者由 clients/python/malo_client.py 按需拉起
curl -s http://127.0.0.1:7410/health
cat ~/.malo-browser/broker.json
```

默认：broker `127.0.0.1:7410`，lease 端口池 `7411-7499`，数据目录 `~/.malo-browser`。
启动成功会打印一行 JSON，并写入 `~/.malo-browser/broker.json`（0600），内容为
`{endpoint, token, pid, version, features}`。同一个数据目录只允许一个 daemon；连续 30 分钟
没有租约也没有请求时它会自己退出。每次启动先清掉上次运行的遗留：匿名分区、最新文件已超过
`--artifact-ttl-hours` 的租约目录，以及闲置超过 `--profile-cache-idle-hours` 的 profile 的
网页缓存。参数、租约、会话与档案见 [docs/malo-browser.md](docs/malo-browser.md)，
27 个 session 工具见 [docs/malo-tools.md](docs/malo-tools.md)。

并行是常态。租约归一个客户端进程所有：Python 客户端自动带进程级 `holder`，并在后台线程里
续租，所以共用同一个 `agent_id` 的多个进程不会互相放掉对方的会话。客户端还会带上自己的进程号
`holder_pid`：这个进程一退出（崩溃、被杀、忘了 `release`），daemon 几秒内就连同窗口一起回收
租约，不再等租约 TTL，也不再等可见窗口的 30 分钟宽限。daemon 看不见的进程号（客户端在另一个
进程命名空间里）不跟踪，那份租约退回按 TTL 回收。还有请求在处理中的租约不会到期；有操作
正在进行、或窗口正显示给人看的 session 不会被空闲回收。会话关闭时页面随之销毁；某个会话里的
异常不会让整个 daemon 退出。

会话要跨命令存活的调用方（例如一条命令一个进程的驱动器）不能让 daemon 跟踪持有者进程：第一条
命令一退出，会话就会被当成没人接管收走。这类调用方用 `acquire_lease(..., track_holder=False)`，
请求里不带 `holder_pid`，租约回到按 TTL 回收（窗口正显示给人的会话仍有 30 分钟宽限）；代价是
忘了 `release` 的窗口要等 TTL 或宽限期过去才回收。默认行为不变，其余调用方照旧被跟踪。

新 session 需要同时带 lease token 和自己的 session token；拿 session A 的 token 访问
session B 会返回 401。`width` / `height` 是页面视口尺寸。不带 `profile` 的 session 是匿名的，
关闭即清空；创建时带 `{"profile":"work"}` 的 session 共享该 profile 的 cookies 与 storage，
跨 session、跨 daemon 重启保留。创建时另有两个可选项：`popup`（默认 `deny`，拦下
`window.open` 并把目标地址回报给 agent；`adopt` 在当前页面打开）与 `permissions`
（放开哪些页面权限；没点名的保持拒绝）。

`delivery-video` 只是视觉输出适配器，不决定 malo-browser 的内核边界。

### 验证脚本

- `npm test` 跑 vitest 单元测试和 Python 客户端的离线用例；`npm run test:client` 只跑客户端这一套。
- `npm run smoke:malo` 在临时数据目录里起一个用完即弃的 daemon，对着它跑真实链路后停掉
  （需要先起 fixture 静态服务：`python3 -m http.server 4788 --bind 127.0.0.1 --directory out/fixture`）。
  第一个参数给 broker.json 路径时改为连已经在跑的 daemon。
- `npm run smoke:toolbar` 先 build，再在隐藏窗口里驱动会话窗口的原生标题栏（标题同步、右键菜单的
  导航与编辑项——没有信号项）；输出里会写明右键这一项走的是真实输入还是退回了派发事件（屏幕锁定时会退回）。
- `npm run smoke:control -- report-review` 连已经在跑的控制 API；需要设
  `DEMO_CONTROL_URL`（默认 `http://127.0.0.1:7317`）与 `DEMO_CONTROL_TOKEN`
  （从 `<out>/control.json` 读）。

## 场景脚本

场景是 `fixtures/scenes/<id>/scene.yaml` 下的 YAML，通过 `demo://scene/<id>/...`
协议加载，只允许读写场景目录内的文件。字段契约见
[schemas/scene.schema.json](schemas/scene.schema.json)。

### 内置场景

- `report-review`：当前可用场景，7 步
  `wait_for -> highlight -> click -> fill -> assert -> spotlight -> annotate`；
  页面以 `demo://scene/report-review/index.html` 加载。
- `multi-a -> multi-b`：验证多场景切换：1280x720 切到 1600x900，同一路 screencast
  不断流，evidence 里记 `run.scene_ids`。
- `login-demo`：完整账号登录链路（见下）。

场景动作：`goto`、`login`、`wait`、`wait_for`、`wait_for_presenter`、`click`、
`fill`、`press`、`scroll`、`highlight`、`spotlight`、`annotate`、`mask`、`blackout`、
`assert`、`scene`、`set`、`note`、`screenshot`（共 19 个）。

### 目标解析

带目标的动作按固定顺序解析，先命中先用：

| 优先级 | 写法 | 解析为 |
|---|---|---|
| 1 | `data_demo_id: increment` | `[data-demo-id="increment"]` |
| 2 | `selector: ".btn-primary"` | 原样 CSS 选择器 |
| 3 | `text: 金额异常` | 文本匹配（规则见下） |
| 4 | `x: 640` + `y: 360` | 视口坐标点（无选择器，兜底用） |

文本匹配在页面内找**可见**（非隐藏且有尺寸）且文本**包含**目标串的最小元素，命中后
打上运行期属性供该步后续命令复用。找不到匹配、或四层目标都没写，都报
`E_SELECTOR_NOT_FOUND`（报错文案会区分「没有元素包含这段文本」与「步骤没有可解析的
点击或视觉目标」）。

三个特例里 `text` 不当目标用：

- `fill`：`text` 是要输入的内容；目标另写 `selector` / `data_demo_id` / 坐标，
  或用 `target_text` 指定要点的元素文本；
- `annotate`：`text` 是标注文案；目标必须是 `selector` / `data_demo_id` / 坐标；
- `wait_for`：`text` 是等待条件（等文本出现），不是点击目标。

### 账号登录

`login` 动作使用仓库外的 `0600` 账户文件：场景只写 `account_id`，密码在运行时从
`password_env` 读取，动作负责打开登录页、填写、提交并等待成功条件。
`fixtures/scenes/login-demo` 可验证完整链路。默认账户文件为
`~/.config/malo-browser/accounts.json`，可用 `MALO_BROWSER_ACCOUNTS` 覆盖。文件必须
位于 git worktree 之外、是普通 `0600` 文件、`origin` 与 `login_url` 同源，并至少配置
`success_selector` 或 `success_url`；带明文 `password` 字段会被拒绝。配置格式、安全
边界、运行示例和失败排查见 [docs/accounts.md](docs/accounts.md)。

### 场景变量

`vars` 存放场景内字符串，`${name}` 在动作字段里插值；`${env:SCENE_NAME}` 只读取
`SCENE_` 前缀的环境变量，其他名字一律拒绝——第三方提供的场景因此无法把云密钥或 token
拼进 URL 或表单。

### 校验

Scene 层校验一次报全所有错误；未知字段、越界时间、缺目标都会在加载前失败。

## 录制与证据

### 产物文件

一次 `--mode=record` 录制按 label 落：

```text
evidence/
  hidden.mp4
  hidden.evidence.json      # 版本、视口、DPR、帧数、时长、SHA256、步骤、自检结果
  hidden.overlay-frame.png  # 覆盖层校验帧（--plain 时不生成）
  hidden.overlay-before.png # 覆盖层出现前的对照帧（--plain 时不生成）
```

app 模式的 take（autorun 或控制 API）落在
`<out>/recordings/<timestamp>_<scene>/take-01.mp4` 与同名 `take-01.evidence.json`；
`assert` 失败会额外落一张 `<out>/errors/<scene>/step-<index>.png`（其他动作失败只带错误，
不截图）。

app 模式 evidence 与成片都以 0600 权限写入。文档记录 `status`、`app`、`scene`、`run`（多场景
take 含 `run.scene_ids`）、`capture`、`video`、`steps`、`checks`、`warnings`，失败时
还有 `error`。

### 自检

`--mode=record` 的 take 只有全部自检通过才返回 0：窗口无 Node、帧到达、时长误差
≤0.5s、30fps、1920x1080、黑帧占比 <50%、覆盖层真的进了视频（`--plain` 跳过）。

app 模式的 take 检查 `frames_arrived`、`steps_completed`、`steps_within_take`；步骤
失败或自检失败都会把 evidence 标成 `failed`，take 带 `video.partial`。自检失败抛
`E_EVIDENCE_MISMATCH`，并带上失败项 id。autorun 路径里步骤失败也会先停录制器，所以
take 仍保留视频与失败 evidence。

### 失败的 take

「失败也有证据」对所有入口成立：

- `--mode=record` 在视频编码之前抛错时，写 `<out>/<label>.evidence.json`，含
  `status: "failed"`、`video: null`、`error.code`、`error.message` 与失败步骤
  `error.step`；覆盖打开舞台（例如页面不可达，记为 `ERR_CONNECTION_REFUSED`）、采帧、
  步骤与编码失败。失败前已写出的部分产物列在 `artifacts` 里。
- app 模式（`--autorun`、控制 API、IPC）在录制器编码之前失败时，写该 take 的
  `take-01.evidence.json`，含 `status: "failed"`、`video: null`、`error.code` 与
  `error.message`——包括 0 帧的 `E_RECORDER_NO_FRAMES`——随后继续抛原始错误，所以退出码
  / 控制 API 错误行为不变。
- 录制器成功、但 run 里有失败步骤的 take 保留视频（`video.partial: true`），并记录
  步骤错误。
- `--keep-frames` 额外保留失败 take 的原始帧。

### 退出码

| 退出码 | 含义 |
|---|---|
| 0 | 成功：自检全过（`--mode=app --autorun` 成功时 stdout 另输出一行 JSON） |
| 2 | 参数错误或通用失败（页面加载失败、`E_SELECTOR_NOT_FOUND`、断言失败、CDP 附加失败、场景校验失败、端口被占用、evidence 自检失败） |
| 3 | ffmpeg/ffprobe 缺失或执行失败（`E_FFMPEG_MISSING` / `E_FFMPEG_FAILED`，先安装 ffmpeg） |
| 4 | 录制器失败（`E_RECORDER_NO_FRAMES` 等采帧/时间轴错误） |

## 控制 API

### 应用控制 API

用 `--control-api=true`（或 `npm run start:control`）启动，默认绑 `127.0.0.1:7317`，
命令走与 Director 相同的 `dispatchCommand` 通道：

```bash
# $PORT 是控制 API 端口（默认 7317）；$TOKEN 是 <out>/control.json 里的 token
curl http://127.0.0.1:$PORT/health
curl -H "Authorization: Bearer $TOKEN" http://127.0.0.1:$PORT/state
curl -H "Authorization: Bearer $TOKEN" http://127.0.0.1:$PORT/scenes
# 一个 take 按这个顺序：加载场景、开录制、跑场景、停录制
curl -X POST -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"cmd":"scene.load","args":{"sceneId":"report-review"}}' http://127.0.0.1:$PORT/command
curl -X POST -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"cmd":"recorder.start","args":{}}' http://127.0.0.1:$PORT/command
curl -X POST -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"cmd":"run.start","args":{"mode":"record"}}' http://127.0.0.1:$PORT/command
curl -X POST -H "Authorization: Bearer $TOKEN" -H "content-type: application/json" \
  -d '{"cmd":"recorder.stop","args":{}}' http://127.0.0.1:$PORT/command
curl -N -H "Authorization: Bearer $TOKEN" http://127.0.0.1:$PORT/events
```

take 必须按这个顺序来：没加载场景就 `run.start` 是 400 `E_SCENE_NOT_FOUND`，不先
`recorder.start` 的运行不出片。`scripts/control-smoke.mjs` 发的就是这四条命令。

`x-demo-token: $TOKEN` 与 bearer 头等价。`POST /command` 成功返回 200 与
`{"ok":true,"result":...}`；`DemoError` 映射为 400，`E_PROFILE_LOCKED` /
`E_STEP_TIMEOUT` / `E_RECORDER_NO_FRAMES` 为 409，其余为 500。`/events` 是 SSE：先回
`: connected` 注释行，此后每 15 秒一行 `: ping`，`data:` 行是 `AppEvent` JSON。token
在 `<out>/control.json`（0600）里，内容为 `{url, token, pid}`，服务端用
`crypto.timingSafeEqual` 比较。接口不返回 CORS 头，跨源浏览器脚本无法直接调用，
只面向本机脚本。

### Agent 工具 API

lease endpoint 暴露 agent 工具。`GET /v1/tools` 返回带 JSON Schema 的工具清单，调用入口是
`POST /v1/sessions/:id/tools/<tool>`，需要同时带 lease token 与 session token：

```bash
curl -X POST http://127.0.0.1:7411/v1/sessions/$SESSION_ID/tools/snapshot \
  -H "x-malo-lease-token: $LEASE_TOKEN" \
  -H "x-malo-session-token: $SESSION_TOKEN" \
  -H "content-type: application/json" \
  -d '{"max_chars":8000,"max_items":120}'
```

工具：`navigate`、`history`、`events`、`observe`、`snapshot`、`extract`、`click`、`fill`、
`type`、`press`、`hover`、`drag`、`select`、`focus`、`scroll`、`scroll_into_view`、
`upload_file`、`wait_for`、`sleep`、`assert`、`run_steps`、`network_capture`、`responses`、
`watch`、`login`、`profiles`、`close`。`snapshot` 返回正文、标题、链接、按钮、输入框、表单、
表格、landmark、role 组件、dialog，以及带选择器和中心坐标的可交互元素；`sections` 可以只要
点名的分区。`frames` 列出所有看得见的 iframe（带序号和位置），并在 `frame_depth` /
`max_frames` 之内把每个 iframe 的内容作为嵌套 snapshot 返回——同源、跨域、多层嵌套都一样。
`click`、`fill`、`extract`、`assert` 等页面工具用 `frame: <序号>` 在指定 iframe 里操作。
`type` 逐个按键事件输入文本，给编辑器、联想框用；`fill` 整段替换并回读校验。`run_steps`
顺序执行一串工具，把 run report 写进 session 的 `artifacts/`，返回
`{ ok, step_count, failed_step, steps, report_path }`。`network_capture` 与 `responses`
读取 XHR/fetch 响应体，只留在 daemon 内存。

lease endpoint 状态码：参数错误、未知工具、选择器找不到、导航策略拒绝 → 400；session
不存在 → 404；profile 被占用 → 409；session 超上限 → 429；导航失败 → 502；步骤超时 →
504；服务内部异常 → 500。判决不是 HTTP 错误：`assert` 没通过、`run_steps` 有失败步骤都是
200 加 `result.ok: false`。完整契约见
[docs/malo-tools.md](docs/malo-tools.md)。

安全边界：只监听回环地址；`Host` 只接受 `127.0.0.1:<port>` 与 `localhost:<port>`（防
DNS rebinding）；只接受 JSON、请求体上限 1MB；broker / lease / session token 三层分离；
只允许 `http:` / `https:` 导航，拒绝 URL 内嵌 credentials（弹窗在 adopt 前过同一道闸门；
`login` 输入凭据期间，同一套守卫也拦下指向 iframe 与 `target=_blank` 的提交）。`window.open`
不开新窗口：拦下并把目标地址回报给 agent（内嵌 credentials 已脱敏），或对以
`popup: "adopt"` 创建的 session 在当前页面打开。
页面权限默认拒绝，session 用 `permissions` 点名的才放开。旧版 `x-pagehand-*` token 头
仍被接受，新脚本请用 `x-malo-*`。

### Profile 登录态导入

`POST /v1/profiles/:name/import` 从另一个 Chromium 的 DevTools 端点实时读取 cookie
并写进持久 profile：已登录的日常 Chrome 无需重新输入密码，就能把登录态交给一个 malo
profile：

```bash
curl -X POST http://127.0.0.1:7411/v1/profiles/work/import \
  -H "x-malo-lease-token: $LEASE_TOKEN" \
  -H "content-type: application/json" \
  -d '{"cdp_url":"http://127.0.0.1:9223","domains":["example.com"]}'
```

请求体：`cdp_url`（必填，只允许回环 `http://`）、`domains`（**必填**的域白名单，如
`["example.com","example.org"]`——cookie 的域与条目相等、是其子域或父域即算匹配；不限定范围
就等于把源浏览器里所有站点的登录态整包搬进来，所以它不是可省略的默认值）、
`session_cookie_ttl_days`（默认 180；session cookie 会被改写成持久 cookie，让导入的
登录态活过 daemon 重启；`0` 表示保持 session-only）。daemon 连上源浏览器的
browser-level WebSocket 调 `Storage.getCookies`，把每条 cookie 经目标 profile 分区的
Electron cookie store 写入，返回
`{ profile, created, source, cookies_total, cookies_matched, cookies_written, cookies_failed, failed }`
（`failed` 最多列 20 条逐 cookie 写入错误，例如过不了 Chromium 前缀规则的 `__Host-`
cookie；`cookies_failed` 统计的是封顶后的列表，不是全部失败数）。导入只合并不清空
profile 已有状态；服务端已过期的登录仍然需要真实重新登录。源浏览器连不上 → 502
`E_IMPORT_SOURCE_UNREACHABLE`；域过滤后 0 条 → 400 `E_IMPORT_EMPTY`。只迁移 cookie，
localStorage、IndexedDB 与 HTTP cache 都留在源浏览器。

### assert 与 run_steps 判决

断言没通过是业务判决，不是服务坏了。`assert` 返回 **HTTP 200**，判决在 result 上：

```json
{
  "tool": "assert",
  "result": {
    "ok": false,
    "passed": false,
    "checks": [{ "kind": "visible", "expected": true, "actual": false, "ok": false }],
    "url": "https://example.com/done",
    "waited_ms": 5001,
    "screenshot": "<artifacts>/failure-<ms>.png",
    "error": {
      "code": "E_ASSERTION_FAILED",
      "message": "E_ASSERTION_FAILED: 断言失败：visible expected true, got false",
      "details": {
        "checks": [{ "kind": "visible", "expected": true, "actual": false, "ok": false }],
        "waited_ms": 5001,
        "screenshotPath": "<artifacts>/failure-<ms>.png"
      }
    }
  }
}
```

通过时 `result.ok` 与 `result.passed` 为 `true`，`result.checks` 带全部检查项。所以
`assert` 与 `run_steps` 都统一读 `result.ok` 拿判决：`run_steps` 在批次跑完时同样是
200，`result.ok: false` 配 `failed_step` 与 `steps[].error`。非法参数仍是 4xx，真正的
服务内部异常仍是 5xx。自 0.1.2 起 `assert` 失败就是这个 200 判决，不再是 HTTP 500。

### 把页面显示给人

`watch {"show": true}` 把会话的真实页面显示在一个可拖动、可缩放的窗口里，带原生标题栏
（页面标题与地址）。默认不抢键盘焦点；想看前台的人自己点窗口或 Dock 图标，或 daemon 以
`--allow-focus` 启动时由 agent 传 `focus: true`。右键菜单只有后退 / 前进 / 重新加载与系统的
剪切 / 复制 / 粘贴 / 全选——没有地址栏，也没有人机信号项。人手动关掉窗口不结束会话：页面换一个
隐藏窗口接着托管，下次 `watch` 原样弹回。

登录、扫码这类必须人自己操作的环节用它把页面交给人，agent 在旁边等；登录态落在会话指定的
`profile` 里。`login` 只负责自动填一次性凭据，凭据只存在于本次调用内存，不落盘、不进事件、
不回显；已删除的 watch 模式返回 400 并指向 `watch`。登录态只有指定 `profile` 时才保留，
`POST /v1/profiles/:name/import` 还能从已登录的 Chromium 直接导入。

## 项目结构

```text
src/main/
  index.ts            # 启动、退出码、全局失败兜底
  cli.ts              # 参数
  app.ts              # app 模式装配：Scene 服务、Director、autorun、IPC
  app-controller.ts   # 状态快照、场景加载、运行、录制、evidence
  ipc.ts              # Director 通道与控制命令
  control-dispatch.ts # Director IPC 与本地 API 共用的命令分发
  control/            # 本地 HTTP 控制 API（回环 + token + SSE）
  stage-layout.ts     # 场景尺寸/安全策略/访问顺序的纯计算
  demo-protocol.ts    # demo:// 场景协议（按 session 注册）
  electron-page-driver.ts  # PageDriver 的 Electron 实现（CDP 物理事件）
  electron-overlay.ts      # OverlayPort：光标/高亮/聚光/标注/遮罩/黑屏
  malo/               # malo-browser daemon：租约、session、工具、iframe、HTTP
  scenes/             # Zod 校验、Scene 加载、变量插值、脚本 hash
  runner/             # 状态机、19 个动作、目标解析
  capture/            # screencast 抓帧、30fps 时间轴、ffmpeg、evidence
  security/           # 白名单、路径安全、权限与下载策略
  windows/            # Stage（BaseWindow+WebContentsView）、Director
  phase0.ts           # Phase 0 冒烟 / --mode=record 路径
src/renderer/director # 讲解人控制台（React + lucide）
src/preload/          # Director 桥接（沙箱可用）
src/fixture/          # React fixture：计数按钮、搜索、风险行、动画
fixtures/scenes/      # 可直接加载的场景（report-review、login-demo、multi-a、multi-b）
scripts/
  run-phase0.sh      # 主证据复现
  malo-smoke.mjs     # 多 agent / 多 session daemon 冒烟
  control-smoke.mjs  # 控制 API：加载 → 录制 → evidence
  toolbar-smoke.mjs  # 会话窗口的原生标题栏：标题同步、右键菜单（无信号项）
  malo-web-probe.mjs # 站点兼容性探针（抓帧 + 截图）
  compare.cjs        # 两段视频的 SSIM 对比
tests/unit/           # vitest：daemon、租约、session、工具、窗口与工具条
tests/python/         # Python 客户端的离线用例
```

## 排障

- `EBADENGINE` 警告/失败 → Node 行不对；用 `engines` 允许的范围（22 行 ≥22.12、24.x，
  或 ≥26；不含 23/25）。
- 退出码 0、没有 stdout、`<out>` 里也没有文件 → 该 shell 里设了
  `ELECTRON_RUN_AS_NODE`（用 `echo $ELECTRON_RUN_AS_NODE` 确认），Electron 当普通 Node
  跑、应用根本没启动；改用 `env -u ELECTRON_RUN_AS_NODE npx electron ...`。
- 退出码 3 `E_FFMPEG_MISSING` → 安装 ffmpeg（例如 `brew install ffmpeg`）后重试。
- 退出码 4 / 录制失败 → 打开该 take 的 `.evidence.json`：即使没出视频它也存在
  （`video: null`、`error.code`）。`E_RECORDER_NO_FRAMES` 表示 screencast 没有送达任何
  帧；确认页面真的渲染了，以及窗口没有在录制中途被销毁。
- `EADDRINUSE` → 报错会指出该改哪个参数：控制 API 用 `--control-port`，broker 用
  `--daemon-port`，lease 端口池用 `--port-min`/`--port-max`。
- 控制 API 401 → 从 `<out>/control.json` 读 token，用 `Authorization: Bearer <token>`
  或 `x-demo-token: <token>` 发送。
- Director 显示 MOCK → preload 桥接缺失；用 `npm start` / `npm run start:control`
  启动，不要直接打开 HTML。
- `E_SELECTOR_NOT_FOUND` → 没有可见元素匹配；检查目标写法。`fill` 的 `text` 是输入
  内容，目标要写 `selector` / `data_demo_id` / 坐标（或用 `target_text`）；`annotate`
  的 `text` 是标注文案。
- `E_ACCOUNT_NOT_FOUND` → 账户文件或 `account_id` 缺失；检查 `MALO_BROWSER_ACCOUNTS`
  以及报错里列出的可用 id。
- `E_ACCOUNT_INVALID` 带 `0600` 或 `outside a git worktree` → 把账户文件移出仓库并
  `chmod 600 <accounts.json>`。
- `E_ACCOUNT_INVALID` 带 `environment variable` → 在启动 Electron 的那个 shell 里
  export 该 profile 的 `password_env`；永远不要把密码写进场景 YAML。
- 录制时窗口抢焦点 → 传了会抢焦点的 `--window-mode`；默认的 `hidden`/`inactive`
  都不会抢焦点。
- `assert` 返回 HTTP 200 且 `result.ok: false` → 这是判决而不是服务坏了；读
  `result.error.details.checks` 和失败截图。
- malo session 401 → 必须同时带 lease token 与 session token；用别的 session 的 token
  会被拒绝。长时间空闲后 404 → session 已被回收；经调试口关掉页面后立刻 404 → session 随
  页面结束了。两种情况都新建一个。
- daemon 起不来 → 另一个 daemon 占着这个数据目录；停掉它，或换 `--data-dir`。若报错说 broker 文件
  指向的 pid 还在运行、`/health` 却无响应，这个 pid 多半是被复用的无关进程，不要结束它：确认端口上
  确实没有 malo daemon，把数据目录里的 `broker.json` 改名或删除后再启动。
- `watch` 返回 400 并提到 `--allow-focus` → `focus: true` 需要 daemon 带这个参数启动；否则窗口只以
  不抢焦点的方式出现。`login` 直接拒绝 `focus` / `keep_visible`（watch 模式已在 0.4.0 删除）。
- 客户端提示运行中的 daemon 比本仓旧、且还有别的 agent 占着租约，拒绝重启 → 等它们结束，或自己停掉
  daemon；报错里列了占用的 agent 与 pid。
- Python 客户端报「Electron 二进制还没下载」→ `electron` 包要到第一次运行才下载二进制，`npm install`
  不下载它，而客户端直接读这个文件；在仓里跑一次 `npx install-electron`。

## 副作用

- 在 `--out`（默认 `./evidence`）下写 evidence 与录制产物：mp4、evidence JSON、覆盖层
  校验帧、app 模式的 take（`recordings/`）、失败步骤截图（`errors/<scene>/`），开控制
  API 时还有 `control.json`（0600）。
- 编码与自检时启动 ffmpeg/ffprobe 子进程；录制期间采帧本身也占 CPU。
- 只绑回环端口：控制 API `7317`、broker `7410`、lease 端口池 `7411-7499`（都可改）。
  不在外部网卡上监听——唯一例外是 daemon 带 `--remote-debugging-port` 启动时的 CDP 调试口，
  它没有鉴权。
- 按模式决定是否开窗：record / autorun / headless 默认不开；`npm start` 开一个可见但
  不抢焦点的 Stage；`watch` 开会话窗口。macOS 非交互模式切到 accessory
  激活策略并隐藏 Dock 图标；有人眼可见窗口期间 Dock 会亮出图标（被挡住的窗口点 Dock
  即可调回最前），窗口全部收起后图标自动消失。
- malo daemon 一直运行到被停止或空闲 30 分钟，写 `~/.malo-browser`（broker.json 0600、
  Chromium profile 数据、每 session 的 downloads/artifacts，以及 `events.jsonl` 事件留档），
  启动时清掉匿名 session 的 partition 与闲置 profile 的网页缓存。
- 登录态只在指定 `profile` 的 session 上保留，直到 `DELETE /v1/profiles/:name`。
- 页面权限与 `window.open` 默认拒绝，session 通过 `permissions` 与 `popup` 点名才放开。
  下载允许，但只能落进当前 session 自己的 `downloads/` 目录（加时间戳前缀，页面给出的文件名原样保留，
  中文等非 ASCII 字符不折成下划线，只替换文件系统不允许的字符）；演示端（Stage）另按场景策略决定
  是否放行下载。

## 限制

- 只在 macOS 上验证过；其他平台未测。
- 录制上限 1920x1080、30fps 时间轴，evidence 自检按这个规格校验。
- 不是通用浏览器：一个 session 一个页面，没有标签页、书签或多标签 UI；会话窗口没有地址栏，
  也没有人机信号菜单。
- 只做回环：不支持远程访问、多用户服务化，也没有审批流或远程部署。档案按名字在整机所有
  agent 之间共享。
- CDP 调试口开启时没有鉴权：本机任何进程都能操作该 daemon 的全部会话与档案。
- 隐藏模式依赖焦点仿真；`--focus-emulation=false` 时物理点击会被丢弃。隐藏页面不做后台
  节流（无头录制依赖它），所以隐藏会话的开销和前台会话差不多。
- agent 运行时一个数据目录只跑一个 daemon，每 lease 默认 16 个 session、整个 daemon 默认
  64 个，空闲 300 秒回收；不做连续视频推流。
- `network_capture` 只覆盖页面 target：跨进程 iframe 与 Service Worker 发出的请求抓不到。
  跨域 iframe 里不能上传文件。
- 登录处理是自动识别加 selector 覆盖，不是按站点配置的适配层；登录墙与人机校验不在运行时内
  处理（登录态来自档案与导入）。站点可能在网络层 / 人机校验层
  拦自动化浏览器，见 [docs/malo-web-compat.md](docs/malo-web-compat.md)。
- 0.1.x 契约变更：`assert` 失败是 HTTP 200 加 `result.ok: false`，不再是 HTTP 500。
  0.2.0 契约变更：`snapshot` 的 `interactive[].rect` 的 x/y 改为元素中心（原先是左上角），
  登录态导入必须给 `domains`，`focus: true` 需要 `--allow-focus`。
  0.3.0：`POST /v1/leases` 新增可选的 `holder_pid`，该进程退出后 daemon 数秒内回收这份租约
  （能力 `lease.holder_exit`）；人工接管窗口不再有地址栏，完成 / 暂停 / 停止在右键菜单里。
  0.4.0 契约变更：人机信号层删除——右键菜单的完成 / 暂停 / 停止、标题里的人机状态前缀、
  `wait_for {"human":true}`、`login mode=watch` 与 409 错误码
  `E_PAUSED_BY_HUMAN` / `E_STOPPED_BY_HUMAN`。`watch` 本身保留为纯显示工具：显示 / 收起、
  `focus` + `--allow-focus`、人关窗后的换窗续活、`--visible-grace-seconds` 租约宽限均不变。
  0.4.1 收紧四处：`login` 对语法非法的选择器直接 400（不碰页面），不带凭据时报错指向 `watch`；
  `upload_file` 对不存在、是目录或不可读的路径返回 400，不再报假成功；`wait_for.timeout_ms`
  按清单以 120000 为上界；`extract` 的 `html` 与 `attributes` 两个模式对密码框的 `value` 返回
  `[redacted]`，与 `text` 一致（受控输入框会把输入写回该属性，此前原样带出）。
  0.4.1 另修两处早已存在的缺陷：`login` 不再把上一次失败留在页面上的报错当成本次的结果
  （同一页面用对的凭据重试现在能判成功）；页面正在提交导航时失败截图卡住，不再把请求连同
  会话、租约一起挂住（3 秒截止，`observe mode=screenshot` 超时回 504）。

## 许可

MIT（见 [LICENSE](LICENSE)）。
