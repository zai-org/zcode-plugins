# Z DevTools：规格

日期：2026-11-24。上位规格是 z-code 的 `docs/specs/rust-cli/extensions.md`（§16 记了这个插件的决定与要改协议的项）。

## 0. 用户的决定（2026-11-24）

| 问题                                | 决定                                                                                     |
| ----------------------------------- | ---------------------------------------------------------------------------------------- |
| 放哪里                              | 市场仓库 `zcode-plugins`                                                                 |
| 名字                                | Z DevTools（中英文一样）                                                                 |
| App 现有的「开发者工具」标签页      | 先留着                                                                                   |
| 示例插件 context-inspector          | 留着做最小的示例，这个插件是完整版                                                       |
| 范围                                | 第一期只用场景扩展 API 2.0 现有的读权限，不改协议（下面 §2 的 1–10 项）                  |
| 要改协议的项（§5 的 P-a 到 P-d）    | 写进待定节，等吴玮琦判断；判断之前不做                                                   |

## 1. 目标

帮用户 debug 一个会话：看上下文怎么分布、每一轮每一步花了多少时间与 token、缓存为什么掉了、哪个工具慢或失败、Hook 与子代理做了什么、出了什么错。只读：不写会话，不发输入。

## 2. 功能（第一期）

| #   | 功能                     | 内容                                                                                                                                                                                   | 数据来源                                                     |
| --- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| 1   | 底部多插槽（输入框底部，可配置） | 拆成 5 个独立的 `composer.footer` 插槽，按清单 id 字典序排列，可在插件设置 `userConfig` 里逐项开关（均点击打开页面）：① `footer-01-ctx`（`gauge`，`ctx 72%`，≥ 80% `warning`，默认开）；② `footer-02-tps`（`zap`，`41 tok/s`，默认开）；③ `footer-03-cache`（`database`，`cache 86%`，默认开）；④ `footer-04-ttft`（`timer`，`TTFT 0.8s`，默认关）；⑤ `footer-05-activity`（`activity`，`▶ <工具>`、`generating`、`approval`、`question`、`retry 2/5`、`error`，重试时 `warning`、出错时 `danger`，空闲时清除，默认关）。每个插槽有独立的悬停说明；关闭或无数据时调用 `slots.set(slotId, null, { session })` 隐藏 | 扩展：会话 state、行、上下文的步、插件 `userConfig`（`ctx.config`） |
| 2   | 概览                     | 模型与 provider、模式、阶段；步数、工具次数与失败、压缩与子代理次数；会话累计的四种 token、请求与错误数、平均缓存命中；窗口占用与自动压缩点；最近的错误与重试；底部插槽当前开关状态与设置入口提示 | 上下文汇总、`session.usage`、会话 state、插件 `userConfig`    |
| 3   | 上下文分布               | 已用、窗口、百分比、自动压缩开没开；分项条；每一类的明细（提示词段、系统工具、延迟工具、按服务器分的 MCP 工具、规则文件、skill、agent、按种类的消息、按工具的结果），按 token 排序；**和上一份比**：每一类与每一项涨了多少、多了哪些、少了哪些 | 扩展：每多一步问一次 `session.contextUsage`，留最近 8 份     |
| 4   | Trace 瀑布图（时间线）   | 树形瀑布图视图：顶栏标题 + 回合范围切换 + `⌘F` 搜索（保留祖先）；6 项汇总指标（时长、平均缓存命中、Token、LLM 调用、工具调用、错误）；可拖拽树/时间轴双栏；自动刻度标尺、网格线与播放头；支持折叠与递归展开子代理（含子代理内部模型步、工具、Hook、孙代理）；父行复合聚合条（斜线底纹 + 可点击 mini-span）；模型步细分等首字/推理/正文/工具块；失败红条 `✕` 与重试条 `↻`；工具上叠加审批等待段；压缩时长条；金色 `Slowest` 最慢叶节点徽章；SVG 曲线依赖连线；点击弹出 Detail Popover（按需查 `tool.output` / `work.bashOutput`、打开子会话）；底部回放条（Play/Pause、Replay、0.5x–4x 调速） | 页面：主/子会话行（`rows.range`、`tool.output`、`work.bashOutput`）；扩展：`ctx.telemetry.spans`（`extensions/telemetry`，P-b，旧 Server 自动回退到 `ctx.context.steps`） |
| 5   | 缓存                     | 每一步的命中率、缓存读、缓存写、输入；命中率骤降的步标出来，列出「可能原因」                                                                                                            | 扩展：步、分项差分、watch 看到的变化                         |
| 6   | 工具                     | 按工具汇总：次数、失败、平均与最慢耗时；每一次调用：状态、耗时、错误码；点开看输入、输出、bash 输出                                                                                     | 页面：行、`tool.output`、`work.bashOutput`                   |
| 7   | Hook                     | 每一次调用：事件、泳道、状态、耗时、执行数；每次执行的结局与拦截原因                                                                                                                    | 页面：Hook 的行                                              |
| 8   | 子代理                   | 类型、标题、状态、耗时、摘要、子会话 id                                                                                                                                                | 页面：`session.subagents`                                    |
| 9   | 错误与重试               | 最近的错误（码、来源、traceId、底层错误）、正在进行的重试、提示；出错的回合、工具与回答                                                                                                 | 页面：会话 state 与行                                        |
| 10  | 导出诊断包               | 把这个会话能拿到的数据写成一个 JSON 文件，放在插件的数据目录；回文件路径。导出前提示：文件含对话内容                                                                                     | 扩展：上面全部，加上用 `rows.range` 翻全部的行（至多 2000 行） |
| 11  | HTTP 请求与状态（v0.3.0）| 展示 `extensions.telemetry@1` 的每次模型 `attempt`：HTTP 状态码分布、Request ID、API 操作、重试与错误归类、耗时与 token，并同步挂入 Trace Step 详情弹窗                                  | 扩展：`ctx.telemetry.spans`（`kind: "attempt"`）             |
| 12  | v5 协议检查器（v0.3.0）  | 实时查看 `session/<id>` 全量 `state`、`collections`（`queue`、`works`、`interactions`、`rows`）、实时帧变更 Diff 流，以及按需发起已授权 v5 只读查询（`session.plans`、`session.fileChanges` 等） | 页面：会话 topic、`session.plans`、`session.fileChanges`、`work.bashOutput` |

缓存的「可能原因」（第 5 项，是推断，页面写明）：

| 情形                                             | 怎么判断                                                     |
| ------------------------------------------------ | ------------------------------------------------------------ |
| 骤降                                             | 上一步命中率 ≥ 50%，这一步比它低 30 个百分点以上             |
| 压缩之后                                         | 这一步的 `afterCompaction` 为真                              |
| 距上一步超过 5 分钟                              | 两步的开始时间之差（提示缓存常见的有效期是 5 分钟）          |
| 换了模型、换了模式                               | 两步之间 watch 看到 `state.config` 的 model 或 mode 变了     |
| 工具定义、提示词段、规则文件、skill、agent 变了  | 两步对应的两份分项的明细不一样（多了、少了、token 变了）      |

## 3. 权限

| 权限              | 用来做什么                                                                 | 没授予时                                                   |
| ----------------- | -------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `context.observe` | 步、会话汇总、`session.contextUsage`、`session.usage`；自动跟最近活跃的会话 | 没有步、分项与累计；只跟打开着页面的会话                   |
| `sessions.read`   | 扩展 watch 会话（底部上下文与活动插槽、缓存诊断里的模型与模式）；页面订会话的行、发只读查询 | 底部只显示速度、缓存与首字（TTFT）插槽；没有时间线、工具、Hook、子代理、错误 |

不要写的权限，不发通知。页面照实显示缺哪一项，指向 设置 › 插件 › 场景扩展 的「权限…」。

## 3.1 插件设置（`userConfig`，v0.2.0）

唯一配置来源是插件清单里的 `userConfig`（不另建私有配置文件），在 ZCode「设置 › 插件 › Z DevTools」编辑，保存后经 `ctx.config.onDidChange` 实时同步，不重启扩展。

| 配置键 | 类型 | 默认值 | 控制插槽 | 展示内容 |
| --- | --- | --- | --- | --- |
| `footer_show_context` | `boolean` | `true` | `footer-01-ctx` | 上下文窗口占用百分比（`ctx N%`） |
| `footer_show_tps` | `boolean` | `true` | `footer-02-tps` | 最近一步生成速率（`N tok/s`） |
| `footer_show_cache` | `boolean` | `true` | `footer-03-cache` | 最近一步提示缓存命中率（`cache N%`） |
| `footer_show_ttft` | `boolean` | `false` | `footer-04-ttft` | 最近一步首字延迟（`TTFT 420ms` / `TTFT 7.1s`） |
| `footer_show_activity` | `boolean` | `false` | `footer-05-activity` | 实时运行活动（`▶ <工具>` / `generating` / `approval` / `question` / `retry` / `error`） |

## 4. 状态归属与时序

扩展是唯一的状态拥有者，页面只画。会话的行由页面自己的只读连接订，不经扩展抄一份。不轮询、不计时。

```text
 rust                                    扩展（Devtools）                                     页面（右侧面板，绑定会话 S）
 设置 › 插件 › Z DevTools（userConfig）──► ctx.config.get / onDidChange ──► 更新各底部插槽开关，同步所有已发布会话（关掉的发 null 清掉）
 extensions/context ─ 每步一帧 ────────► 跟踪的会话：多了一步 → 问一次 contextUsage（同一会话一次只问一个，
                                          中途又多一步就做完再问）→ 留最近 8 份 → 重算缓存诊断
 会话 topic（watch，只订跟踪的会话）─帧─► 状态：占用、活动、重试、错误；model / mode 变了记一条变化
                                          → 按每个插槽的差异调用 slots.set(slotId, value | null, {session})
                                          ◄── attach（页面打开）/ detach（pagehide）── 把 S 钉进跟踪的会话
                                          ◄── wait{epoch, after, session}（挂起）──── S 的修订号变了才回答
                                          ◄── snapshot{session} / totals / export ───
 会话 topic ─────────────────────────────────────────────────────── 页面自己的只读连接订 ──► 时间线、工具、Hook、错误
 rows.range、tool.output、work.bashOutput、session.subagents ◄────── 页面要的时候自己查
```

- **跟踪的会话**：打开着页面的会话总会跟踪（引用计数，页面 `pagehide` 时减一）；另外按上下文汇总的 `updatedAtMs` 补至多 4 个最近活跃的。多了时淘汰最久没更新、没有页面的那个：停 watch，丢掉它的分项与诊断，底部插槽留最后的值但清掉活动插槽（`footer-05-activity` 发 `null`）。会话被删时一起删。
- 会话只按 `sessionId` 寻址（W6：页面直订 `session/<sid>`，扩展 `sessions.watch({ sessionId })` 与只读查询 `{ sessionId }` 均不再带 `workspaceKey`），顶部路径直接展示实时会话 `state.directory.cwd`。
- 多插槽映射、合并状态摘要、分项差分与缓存诊断是纯函数（`ui/js/derive.mjs`），扩展与页面共用这一份。
- 顶部页面头与诊断包导出继续保留合并后的 `status` 摘要；底部 5 个插槽的值由扩展按会话分别差量同步，已关闭或无数据的插槽发 `null` 清除。
- **wait** 同 extension-lab：至多 6 个等待者，多出来时最旧的那个立即回答（`evicted`），页面停下等人点「继续」；扩展换代时立即回答，页面从头要。修订号按会话记：一个会话变了只叫醒等它的页面。
- 底部插槽的文字只用很短的英文缩写与符号：扩展不知道 App 的语言。页面按 `navigator.language` 显示中文或英文，可以切换。
- 步与回合的对应：步有 `turn` 时按它归到回合；没有时按时间落在回合的 `[startedAt, endedAt]` 里。行的时间按毫秒时间戳处理。两者都要在真进程里核对。
- 步只有顶层会话的主线程（子代理的步不在里面），最近 32 步；`dropped` 大于 0 时页面写「观测有丢失」。

## 5. 待定：要改协议的项（请吴玮琦判断，判断之前不做）

| 项  | 要的数据                                           | 方案                                                                                                                          |
| --- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| P-a | 每次模型请求：来源、模型、耗时、结局、重试          | 扩展能读 `session.debug`：加新权限 `diagnostics.read`，或归到 `sessions.read`                                                  |
| P-b | 遥测观测（步骤含子代理与分段、`ModelAttemptEnded`、工具、审批等待、压缩、子代理、回合） | **已实施（2026-11-30，v0.1.2）**：埋点任务本地采集器 + `extensions.telemetry@1`（topic `extensions/telemetry`，有界环 32 × 256，复用 `context.observe`），`z-devtools` 经 `ctx.telemetry` 接入 Trace 瀑布图，旧 Server 平滑降级 |
| P-c | 原始请求：messages、系统提示词原文、工具定义、回包 | rust 实现 `devtools.modelTrajectory`，扩展用单独的权限读。含对话全文与系统提示词，高敏感，最后定                              |
| P-d | MCP 服务器的状态与错误；插件日志、内核日志          | 扩展能读 `catalog/mcp`、`extensions.logs.query`；内核日志另加查询                                                              |

不推荐：扩展用 Node 直接读 rust 的内部文件（model-io、运行日志）。绕过契约与授权，rust 改了格式插件就坏。

## 6. 持久化

只有导出的诊断包：`<dataPath>/exports/<会话 id>-<时间，到毫秒>-<序号>.json`（同一毫秒导出两次也不互相覆盖），留最近 10 个，多了删最旧的。其余（分项、诊断、变化）只在内存里，扩展重启后从零开始。

## 7. 可重复验收

1. `python3 scripts/validate.py`、打包这个插件、摘要的权限是 `sessions.read`、`context.observe`。
2. 扩展一侧：z-code 的运行壳与测试替身（`packages/extension-runtime/test/fake-host.mjs`）加载本插件：
   - 跟踪：多了一步就问一次分项、留最近 8 份；同一会话一次只问一个；没有页面的会话多于 4 个时淘汰最久没更新的；打开页面的会话不被淘汰；仅凭 `sessionId`（无 `workspaceKey`）即可直接 watch、查分项与导出。
   - 底部多插槽与配置：按 state、步与 `userConfig` 分别算出 5 个插槽的值与语义色，差量写入；无数据或关闭开关时以 `null` 清除；`ctx.config.onDidChange` 实时刷新已跟踪和已发布会话；无 `ctx.config` 的旧运行时回退缺省开关；没授 `sessions.read` 时只设速度、缓存、首字插槽。
   - 缓存诊断：骤降、压缩之后、超过 5 分钟、换模型或模式、分项变了，各给一条原因。
   - wait：S 变了只叫醒等 S 的；第 7 个等待者把最旧的挤掉；换代立即回答。没有绑定会话的页面调用被拒。
   - 导出：写文件、只留 10 个、含诊断与行。
3. 页面：同一个替身后面接一个把页面 API 桥过去的本地服务，九个标签逐个看；深浅主题；360 像素宽。
4. 真 ZCode（rust 引擎、共享 Server）：装上、授权、跑几轮带工具的对话；核对步与回合对得上、行的时间单位、状态条在三种活动下的样子、导出的文件。

第 4 条要真 ZCode，没做时在合入说明里写明。

### 7.1 真 ZCode 的结果（2026-11-24，本机，rust debug 构建、共享 Server、真运行壳，模型走本地回放）

- 激活、授两项权限、状态条（`ctx 3% · 44 tok/s · cache 97%`）、点状态条打开绑定这个会话的页面、九个标签、导出（22 KB、4 行）都正常。
- 步的 `turn` 与行的 `turnId` 是同一个 id，行的时间是毫秒时间戳：时间线按回合 id 对上（模型步 1 → Glob → 模型步 2）。
- 概览的工具数来自上下文汇总，只数执行了的工具（没有这个工具时不算），所以标签写「执行的工具」；工具页按行数，含没执行的。
- 看到的数据出入（rust 一侧，交回）：同一次请求，每一步的数据记缓存读 4000（命中 97%），会话累计（`session.usage`）记缓存读 0、输入多了 4000，概览的平均缓存命中因此是 0%。（**v0.2.3 已修复**：`session.usage` 顶层字段按基线增量计并跳过主循环缓存读，改为优先读取同接口的 `requestStats.cacheReadTokens / requestStats.inputTokens` 并保留兼容回退。）
- 页面默认是英文：扩展页里 `navigator.language` 是系统语言，页面 API 不给 App 的语言。
