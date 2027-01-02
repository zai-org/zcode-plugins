# Guster

Guster 是一个可分发的 Agent 插件，用来审计和演进整台机器的上下文：项目、指令文件、Skill、工具、知识、项目状态、证据和凭据引用；也可以初始化一个轻量 Hub，承载长期知识与项目状态。

它是上下文的**控制面**。Guster Hub 是可选的**数据面**：承载项目登记册、知识、工具和报告的本地仓库。插件不替代 Hub，而是发现它、校验它，并帮助它保持自洽。

## 理念来源

理念皆有出处，实现是 guster 自己的：

- **Cline Memory Bank** —— 启发了分层文件的职责划分（项目登记册、知识、状态）与每个工作会话刷新一次的 banking 节奏；两边的记忆库都是纯 markdown。
- **Claude Code memory tool** —— 启发了「一事实一文件」的笔记形状与 front-matter 元数据；guster 的笔记头把这些键拼写为 `name`、`description`、`type`。
- **Letta (MemGPT)** —— 启发了 memory block 的 label/limit 抽象，guster 的常驻预算背后正是它。
- **Mem0** —— 启发了先裁决再动手的语义（ADD/UPDATE/DELETE/NOOP、以标记代删除的软失效），落到 plan/apply/waiver；waiver 只让门禁变绿，不改分数。
- **Zep/Graphiti** —— 启发了双时间轴事实建模（`valid_at`/`invalid_at`），`superseded_by` 是它的文件化简化。
- 定位词汇——structured note-taking（agentic memory）、'just in time' context、context rot、compaction——借鉴自 Anthropic《Effective context engineering for AI agents》（2025-09-29）。

## 它做什么

- **发现** Git 根、`AGENTS.md` / `CLAUDE.md`、`.agents/`、Skill、工具、知识、状态、证据和凭据位置。
- **诊断** 常驻预算、Skill 元数据预算、副本漂移、多规范源、孤儿知识、断链、错位任务目录、陈旧状态、内联 token 和凭据越界。
- **评分** 用七个维度和一个 CHI 仪表盘衡量上下文健康。
- **计划** 把结构变更写成可审阅的 JSON plan。
- **执行** 只有带 `--yes` 才写入；每个被改路径先备份，操作失败自动回滚。
- **初始化** 新项目的标准 `.agents/` 布局（`init --project`），或新机器上的 Guster 状态目录与配置（`init`）。
- **脚手架** 用户还没有数据面时，生成一个 Lite Guster Hub。

## 快速开始

```bash
cd <checkout>
./bin/guster init --root <dir> --yes
./bin/guster hub init --path <hub> --yes
./bin/guster scan
./bin/guster doctor
./bin/guster score
```

`<dir>` 是你的项目所在的工作区根。只有当 `~/Projects`、`~/code`、`~/dev`、
`~/src` 之一存在时才可以省略 `--root`；两者都没有时第一条命令会直接报错停下。

想一次拿到全貌时，`guster check` 一条命令跑 scan → doctor → score（含趋势）。

CLI 依赖 Python 3.9+，无第三方 Python 依赖。读取「哪些文件已入库、最后一次提交是何时」
需要 `git` 在 `PATH` 上；缺它时这两项答案未知，报为 `git-unavailable`。

安装一个稳定的 `guster` 命令：

```bash
mkdir -p ~/.local/bin
ln -s "$(pwd)/bin/guster" ~/.local/bin/guster
```

卸载时按需手工清理：`~/.local/bin/guster` 软链、本地状态目录 `~/.agents/guster/`（如不再需要缓存与历史计划），以及你用 `guster hub init` 自建的 Hub 目录（Guster 不会自动删除你的 Hub）。

## 命令

| 命令 | 用途 |
|---|---|
| `guster status` | 查看插件版本、registry 和健康摘要 |
| `guster scan` | 发现上下文资产并写 `registry.json` |
| `guster doctor` | 跑规则并写 `findings.json`；支持 `--severity`、`--rule`、`--limit`、`--compact` 过滤与精简输出 |
| `guster score` | 计算指标和 CHI，追加 `metrics.jsonl`；`--fail-under N` 变成门禁（低于则退出码 2）。`--trend` 展示最近 10 条快照——带 `--json` 时作为指标对象的 `trend` 字段输出 |
| `guster check` | `scan` + `doctor` + `score --trend` 一条命令跑完；支持 `--severity`、`--rule`、`--limit`、`--compact`；退出码承接过滤后的 finding 语义 |
| `guster state prune` | 清理陈旧的 `scoped/<hash>/` 目录、超期 `plans/*.json` 与 `backups/*`，并压缩 `metrics.jsonl`（支持 `--dry-run`、`--keep-days`、`--keep-plans`、`--max-metrics-lines`）；计划同时满足「位列最新 `--keep-plans` 个」与「未超 `--keep-days` 天」才保留 |
| `guster zones list/add/remove` | 管理 `config.json` 里的机器 zone |
| `guster plan findings` | 把发现转成审阅清单 |
| `guster plan move` | 计划一次带备份的移动（不再自动写指针） |
| `guster apply <plan>` | 默认 dry-run；`--yes` 才写入 |
| `guster init` | 初始化状态目录或项目布局；`--root <dir>` 向已有配置追加扫描根 |
| `guster hub init` | 创建 Lite Hub 并接入本地配置 |
| `guster hub attach` | 接入已有 Hub，不复制其内容 |
| `guster hub status` | 查看 Hub manifest 和契约检查 |
| `guster hub validate` | 校验 Lite Hub 契约 |
| `guster export` | 导出脱敏 Markdown/JSON 报告 |
| `guster credentials` | 按范围（公司 / 个人）列出已登记凭据 |

## 配置：roots 与 zones

`~/.agents/guster/config.json` 声明你的上下文在哪里：

```json
{
  "version": 1,
  "roots": ["/workspace/Projects"],
  "zones": [{ "path": "/workspace/tools" }],
  "scan_max_depth": 5,
  "doctor": {
    "resident_byte_budget": 20000,
    "extra_agents_slots": []
  }
}
```

- **`roots`** —— 扫 git 仓库的工作区根。必须是「已存在的绝对路径」列表；
  裸字符串、空列表、相对路径、不存在的目录都会 fail-loud，绝不悄悄换解释。
- **`hub`** —— 已接入的 Guster Hub 路径（由 `hub init`/`hub attach` 写入）。
  必须是绝对路径：`config.json` 里写相对路径会被所有命令拒绝；命令行 `--hub` 传相对
  路径时先按当前目录解析成绝对路径再用。`apply` 允许写入 `state_dir`、已配置的
  `roots`、已声明的 `zones`、已接入的 `hub` 及其在 `hub.yaml` 中声明的外部 Hub 分区。
- **`scan_max_depth`** —— 在每个 root 下找 git 仓库时的目录递归深度（默认 5）。
  嵌套深的布局可以调大，巨大的目录树可以调小加速。
- **`zones`** —— 不是仓库的工具区：想让一个工具目录被治理、又不必把每个工具
  当成项目。zone 按 light 方式扫描：其 `AGENTS.md`/`README.md` 入口文档进指针
  检查，`.env` 及其变体（`.env.local`、`.env.production` 等；
  `example`/`sample`/`template`/`dist` 占位文件除外）进密钥扫描，`.agents/`
  六槽合规永不适用。条目只认
  `{path}`；旧配置可能残留的多余键（如已退役的 `profile`）容忍并忽略。
- **`doctor`** —— 可选的本地策略配置：`resident_byte_budget`（正整数，默认 `20000`）用于按行数红线 + 自定义字节上限治理常驻 `AGENTS.md` 的团队调整常驻字节预算；`extra_agents_slots`（顶层条目名列表）可在六标准槽与内置识别项（`index.yaml`、`index.yml`、`todos.yaml`、`todos.yml`、`todos.md`、`spec.md`、`mabb/`、`openspec/`、`plugins/`）之外声明额外的 `.agents/` 顶层槽位。槽位内部的 `openspec/` 子目录会跳过扫描，避免机器生成的 OpenSpec 变更包造成孤儿知识误报。

zone 用 `zones` 子命令管理（`list`、`add <dir>`、`remove <dir>`），
直接写 `config.json`，校验同上。

**没有 config 的首跑**：guster 探测约定目录 `~/Projects`、`~/code`、`~/dev`、
`~/src`。命中即照常扫描并打「未配置」横幅提示跑 `guster init` 固定；一个都
没有则 fail-loud（退出码 1）并指路 `guster init --root <path>`。绝不静默扫
整个 home 目录。

**已初始化的机器**：`guster init --root <path>` 是追加——新目录并入 `roots`
（按解析后的路径去重，`~/code` 与其绝对写法算同一个根），其余键和既有根的
写法原样保留。先由 `hub init`、`hub attach` 或 `zones add` 写出的配置还没有
`roots`；`init --root` 同样把根补进去。

## Lite Hub

插件可以生成一个刻意保持很小的数据面：

```text
Guster/
├── AGENTS.md
├── README.md
├── hub.yaml
├── knowledge/
│   ├── README.md
│   └── general/
│       ├── start-here.md
│       └── knowledge-v1-skeleton.txt
├── projects/
├── register/
│   └── projects.yaml
└── tools/
    └── README.md
```

`tools/` 只提供索引和收录契约，不预装任何工具；`handoff/`、`reports/` 仍是可选模块，Lite 脚手架不创建，扫描器会跳过缺失的可选目录。

`guster hub init` 会拒绝非空目录，先写可审阅的 plan，再把新 Hub 接入 `~/.agents/guster/config.json`。已有 Hub 用 `guster hub attach --path <hub>`。

核心目录在创建时声明：

```bash
guster hub init --path <hub> --knowledge notes --projects work --tools scripts --yes
```

`hub.yaml` schema 2 下布局是声明式的：`knowledge` 与 `projects` 必须在 `paths` 下显式声明——缺一个直接 fail-loud——其余节（如 `tools`）可选。相对声明必须留在 Hub 内；任何节都可以改声明为外部路径（绝对路径或 `~/`）。声明记录在 `hub.yaml` 的 `paths` 下，之后也可以修改。`hub init` 的 `--knowledge`、`--projects`、`--tools` 三个参数只接受 Hub 内的相对路径；要声明 Hub 之外的分区，在创建后编辑 `hub.yaml` 的 `paths`。

扫描按目录是否存在走，不是开关：`hub.yaml` 没有 `profile` 概念（旧版残留的键会被忽略，未知的 manifest 顶层键同样忽略）。knowledge 子区是动态发现的，不写死枚举——knowledge 根下任意一层目录（`general/`、`projects/`、`machines/`……）都会被扫描并做索引检查。Hub 只要有配置的项目状态根、`register/`、`handoff/`、`reports/`、`output/`、`.agents/plans/` 和 `strategy.md`，就会被扫到；其余 Hub 目录不扫。Hub 自己的 `AGENTS.md` 与 `README.md` 是入口文档：其中的指针与知识索引同级受检，Hub 范围和全机运行都查。宿主指令入口（`~/.zcode/AGENTS.md`、`~/.dsh/AGENTS.md`、`~/.codex/AGENTS.md`、`~/.claude/CLAUDE.md`，同一文件只算一次）同样是入口文档：其中的指针在除 `hub` 外的每个范围都受检。检出在 Hub 分区里的仓库算项目、不算 Hub 内容。全机运行时，位于已配置扫描根之下的 Hub 和普通目录一样被遍历：Hub 本身是 git 仓库就会被记录，遍历并继续下钻它的项目与工具容器（含嵌套仓库），只跳过 Hub 的非项目树（`knowledge/`、`register/`、`reports/`、`handoff/`、`output/`、`archive/`、`tmp/`）；其余情况下遍历到仓库的 git 根即止，要审计遍历够不到的仓库，就把一个本身不是仓库的上级目录加为扫描根（`guster init --root <dir>`）。`out/`、`.manual-site/`、`.playwright-mcp/`、`.codegraph/` 等生成物或运行态不作为知识源。`--scope hub` 覆盖 Hub 目录及声明在 Hub 之外的各分区；本地 wiki 和机器级凭据归机器范围。

## 健康模型

```text
CHI = 0.20 SSR + 0.15 RBR + 0.15 PCR + 0.15 ICR
    + 0.15 FRS + 0.10 PHR + 0.10 SIR
```

- **SSR** 单源率
- **RBR** 常驻预算比
- **PCR** 落位合规率：`.agents/` 中同时具备 6 个标准槽、非空索引（`README.md`、`AGENTS.md`、`index.yaml` 或 `index.yml`）且无未知顶层项的比例。
  分母只算 `.agents/` 目录本身 —— 从未采用该布局的仓库不计分，仅含协议级条目（`skills/`、`plugins/`、`mabb/`、`openspec/`、`todos.*`、`spec.md`）的 `.agents/` 不计入上下文层评分，而「包含其他已扫描项目」
  的目录（工作区或组根）不算项目。报告会打出不合格原因分布，低分能自己解释为什么低。
- **ICR** 索引覆盖率：每个知识范围同时接受 README 索引和结构化 YAML 索引（`index.yaml` / `index.yml`，顶层 `entries:` 与可选的 `meta.exempt_dirs` 豁免目录前缀不计入索引检查与 ICR 分母）。
- **FRS** 状态新鲜度：Hub 项目目录（`projects/`）、`register/`、`handoff/` 与
  `.agents/plans/` 各前缀下状态文档中在 90 天 SLA 内核实过的
  比例；分母只认这些前缀，Hub `reports/` 或机器级笔记不算状态文档。日期取自前 40 行内的声明键——
  `verified_at`（canonical）、中文 `最后更新` 族或英文 `Last updated:`/`updated:`
  ——带不带引号都算（`2026-12-05`、`'2026-12-05'`、`"2026-12-05"` 均可），或文件名开头处的日期（`2026-11-05-…`、`20261105-…`）；都没有时依次兜底到
  所属仓库最后一次 git 提交、再兜底文件 mtime（Raw 列会标注来源）。正文深处的
  日期和文件名里的工单号都不算新鲜度声明。
- **PHR** 指针健康率：跨机指针（`remote-host:/path`、`build-box:~/path`）记为未核实，不判为断链。
- **SIR** 敏感隔离率：凭据文件 + host 配置里的字面令牌。Guster 不扫描任意文件内容找
  token 形状 —— 那是发布闸的职责；SIR 只声称它确实看过的东西。

严重 finding 不改写 CHI：它让 `doctor` 以 3 退出（任意 `high` 退出 2），分数仍是上面的加权和。门禁看退出码，CHI 看趋势。

扫描读不了的目录会报一条 `high` 级 `scan-incomplete`，而不是让报告变得更干净：其中的文件在恢复读权限之前不计入任何统计。该发现不进 CHI。它覆盖发现阶段会看的每一类目录——项目根、`.agents/`、skill 与 tool 目录、zone、hub、凭据目录——Python 3.9 与新版 Python 结论相同；带范围的运行只计该范围内的目录。连自身都无法检查的根、zone 或 hub（父目录不可读）在扫描前就被拒绝，报 `cannot be checked`、exit 1。

某个维度没有证据时记为 `n/a` 并从加权和中剔除，而不是记 1.0：空分母表示「没测」，不是「满分」。某 scope 的所有维度都为空时，CHI 本身为 `n/a`，`score` 标题行也会说明实际测了几个维度——`n/a / 100 (5/7 dims scored)`。指标定义与目标值见
[`skills/guster/reference/metrics.md`](skills/guster/reference/metrics.md)。

## 上下文格式规范

指标全是静态的——文件名主干、内容哈希、路径解析、git 日期——所以只有守住格式契约的文档才被测得到。契约本身已写成文档并版本化：[`skills/guster/reference/spec.md`](skills/guster/reference/spec.md)（spec_version 2，规则 `CTX-01..11`——`CTX-09` 结构化条目头、`CTX-10` register/v1 项目与配套登记册（`ports` 端口池 `N-M`（`1–65535`）允许省略或留空 `url`）、`CTX-11` 可选加入的 knowledge/v1 契约，markdownlint 式稳定编号）。它遵循开源惯例而不是另造一套：指令文件用 `AGENTS.md` 开放格式（[agents.md](https://agents.md)）——发现规则是嵌套 nearest-wins，与 CTX-01（嵌套只收窄、绝不矛盾）是同一条纪律，只认 `CLAUDE.md` 的宿主用 `ln -s AGENTS.md CLAUDE.md` 即可伺候——索引文件用 llms.txt 形态的链接列表（[llmstxt.org](https://llmstxt.org)）、笔记头用 YAML front-matter（Jekyll/Hugo/Gray Matter 共同坐实的业界事实标准）、规则编号学 markdownlint。

不守契约的文档不是被扣分——而是彻底隐身：正文里裸写的路径永远到不了指针检查、「上周更新」落到 git 时间兜底、索引里没有文件名等于没索引。0.7.0 起 `naked-pointer` finding 从另一侧堵上这个缺口：指令文档/索引页里留在链接和代码记号之外的文件路径会被直接报告，写不规范的形态同时也是会被标记的形态。

## Schema 契约

两份机器可读格式都带 JSON Schema（draft 2020-12）契约，字段全部从读写它们的代码实况推导：

- [`schemas/hub.schema.json`](schemas/hub.schema.json) —— `hub.yaml` 清单。`schema_version` 可省略：缺省时 `guster hub validate` 与扫描器都按 schema 1 读取。脚手架生成的 manifest 首行自带 yaml-language-server modeline，VS Code YAML 扩展（或任何接 yaml-language-server 的编辑器）零配置即可校验：

  ```yaml
  # yaml-language-server: $schema=https://raw.githubusercontent.com/Lumos-789/guster/main/schemas/hub.schema.json
  ```

- [`schemas/plan.schema.json`](schemas/plan.schema.json) —— `plan` 产出、`apply` 执行的 plan JSON。agent 手搓批量 plan 时，它就是完整的字段契约，`apply` dry-run 前先对照自查。

## 层级

| 层级 | 命令 | 计分维度 |
|---|---|---|
| 机器 | `guster doctor` | SSR RBR PCR ICR FRS PHR SIR |
| Hub | `guster doctor --scope hub` | SSR ICR FRS PHR |
| 组 | `guster doctor --root A --root B` | SSR PCR ICR FRS PHR |
| 项目 | `guster doctor --root <repo>` | SSR PCR ICR FRS PHR |

带范围的运行写入 `~/.agents/guster/scoped/<hash>/`。

每个带范围的运行对报告两侧使用同一条边界：一个 artifact 只有在「针对它的 finding 也能出现在该 scope」时，才计入分母。因此 `project` / `group` 运行会把 Hub 知识、Hub 状态文档和机器级本地 wiki 从 ICR/FRS/PHR 分母中剔除，除非它们就在给定 root 之下；报告表格只列真正进入 CHI 的维度，其余维度不展示。某个维度在该 scope 内没有 artifact 时保持空集口径（Raw 列显示 `0/0`，得分 `n/a`），而不是借用 scope 外文件的健康度。这会改变 `project` / `group` 的 CHI；Hub 健康度仍由 `--scope hub` 和全机运行报告。空维度被剔除后权重在剩余维度上归一，因此覆盖度不同的 scope 之间 CHI 不可横向比较。

## 凭据登记

Guster 读取 `~/.agents/credentials/registry.md`，并对照它检查发现的每个凭据文件：

- `secret-undeclared` — 凭据文件没有登记。
- `secret-missing` — 已登记的位置已不存在。
- `git-unavailable` — 某个仓库查询失败。发现按查询点名原因——`PATH` 里没有 git、`git ls-files` 或 `git log` 超时（分别为 10 秒与 30 秒）、非零退出并带上 git 自己的报错——并说明缺的是哪个答案：`git ls-files` 失败则跟踪状态未知，只有 `git log` 失败则只缺提交日期。跟踪状态未知的凭据 SIR 记为「未核实」而不是「干净」；只缺提交日期的仓库在 FRS 里退回文件日期。

`secret-undeclared` 与 `secret-missing` 只在登记表存在且解析出至少一行时生效：`~/.agents/credentials/registry.md` 缺失时这两项检查整体关闭——`guster credentials` 打印 `registry: (missing)` 就是这个意思。照下方的表头加一行样例把表建起来即可启用。

登记表保存范围（`company` / `personal`）、站点、账号、类型、位置和变量名，从不保存凭据值。`guster credentials` 按范围输出；它只读这一个文件——不扫描，也不往状态目录写任何东西。一行可复制的样例（列序固定——详见格式规范；前 6 列必填，`keys`/`used_by`/`status` 可选）：

```markdown
| ID | scope | site | account | kind | locations | keys | used_by | status |
|---|---|---|---|---|---|---|---|---|
| example-host | personal | example.com | me@example.com | token | `~/.agents/credentials/example-host.env` | `EXAMPLE_HOST_TOKEN` | my-cli | active |
```

## 八个平面

1. **Truth** — 代码、测试、构建和运行配置。
2. **Instruction** — `AGENTS.md` 和策略。
3. **Capability** — Skill、工具、MCP、插件、脚本。
4. **Knowledge** — 稳定原则、方法、业务语义、坑。
5. **State** — 项目登记册、交接、环境和端口台账。
6. **Evidence** — 报告、截图、视频、测试输出。
7. **Runtime** — 会话、缓存、日志、临时文件、浏览器 profile。
8. **Secret** — 密码、token、key、cookie；只存引用。

## 安全边界

- 默认不写工作区：只有 `apply --yes`、`init --yes`（含追加 root 时的配置写入）、`hub init --yes`、`hub attach` 和 `zones add`/`zones remove` 会自行改动工作区文件或 Guster 配置；`export` 总会写一个报告文件——默认 `<state-dir>/context-health.md`，或 `--out` 指定的路径；`--format json` 只写 `.json` 报告（不再同时写 Markdown）。
- Guster 会在状态目录（`~/.agents/guster/` 或 `scoped/<hash>/`）维护五个文件：`config.json`（roots/zones/hub，由 `init`、`hub init`/`attach` 和 `zones` 写入）、所有扫描类命令都会重写的 `registry.json`（`status` 在没有 registry 时也会写；已损坏的照样重写，`doctor`、`check`、`plan findings`、`export` 会报一条 `registry-drift`「Machine registry baseline is corrupt」——`status` 则告警后重扫）、`doctor` 的 `findings.json`、`score` 的 `metrics.jsonl`，以及串行化并发运行的临时 `.lock`。`--no-write` 让 `scan`、`doctor`、`score`、`check` 变成什么都不写的运行：不建状态目录、不取锁，因此在只读的状态目录或 HOME 下照样能跑，也不会排在正在进行的扫描后面。（`plans/` 与 `backups/` 是目录，不算文件。）
- 永不持久化或输出凭据值；扫描只保留路径和脱敏形态，被扫文档的 front-matter 里键名像凭据的键在入库前丢弃。
- 不自动 `git add` / `commit` / `push` / 部署。
- 不拥有、也无权变更其 tracked 文件的仓库——共享仓或雇主仓通常是——不是普通迁移目标。
- plan 写 `~/.agents/guster/plans/`。`apply` 改动前把每个被触碰路径复制到 `~/.agents/guster/backups/<plan-id>/`，操作失败自动回滚；若回滚本身也失败，报错会点名该备份目录，手工把改动前副本拷回即完成恢复。plan 备份目录只保留最近 10 个。

## 退出码

| 码 | 含义 |
|---|---|
| `0` | 成功——干净运行，或 finding 严重度不高于 `medium` |
| `1` | 工具/配置错误：plan 损坏或不可读、执行中失败且已回滚的 apply、工作区根不存在、`config.json` 无效（`roots` 非列表、root/zone/hub 路径坏、`roots` 为空、无可扫候选——跑 `guster init`）；已接入 hub 校验不过时 `hub status` 也返回 1 |
| `2` | `doctor`/`check` 发现 `high`（但无 `critical`）finding；`score --fail-under` 低于目标或 CHI 不可算；`hub validate` 未过 Lite 契约；命令行用法错误——未知的命令或参数，argparse 在 stderr 打印用法和一行 `guster [command]: error: …`，什么都不做就退出 |
| `3` | `doctor`/`check` 发现 `critical` finding |
| `4` | `apply`、`init` 或 `hub init` 在 preflight 拒绝了 plan——什么都没动（move 源不存在、目标已存在、`hub init` 目标无效；`init --project` 目标若在执行中才失败，回滚后按第 1 行退出 1） |

同一张表也随 `guster` skill 发布，agent 与人读同一份契约。门禁看退出码，CHI 看趋势。

## 插件宿主

| 宿主 | Manifest |
|---|---|
| Codex | `.codex-plugin/plugin.json` + `.agents/plugins/marketplace.json` |
| ZCode | `.zcode-plugin/plugin.json` + `marketplace.json` |
| DSH | `package.json` + `cordis.patch.yml` |

三端都指向 `skills/`（`guster` 与 `guster-hub` 两个 Skill），`bin/guster` 以 `PYTHONDONTWRITEBYTECODE=1 exec python3 -B` 启动解释器，在只读或逐字节校验的插件缓存目录内运行绝不产生 `__pycache__/*.pyc` 污染。三端版本必须同步：清单缺失、读不出来或没有版本号，都会报 `high` 级 `host-manifest-drift`。

```bash
# ZCode（从本地检出或市场清单安装）
zcode plugins marketplace add /path/to/guster/marketplace.json
zcode plugins install guster@guster
# 升级 / 卸载：
zcode plugins update guster@guster
zcode plugins uninstall guster@guster

# Codex
# 在 Codex 中添加仓库内的 .agents/plugins/marketplace.json 或通过插件目录安装，
# 并在 ~/.codex/config.toml 中开启 [plugins."guster@guster"] enabled = true。

# DSH
dsh plugin add /path/to/guster
# 升级 / 卸载：
dsh plugin add /path/to/guster
dsh plugin remove guster
```

### Skill 发现范围与额外 Skill 根

默认扫描用户级宿主 Skill 根（`~/.agents/skills`、`~/.codex/skills`、`~/.dsh/skills`、`~/.claude/skills`，以及存在时的 `~/.config/<tool>/assets/skills`）和 ZCode（`~/.zcode/cli/plugins/installed_plugins.json`）、Codex（`~/.codex/config.toml` + `~/.codex/plugins/cache/`）中已启用插件自带的 Skill。当宿主散装 Skill 目录与已启用插件提供的 Skill 同名冲突时，`doctor` 会报 `high` 级 `skill-plugin-shadow`，提醒清理散装副本以保持单一事实源。项目内 `.agents/skills/` 不在全机 Skill 预算扫描面内。其他本地宿主可通过环境变量注入：

```bash
export GUSTER_EXTRA_SKILL_ROOTS="name=/path/to/skills:other=/another/path"
```

## 项目结构

```text
skills/guster/        agent 侧治理 skill
skills/guster-hub/    Hub 初始化与校验 skill
src/guster/           Python CLI 与策略引擎
bin/guster            可执行入口
templates/hub/        Lite Hub 脚手架（唯一随包发布的模板集）
schemas/              hub.yaml 与 plan JSON 的 JSON Schema 契约
tests/                fixture 与插件测试
```

## 测试

```bash
python3 -m unittest discover -s tests -v
node --test tests/test_plugin.mjs
```

## License

MIT © Lumos-789
