# malo 工具参考

agent 通过 lease endpoint 上的工具操作一个 session 的页面。本文是全部 27 个 session 工具的行为与契约；
daemon 的启动、租约、会话与档案见 [malo-browser.md](malo-browser.md)。

## 调用方式

`GET /v1/tools` 返回工具清单，每个工具带 JSON Schema，可直接映射到 function calling / MCP 工具定义。
统一调用入口 `POST /v1/sessions/:id/tools/<tool>`，同时带 lease token 与 session token：

```bash
curl -X POST http://127.0.0.1:7411/v1/sessions/$SESSION_ID/tools/snapshot \
  -H "x-malo-lease-token: $LEASE_TOKEN" \
  -H "x-malo-session-token: $SESSION_TOKEN" \
  -H "content-type: application/json" \
  -d '{"max_chars":8000,"max_items":120}'
```

成功返回 `{ "tool": "...", "result": ... }`。参数错误（包括工具清单未声明的未知字段名）、未知工具、选择器找不到返回 400 与
`{ "ok": false, "error": { "code", "message", "details" } }`，服务内部异常为 5xx。清单里声明为 `integer` / `number` 的参数
只认 JSON 数字：字符串、布尔、`null`、数组一律 400，不做强转（`GET` 路由的查询串除外，入口处显式转成数字）。有一种情况**不是** HTTP 错误：

- 业务判决：`assert` 没通过、`run_steps` 有失败步骤都是 200，判决在 `result.ok`。

其余状态码：session 不存在 → 404；profile 被占用 → 409；session 超上限 → 429；导航失败 → 502
（`details.navigation` 带 `http_status`、`net_error`、`net_error_description`、`settle`）；步骤超时 → 504。

旧版 `x-pagehand-*` token 头仍被接受，新脚本请用 `x-malo-*`。

## 工具清单

| 类别 | 工具 |
|---|---|
| 导航 | `navigate`、`history` |
| 看页面 | `observe`、`snapshot`、`extract` |
| 操作页面 | `click`、`fill`、`type`、`press`、`hover`、`drag`、`select`、`focus`、`scroll`、`scroll_into_view`、`upload_file` |
| 等待与批量 | `wait_for`、`sleep`、`assert`、`run_steps` |
| 显示页面 | `watch` |
| 登录 | `login` |
| 网络与事件 | `network_capture`、`responses`、`events` |
| 会话与档案 | `profiles`、`close` |

## 定位目标：选择器、文本、坐标、iframe

- **CSS 选择器**：`selector`。语法错误是 400 `E_BAD_REQUEST`；没有可见元素匹配是 400 `E_SELECTOR_NOT_FOUND`。
- **可见文本**：`click` 的 `text`（子串匹配，最内层可见元素优先，`nth` 选第几个）。给控件没有可用选择器时用，
  裸 `<span>编辑作品</span>` 也能点。`selector` 与 `text` 同给时，`selector` 是文本的搜索范围。
- **坐标**：`x` / `y`，顶层视口的 CSS 像素。`snapshot` 的 `interactive[].rect` 与 `extract mode=rect` 里
  `x` / `y` 都是元素**中心**，可以直接喂给 `click` / `drag`；`left` / `top` 是左上角。
- **iframe**：`frame` 是 `snapshot.frames` 的下标，在该 iframe 里操作；不给就是顶层页面。可加
  `frame_url`（该 iframe 的 URL 必须包含的片段）做保险：页面变了、序号对不上时直接报错而不是操作错框架。
  支持 `frame` 的工具：`click`、`fill`、`hover`、`select`、`focus`、`scroll`、`scroll_into_view`、
  `wait_for`、`upload_file`、`extract`、`assert`。键盘输入（`press` / `type`）落到当前聚焦的元素上，不需要也不能指定 frame。

## 看页面

`observe` 返回轻量状态（URL、标题、readyState、viewport、DOM 与可交互元素数量、正文摘要、失败请求与
控制台错误），`mode=screenshot` 时附 base64 PNG；`clip_selector` 只截指定元素并返回实际裁剪矩形。
截图调用带 3000 ms 的截止时间：页面正在提交导航时这条 CDP 命令可能一直不返回，超时是 504
`E_STEP_TIMEOUT`，稍后重试即可。

`snapshot` 是 agent 看页面的主工具，返回可见正文、标题、链接、按钮、输入框、下拉框、表单、表格、
landmark、可交互元素（带选择器与矩形）、role 组件、iframe、dialog、alert/live region，以及 `truncated`
标记。它只列**看得见**的元素。

- `sections`：只采集点名的分区，没点名的返回空数组。分区名：`text`、`headings`、`links`、`buttons`、
  `inputs`、`selects`、`forms`、`tables`、`landmarks`、`interactive`、`widgets`、`frames`、`dialogs`、`messages`。
- `max_total_chars`：整份快照（跨所有分区与嵌套 iframe 快照）的序列化总字符预算，默认 `32000`
  （范围 `1000`–`200000`）。触及上限时自动裁剪末尾条目与正文，并标记 `total_truncated: true`（被裁的分区同步置 `truncated.<section> = true` 或 `frames_truncated = true`），防止复杂页面一次性冲爆上下文窗口。
- `widgets`：靠 role 表达语义的自定义组件（tab、option、menuitem、switch、checkbox、radio、link、treeitem、
  combobox、slider、spinbutton），带 `selected` / `checked` / `expanded` / `disabled`。
- `frames`：页面上所有看得见的 iframe（祖先也看得见才算），按文档顺序展平编号。每项带
  `index`、`parent`、`url`、`name` 和该 iframe 在顶层视口里的位置 `rect`；在 `frame_depth`（默认 1，0–3）与
  `max_frames`（默认 4，上限 50）之内，`content` 是这个 iframe 里的嵌套 snapshot。同源、跨域（独立进程）、
  多层嵌套的 iframe 都读得到。嵌套内容里的坐标相对于该 iframe 自己的视口；要顶层坐标用 `extract mode=rect` 加 `frame`。
  有 iframe 因为数量上限没读到时 `frames_truncated: true`；某个 iframe 的内容读不出来只在该项标 `content_error`；
  列表正在变化时 `frames: []` 且 `frames_error` 说明原因。

`extract` 做定向读取：`selector` 加 `mode`（`text` / `html` / `attributes` / `rect`），`all: false` 只取第一个
（默认取前 50 个），`attributes` 指定要读的属性。密码框（原生 `input[type=password]`）的值读不到：`text` 返回
`[redacted]`，`html` 与 `attributes` 里的 `value` 同样换成 `[redacted]`（受控组件会把输入写回 `value` 属性）。

## 验证

`assert` 的条件（`visible` / `hidden` / `text` / `value` / `url` / `count`）按 AND 组合，在 `timeout_ms`
内反复重试。断言没通过是业务判决：HTTP 200，`result.ok` 与 `result.passed` 为 `false`，
`result.checks` 与 `result.error.details.checks` 带每项 expected / actual，`result.screenshot` 指向
session `artifacts/` 下的失败截图（截图超过截止时间没拿到时没有这个字段），`result.error.code` 为 `E_ASSERTION_FAILED`。

`selector` 在 `assert` 里限定 `text` 的查找范围，或作为 `value` / `count` 的目标。对密码框做 `value`
断言直接返回 400（拿脱敏串比较只会假通过），改用 `visible` 或页面上的登录态断言。

`run_steps` 把一串工具调用交给 daemon 顺序执行，默认遇错即停（`stop_on_failure: false` 可继续），把每一步
的结果与错误写进 session `artifacts/` 下的 run report，返回 `{ ok, step_count, failed_step, steps, report_path }`。
传 `observe_steps: false`（默认 `true`）时，中间动作步骤默认跳过动作后轻量观测（`observation: null`），只在最后一步（或显式带 `observe: true` 的步骤）采集观测，大幅降低多步批量的耗时与上下文体积。
`run_steps`、`watch`、`login`、`profiles`、`close`、`network_capture`、`responses` 不能嵌进 `run_steps`
（响应体永远不进 run report）。

## 操作页面

每个动作返回 `{ action, detail, observation, popup? }`：`detail` 是一句话结果，`observation` 默认是动作后的轻量
页面状态（传 `observe: false` 可跳过动作后观测并返回 `observation: null`），`popup` 在这个动作触发了 `window.open` 时出现。动作失败时另在 `artifacts/` 落一张失败截图；截图
同样带 3000 ms 的截止时间，没拿到就不带 `screenshotPath`，动作照常带着原错误返回（导航失败的证据截图同理）。

- `click`：按选择器、可见文本或坐标点击；`button`（左 / 中 / 右）、`click_count`（1–3）。
- `fill`：替换输入框内容并**回读校验**。页面吞掉合成输入时（受控组件常见）依次退到 JS 聚焦重打、原生
  setter 加 input / change 事件；三层之后值仍不符报 `E_FILL_NOT_LANDED` 并带实际值，绝不报假成功。
  `verify: false` 只用于页面会改写输入的情况。
- `type`：逐字符发按键事件（换行发回车），用于联想框、富文本这类监听 keydown 的组件；`fill` 是整段替换。
  `text` 最长 5000 字符，`delay_ms` 0–1000；逐字等待的总时长（字符数 × `delay_ms`）最多 120000 毫秒，超出即 400
  `E_UNSUPPORTED`——一次 `type` 不能无上限占住会话与租约。
- `press`：单个字符，或 Enter、Tab、Escape、Backspace、Delete、Insert、Home、End、PageUp、PageDown、Space、
  方向键、F1–F12。`modifiers` 是位掩码：Alt=1、Ctrl=2、Meta/Cmd=4、Shift=8。Cmd+A/C/V/X/Z 映射到编辑命令，
  其他 Meta 组合返回 `E_UNSUPPORTED`（避免合成系统级按键）。Shift 只转换字母的大小写，数字与标点原样输入
  （上档符号取决于键盘布局）；emoji 这类 BMP 之外的字符同样按一个字符输入。
- `hover`、`focus`、`select`（按 `value` 或 `label`）、`scroll_into_view`。
- `drag`：在 `from_x` / `from_y` 按下、插值移动、在 `to_x` / `to_y` 释放，`steps` 控制步数；坐标是顶层坐标，iframe 里的元素先用 `extract mode=rect` 取中心点。
- `scroll`：鼠标滚轮。落点默认是视口中心（打在角落会滚到固定侧栏上），可用 `x` / `y` 指定；给了 `frame` 就落在该 iframe 的中心。
  返回时滚动位置已稳定，紧接着读到的就是滚完的位置。
- `upload_file`：把本机文件放到 `input[type=file]` 上（输入框可以不可见，页面需要时先点上传按钮）。
  同源 iframe 里可以传，跨域 iframe 明确拒绝（主页面碰不到它的文档）。`files` 的每个路径都必须是主机上
  可读的普通文件：不存在、是目录或不可读时返回 400 `E_BAD_REQUEST` 并点名路径与原因，不会放一个空文件上去。
- `history`：`back` / `forward` / `reload`。
- `wait_for`：等 `selector`（`state` 为 attached / visible / hidden；`hidden` 下元素不存在即成立，与 `assert` 一致）或 `text`；`timeout_ms` 为 0–120000 毫秒
  （默认 10000，0 表示即时检查一次），超出即 400。
- `sleep`：固定等待，0–120 秒。

### 弹窗

一个 session 只有一个页面，`window.open` 不开新窗口。默认拦下：事件里记
`navigation.popup_blocked`，触发它的动作结果带 `popup: { url, adopted: false }`，agent 拿到目标地址后自己决定
怎么走。创建 session 时给 `"popup": "adopt"`，弹窗地址直接在当前页面打开（`adopted: true`），等价于「点开了
新窗口的链接」。

弹窗的目标地址先过导航闸门：不是不带 credentials 的 http(s) 地址（含 `about:blank#blocked` 这类没有地址的弹窗）
就不 adopt，`navigation.popup_blocked` 带上 `reason`。回报给 agent 的地址（事件与 `result.popup.url`）不携带
URL 内嵌的 credentials，用户名与口令换成 `%5Bredacted%5D`（即 `[redacted]`）。`login` 期间另由密码守卫审查：表单以
`target=_blank` 提交时弹窗地址会带着刚输入的密码，这种弹窗不开，只回报脱敏后的地址，`login` 回 `unsafe_get_form`。

## 显示页面

`watch` 把会话的真实页面显示给人：默认以 `showInactive` 出现（不抢键盘焦点、不切 Space），
窗口可拖动、可缩放，带原生标题栏。它只负责显示与收起，不承载任何「人给 agent 发信号」的机制——
右键菜单里只有后退 / 前进 / 重新加载与系统的剪切 / 复制 / 粘贴 / 全选；没有地址栏，导航交给
agent 的 `navigate`，也没有「完成 / 暂停 / 停止」这类信号项。

```bash
curl -X POST http://127.0.0.1:7411/v1/sessions/$SESSION_ID/tools/watch \
  -H "x-malo-lease-token: $LEASE_TOKEN" -H "x-malo-session-token: $SESSION_TOKEN" \
  -H "content-type: application/json" -d '{"show":true}'
```

- `show: false` 收起；`width` / `height` 调整视口。返回 `{ visible, focused, url, title, window }`。
- `focus: true` 被拒绝（400），除非 daemon 以 `--allow-focus` 启动——想看前台时人自己点窗口或 Dock 图标。
- 标题栏实时显示「页面标题 — 地址」。
- 人点红色关闭钮不结束会话：同一个页面视图换一个隐藏窗口接着托管，事件里记一条 `window.closed`，
  下次 `watch` 原样弹回。窗口只在第一次显示时按「优先副屏、层叠错开」的规则落屏，之后位置归人管。
- 会话摘要带 `visible`（窗口此刻是否显示在屏幕上）；事件流有 `watch.shown` / `watch.hidden`。
  窗口正显示的会话不会被空闲回收，其租约另有 `--visible-grace-seconds` 宽限（见 malo-browser.md）。
- 登录墙、扫码这类要人操作的页面：用 `watch` 显示出来让人自己操作，登录态落在会话指定的 `profile` 里。

## 登录

运行时内不处理登录墙与人机校验：登录态通过档案与登录态导入 provision 拿到（见
[malo-browser.md](malo-browser.md)）。`login` 只负责一种情况——agent 手里有一次性凭据，由它自动填。
已删除的 watch 模式：`mode: "watch"` 或 `focus` / `keep_visible` 返回 400，提示改用 `watch` 显示页面、
由人自行登录。

```bash
curl -X POST http://127.0.0.1:7411/v1/sessions/$SESSION_ID/tools/login \
  -H "x-malo-lease-token: $LEASE_TOKEN" -H "x-malo-session-token: $SESSION_TOKEN" \
  -H "content-type: application/json" -d '{"mode":"password","username":"demo","password":"secret"}'
```

- 只有密码模式：`mode` 省略、`auto` 与 `password` 同义。必须同时给 `username` 和 `password`，否则 400；
  缺省与 `auto` 的报错同时说明要由人登录请调用 `watch` 工具显示页面。
- 自动识别用户名、密码和提交按钮，可用 `username_selector`、`password_selector`、`submit_selector` 覆盖
  （显式给的选择器在全页范围内找）。自动识别只在密码框所在的 `<form>` 里找用户名输入框与提交按钮：先认提交控件
  （`input[type=submit]`、未写 `type` 或 `type=submit` 的 `<button>`），再认带「登录 / 登入 / sign in / log in / submit」
  文案的元素，所以页头的搜索框、Cookie 横幅的按钮、「登录 / 注册」导航链接和排在提交按钮前面的社交登录按钮都不会被
  当成登录控件；密码框不在任何表单里时才看全页。表单里找不到用户名输入框或提交按钮就如实回 `login_fields_not_found` /
  `submit_button_not_found`，不去页面别处猜，这时请给对应的选择器。
- 五个 `*_selector`（上述三个加 `success_selector`、`error_selector`）在填凭据之前先做一次语法预检：
  任何一个非法即 400 `E_BAD_REQUEST` 并点名是哪个字段，页面不被碰、不记 `login.started`。
- **GET 表单防泄露**：密码框带 `name` 且所在 `<form>`（或提交按钮 `formmethod`）显式走 `GET` 时，提交前直接拒绝
  （`ok: false, reason: "unsafe_get_form", credentials_used: false`）；对未写 `method`（HTML 默认 GET）且页面脚本未
  `preventDefault()` 的原生 GET 提交或重定向，在导航提交前拦截并回 `reason: "unsafe_get_form"`，密码绝不进入地址栏、
  `final_url`、`events.jsonl`、会话摘要或浏览器历史。拦截覆盖四条路：主框架导航、服务端重定向、子框架导航（表单
  `target` 指向 iframe 的提交）、`window.open`（表单 `target=_blank` 的提交，见上面「弹窗」）；被拦下的地址在事件与
  结果里一律是脱敏后的样子。`credentials_used` 如实反映本次调用是否真的向页面输入了凭据
  （找不到登录框或提交前被拒时为 `false`）。
- 页面自己判定成功时 `reason=success`：给了 `success_selector` 就只看它（匹配元素须可见），给了 `success_url_contains`
  就只看 URL，两者都没给才退回启发式——密码框消失，且 URL 变了或页面出现退出登录等文本（密码框还在、
  只改了地址不算成功）。只把表单藏起来、密码框还留在 DOM 里的单页应用，启发式认不出，这种页面请给
  `success_selector` 或 `success_url_contains`。
- 失败判定看 `error_selector` 或页面上的常见错误文案，返回 `reason=login_error` 而不是空转重试。
  只认这次提交之后才出现的报错：点提交之前先读一次页面作基线，提交前就在页面上的 `error_selector`
  命中或报错文案（上一次失败留下的、模板里的静态文字）不算数；只有出现了基线里没有的报错文案或
  `error_selector` 新命中，或者换了文档之后同一句还在且登录表单也还在，才判 `login_error`——残留的那几句
  消失、只剩模板静态文字，不算报错变了。所以登录失败后在同一个页面用对的凭据重试能判成功。
- 分不清新旧的情况等满 `timeout_ms` 再按页面上的报错回 `login_error`：同一个文档里同一句报错原样不动
  （单页应用重新提交、页面自己不清旧报错），以及换了文档、报错还在、登录表单没了而成功条件一直没出现。
- 报错判定排在成功条件之前：这次提交之后才新出现、命中报错正则的文案，即使页面已经到了成功页、
  `success_selector` 已命中，也回 `login_error`（方向是安全的假失败；文案词表固定，没有参数能关掉它）。
  `success_selector` / `success_url_contains` 规避的是另一种假失败——启发式认不出「只把表单藏起来」的
  单页应用；`error_selector` 则要指向真正的错误提示，太宽（成功页也有的元素）同样会因新命中而误判。
- 凭据只存在于本次调用内存：不落盘、不进事件、不回显；密码框在快照里 `value` 为空串并标记 `sensitive: true`。
- 登录态只有指定 `profile` 时才保留。

## 网络响应捕获（XHR / fetch）

`network_capture` 声明关心的 URL 前缀，`responses` 取回命中的响应体。时序是先订阅、再导航、再触发交互，
最后按 `seq` 轮询：

```bash
BASE=http://127.0.0.1:7411
SESSION=/v1/sessions/$SESSION_ID/tools
AUTH=(-H "x-malo-lease-token: $LEASE_TOKEN" -H "x-malo-session-token: $SESSION_TOKEN" -H "content-type: application/json")

curl -X POST "$BASE$SESSION/network_capture" "${AUTH[@]}" \
  -d '{"url_prefixes":["https://web-api.example.com/api/v1/action/"]}'
curl -X POST "$BASE$SESSION/navigate" "${AUTH[@]}" -d '{"url":"https://example.com/action/2026-11-05"}'
curl -X POST "$BASE$SESSION/click" "${AUTH[@]}" -d '{"selector":"#tab-theme"}'
curl -X POST "$BASE$SESSION/responses" "${AUTH[@]}" \
  -d '{"url_prefix":"https://web-api.example.com/api/v1/action/","after":0,"limit":50}'
```

- `network_capture` 省略 `url_prefixes` 只返回当前订阅和已保留 body 的条数；`[]` 清空订阅并关闭 CDP 网络域。
- 首次设置非空前缀时才发 `Network.enable`，并带 `maxTotalBufferSize=64 MiB`、`maxResourceBufferSize=8 MiB`
  ——不带这两个值，大响应体会取不到。清空订阅时丢弃已缓存 body，元数据保留。
- 订阅是 session 私有的，关闭 session 即失效，不写 profile，不影响其他 session。
- `responses` 入参 `url_prefix`（结果过滤）、`after`（取 `seq` 大于它的记录）、`limit`（1–200，默认 50），
  返回 `{"responses":[record],"has_more":bool}`。`has_more` 表示还有未返回的匹配记录。

record 形态：

```json
{
  "seq": 12,
  "url": "https://web-api.example.com/api/v1/action/field?x=1",
  "status": 200,
  "mime_type": "application/json",
  "resource_type": "XHR",
  "body": "{\"errCode\":\"0\"}",
  "body_truncated": false,
  "body_error": null
}
```

`body` 是原始文本；`body_truncated=true` 表示超过单条 **1 MiB** 上限、只保留前 1 MiB。`body_error` 只在
`body=null` 时出现，如实标注原因：

| 值 | 含义 |
|---|---|
| `not_subscribed` | 未命中订阅，只记元数据 |
| `no_body` | 204/304 或空响应体 |
| `evicted` | 被 200 条 captured 上限或 16 MiB 字节预算挤出 |
| `pending` | body 仍在串行队列里，稍后重试 |
| `binary` | 响应体是二进制（base64），不按 UTF-8 解码 |
| `getResponseBody_failed: <原因>` | CDP 取 body 失败（如导航离开后缓冲已清），不重试 |
| `too_large` | 契约保留值；当前实现对超限 body 截断，不会返回此值 |

内存模型：所有 resource type 都记元数据（最多 **500 条**）；body 只为订阅命中的响应保留，最多 **200 条**、
总字节预算 **16 MiB**。body 只存在于 daemon 内存与 `responses` 的返回值中，不写日志、事件、run report。

捕获子系统自身故障（`Network.enable` / `Network.disable` 被拒等）返回显式的 `E_CAPTURE_UNAVAILABLE`
（5xx），不会伪装成空列表。

限制：CDP session 附着在页面 target 上，跨进程 iframe（OOPIF）或 service worker 发出的请求抓不到。

## 事件

`GET /v1/sessions/:id/events?after=<seq>`（或工具 `events`）按序号读 session 事件，返回
`{ events, next_after, dropped }`：下一页用 `after=next_after`；`dropped` 是游标之后、被环形缓冲
（200 条）覆盖掉的事件数，不为 0 说明读慢了、有事件没拿到。

事件同时追加到 session 的 `artifacts/events.jsonl`（0600，创建 session 的响应里给出路径 `events_log`），
session 关闭后仍在，供事后审计；写满 5 MiB 后只补一条 `event_log.truncated`。事件里不含凭据。

常见事件：`session.created` / `session.closed` / `page.destroyed`（页面在会话之外被关掉）、
`window.closed`、`navigation.*`（含 `popup_blocked` / `popup_adopted`，被拒的弹窗带 `reason`；登录期间被密码守卫拦下的
主框架或子框架导航记 `navigation.blocked` / `redirect_blocked`，地址一律脱敏）、`page.loading` / `page.loaded`、
`console.error`、`renderer.gone`、`permission.granted` / `permission.denied`、`download.started` / `download.finished`、
`observe.snapshot` / `observe.extract` / `observe.screenshot`、`action.started` / `action.completed` / `action.failed`、
`assert.passed` / `assert.failed`、`run.finished`、`login.*`、`watch.shown` / `watch.hidden`。
