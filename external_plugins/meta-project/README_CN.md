# 面向代码仓库的智能体环境框架（Meta-Project）

[English](README.md) | [Русский](README.ru.md) | [中文](README_CN.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Python: 3.10+](https://img.shields.io/badge/Python-3.10%2B-brightgreen.svg)](https://www.python.org/)
[![Status: Alpha](https://img.shields.io/badge/Status-1.0.5-orange.svg)](CHANGELOG.md)
[![CI](https://github.com/vlv-code/meta-project/actions/workflows/ci.yml/badge.svg)](https://github.com/vlv-code/meta-project/actions/workflows/ci.yml)
[![Boosty](https://img.shields.io/badge/Donate-Boosty-F15F2C.svg)](https://boosty.to/oovlvoo)
[![USDT TON](https://img.shields.io/badge/Donate-USDT%20TON-26A17B.svg)](#支持项目)

<!-- META-PROJECT:ENTRY:BEGIN -->
[![Built with Meta-Project](https://img.shields.io/badge/Built%20with-Meta--Project-blueviolet)](https://github.com/vlv-code/meta-project)

Agent 指令：[AGENTS.md](AGENTS.md) | 政策：[.agents/project_knowledge/boundaries.md](https://github.com/vlv-code/meta-project/blob/dev/.agents/project_knowledge/boundaries.md)
*要检查、配置或调整您的环境，请运行 `python scripts/inspect_meta_project.py` 或调用 `init-meta-project` 技能。*
<!-- META-PROJECT:ENTRY:END -->

面向 Google Antigravity 及兼容智能体环境的上下文组织框架与职责分离体系：持久规则（`AGENTS.md`）、聚焦的元知识切片（`project_knowledge/`）与过程性技能（`skills/`）。

**AI 智能体的项目记忆。** 新聊天可以从仓库中记录的决策、检查结果和后续步骤接手任务。按照[快速启动](https://vlv-code.github.io/meta-project/#quickstart)安装插件并配置您的仓库。完成第二步后，单个智能体即可开始工作。组建团队是可选的。

**您自己规则的起点。** Meta-Project 承载着作者的经验，并持续演进。它只是与智能体协作的众多方式之一。请使用 [`tune-meta-project`](skills/tune-meta-project/SKILL.md)，按您在每个仓库中的工作方式调整检查、审批和交接。

> [!WARNING]
> **活跃开发中（Alpha）· [GitHub 预发布](https://github.com/vlv-code/meta-project/releases)**
> Meta-Project 目前处于快速迭代开发与实证测试阶段。规范、边界规则、CLI 工具和技能格式可能会根据实际发现而演进。
>
> 💡 **诚邀帮助与反馈：** 我们诚挚欢迎您的帮助！无论是用您的技术栈对技能进行压力测试、提出新的智能体不变量、报告边界情况，还是提交 Pull Request——请参阅[贡献指南](#贡献指南)与 [CONTRIBUTING.md](CONTRIBUTING.md)。

---

## 目录

- [安装](#安装)
- [依赖与权限](#依赖与权限)
- [架构原则](#架构原则)
- [目标仓库结构](#目标仓库结构)
- [仓库检查与规范状态](#仓库检查与规范状态)
- [术语表](#术语表)
- [Meta-Project 组件](#meta-project-组件)
- [快速启动](#快速启动)
- [测试与验证](#测试与验证)
- [文档与研究](#文档与研究)
- [贡献指南](#贡献指南)
- [支持项目](#支持项目)
- [许可证](#许可证)

---

## 安装

将 Meta-Project 作为插件或软件包安装到 Claude Code、ZCode、Google Antigravity、Cursor、Codex、Gemini CLI 或 Agent Plugins：存在两条更新路径：插件更新刷新运行环境侧代码（钩子、技能、存储的提示词），而项目更新（`update-meta-project`）刷新仓库侧数据并保留本地设置。

### Claude Code（插件市场）

```bash
claude plugin marketplace add vlv-code/meta-project
```

然后在 Claude Code 内：`/plugin install meta-project`

### ZCode

ZCode 使用与 Claude Code 相同的插件包：名为 `meta-project` 的市场（源为 `https://github.com/vlv-code/meta-project.git`）与插件 `meta-project`。钩子也可以本地接入：

```bash
python hooks/install.py install --harness zcode
```

### Google Antigravity（原生插件清单）

仓库根目录的 `hooks.json` 是原生 Antigravity 插件清单（`meta-project-guard`：`SessionStart`、带 `--red-policy ask` 的 `PreToolUse`、`PostToolUse`、`PreInvocation`）。钩子也可以本地接入：

```bash
python hooks/install.py install --harness antigravity
```

在 `orchestrator-hosted` 安装上，`relay-handoff` 技能通过应用自身的 `agentapi` CLI（`scripts/handoff_channel.py` 的 `push` 助手）递送 Handoff Packet。

### Agent Plugins（VS Code、Cursor、Copilot、Codex）

```bash
npx plugins add vlv-code/meta-project
```

通过 Agent Plugins、Cursor（`.cursor-plugin`）、Codex（`.agents/plugins`）或 Gemini CLI（`gemini-extension.json`）安装。

### skills.sh（单技能安装）

```bash
npx skills add vlv-code/meta-project
```

> [!IMPORTANT]
> 单技能安装器只复制技能文件夹。`sync-architecture` 是唯一的独立技能；其余十一个技能需要仓库的 `scripts/` 和 `templates/` 才能运行——请安装完整插件或软件包，而不是单独挑选技能。

---

## 依赖与权限

Meta-Project 是一个**零依赖**框架：仅使用 Python 3.10+ 标准库——无外部运行时包、无服务、无账户。

- **运行时：** 所有脚本、钩子和测试都不导入 Python 3.10+ 标准库以外的任何内容。
- **本地执行：** 钩子在运行环境事件（`PreToolUse`、`SessionStart` 等）上本地运行，并将遥测记录在 `.agents/` 下的文件中；任何数据都不会离开您的机器。
- **网络：** 可选且需显式启用——仅更新引擎（`update-meta-project`）与分发同步会从 GitHub 获取数据；没有任何自动连接。
- **遥测：** 默认无遥测——观察日志、台账和角色遥测都是您仓库内的本地文件。
- **文件访问：** 技能与脚本严格在您于 `boundaries.md` 中声明的 Green/Yellow/Red 分区和 Default Deny 规则范围内读写仓库文件。

---

## 架构原则

1. **无上下文膨胀（No Context Bloat）：**
   根 `AGENTS.md` 只包含基本不变量、指导原则（North Stars）、技术栈声明和导航协议。由于它[按文档]被永久加载到上下文中，因此不含动态日志和冗长描述。
2. **防御架构矛盾：**
   项目护照确立核心原则与决策护栏（例如零外部依赖、不做冗余抽象、严格类型），阻止外来的或相互冲突的决策。
3. **读取 + 机会性刷新：**
   在采取行动前查阅任何元知识切片时，智能体不只是被动阅读；它必须闭合发现的缺口、记录不准确之处，并维护项目图景的完整性。
4. **非破坏性更新：**
   `init-meta-project` 技能自动识别目标仓库中已有的 meta-project 结构，保留所有积累的数据（`observations.md`、自定义不变量），并安全地为项目配备更新后的标准。
5. **委派给技术栈领域技能：**
   与其硬编码构建和 lint 命令，护照连接来自智能体环境的专门领域技能（`python-pro`、`typescript-expert`、`docker-expert` 等），它们内置命令知识与惯例。
6. **机器可读的 Glob 边界：**
   `boundaries.md` 中的职责区通过显式 glob 路径模式定义，消除智能体的主观解释。

---

## 目标仓库结构

初始化后，任何目标项目中都会创建以下标准化结构：

```text
<project_root>/
├── AGENTS.md                          # Passport & navigator (North Stars, stack, refresh protocol, skills)
└── .agents/
    ├── project_knowledge/             # Meta-knowledge slices (loaded on-demand)
    │   ├── architecture.md            # Architectural foundations & component relationships
    │   ├── boundaries.md              # Machine-readable zones (Green, Yellow, Red)
    │   ├── weak_spots.md              # Known pitfalls, risks, and technical debt
    │   ├── observations.md            # Cumulative agent observation log (categorized)
    │   └── tasks.md                   # Active task registry and cross-agent checklist
    ├── skills/                        # Pre-installed repository skills
    │   ├── ground-meta-project/       # Context recovery and drift diagnosis (dual-mode)
    │   │   └── SKILL.md
    │   ├── record-observation/        # Atomic observation logging to observations.md
    │   │   └── SKILL.md
    │   └── sync-architecture/         # Architecture & component sync to architecture.md
    │       └── SKILL.md
    └── team/                          # (Optional) Specialized subagent team (via manage-meta-project)
        ├── agent-<role>/
        │   ├── profile.md             # Role passport and invocation telemetry
        │   ├── notes.md               # Private role-isolated working notes
        │   └── system_prompt.md       # Tailored role system prompt with invariants
        └── archive/                   # Safely decommissioned roles (via decommission-meta-project)
```

---

## 仓库检查与规范状态

Meta-Project 配备确定性、零写入的检查引擎（`scripts/inspect_meta_project.py`），仅使用 Python 3.10+ 标准库。在框架自身的 checkout 内，检查器会报告 `distribution_notice`——那里没有安装任何东西；下文的 `CONTEXT_UNRESOLVED` 行才是目标仓库的答案。它将任何仓库归类为 8 个规范状态之一，并沿 5 个能力维度（`read_instructions`、`local_checks`、`skills`、`roles`、`hooks`）评估就绪度：

| 状态码 | 规范状态 | 判据与特征 | 行动与策略 |
| :--- | :--- | :--- | :--- |
| `NONE` | 全新仓库（Greenfield） | 没有 `AGENTS.md`、没有 `.agents/`、无可识别的智能体指令。 | **干净搭建：** 按检测到的技术栈生成完整的 Meta-Project 骨架。 |
| `FOREIGN_RULES` | 外来智能体规则 | 发现外来指令（`.cursorrules`、`CLAUDE.md`、`.windsurfrules` 或外来 `AGENTS.md`）。 | **保留与合并：** 完整保留外来文件，建立共存包装。 |
| `HEALTHY_REGISTERED` | Meta-Project 完好（活跃） | Meta-Project 完好（`AGENTS.md`、`.agents/meta-project.json`、`boundaries.md`、脚本）；当前运行环境活跃。 | **验证并通过：** 无操作。零 diff、零锁定，报告就绪状态。 |
| `HEALTHY_NEW_HARNESS` | 新运行环境接入 | Meta-Project 完好；目标运行环境/安装未注册，或注册为 `planned`。 | **绑定运行环境：** 在不扰动活跃配置的前提下搭建角色绑定与安装适配器。 |
| `CONTEXT_UNRESOLVED` | 未提供运行时上下文 | Meta-Project 结构完好，但未提供 `--harness`/`--installation`；无法在不悄悄采用任意活跃安装的情况下确定调用方的注册状态。 | **提供运行时上下文：** 使用与已注册安装匹配的 `--harness` 和 `--installation` 重新运行。 |
| `LEGACY_UNREGISTERED` | 无注册表的遗留配置 | 缺少 `.agents/meta-project.json` 或身份引擎的旧版 Meta-Project 结构。 | **遗留接管：** 升级表头、生成 `.agents/meta-project.json`、保留历史日志。 |
| `PARTIAL_CORRUPTED` | 部分损坏的配置 | 缺少关键文件（例如 `boundaries.md` 缺失、JSON 损坏、核心脚本缺失）。 | **诊断与修复：** 报告确切差异；提供外科手术式修复计划，不覆盖完好的切片。 |
| `INCOMPATIBLE_SCHEMA` | 不兼容的注册表模式 | `.agents/meta-project.json` 存在，但 `schema_version` 与当前工具 Major 级不兼容。 | **只读回退：** 锁定为只读审计模式，报告所需的模式迁移。 |

要在不修改任何文件的情况下检查您的仓库：
```bash
python scripts/inspect_meta_project.py --read-only
# -> CONTEXT_UNRESOLVED: the structure is healthy, but the caller context is unknown.
# Provide a registered harness + installation to resolve the runtime status:
python scripts/inspect_meta_project.py --harness zcode --installation zc-main --read-only
# Or machine-readable JSON format:
python scripts/inspect_meta_project.py --harness zcode --installation zc-main --json
```

---

## 术语表

本 README、技能与脚本中使用的项目词汇——每个术语都链接到其规范来源。

| 术语 | 定义 | 规范来源 |
| :--- | :--- | :--- |
| North Stars | 项目不可协商的不变量。 | [templates/AGENTS.md (§1)](templates/AGENTS.md)；理由阐述：[Framework Philosophy and Vision (RU)](docs/framework_philosophy_and_vision.md) |
| Passport | 根 `AGENTS.md`：不变量加上通往知识切片的导航。 | [templates/AGENTS.md](templates/AGENTS.md) |
| Knowledge slice | `.agents/project_knowledge/` 下按主题组织的知识文件，即时读取。 | [templates/project_knowledge/](templates/project_knowledge/) |
| Zones | 绿区（自主）/ 黄区（强制验证）/ 红区（仅限用户显式确认）。 | [templates/project_knowledge/boundaries.md](templates/project_knowledge/boundaries.md) |
| Default Deny | 未映射到任何分区的内容一律视为红区（Red）。 | [templates/project_knowledge/boundaries.md](templates/project_knowledge/boundaries.md) |
| Canonical state | 检查所报告的 8 个仓库状态之一。 | [仓库检查与规范状态](#仓库检查与规范状态) |
| Capability matrix | 5 个就绪维度：`read_instructions`、`local_checks`、`skills`、`roles`、`hooks`。 | [scripts/inspect_meta_project.py](scripts/inspect_meta_project.py) |
| Opportunistic refresh | 读取切片时闭合缺口，且不进行破坏性覆盖。 | [templates/AGENTS.md](templates/AGENTS.md) |
| Facts digest | 切片的 SHA-256 指纹，未变化的切片无需重读（`inspect --facts-digest`）。 | [scripts/inspect_meta_project.py](scripts/inspect_meta_project.py) |
| Decision-RTL | 论证架构决策的模板。 | [Framework Philosophy and Vision (RU)](docs/framework_philosophy_and_vision.md) |
| Astra primitives | 4 个现有操作的名称：确定性勘查、身份准入、报告接收、观察记录。 | [docs/primitives.md](docs/primitives.md) |
| Harness | 智能体环境（Claude Code、Cursor、Windsurf、ZCode、Google Antigravity 等），从环境签名检测。 | [scripts/inspect_meta_project.py](scripts/inspect_meta_project.py) |
| Installation | `.agents/meta-project.json` 中登记本仓库某个运行环境的条目。 | [Architecture Decision Records and Roadmap (RU)](docs/decisions_and_roadmap.md) |
| Deployment modes | 共享（提交到 Git）/ 不可见覆盖层（仅本地）。 | [部署模式（快速启动 #6）](#6-部署模式共享仓库级-vs-不可见覆盖层) |
| Interaction modes | `orchestrator-hosted` 安装的交接拓扑：`route`（每次跳转都由接入调度器中转）或 `chain`（已登记的 roster 同伴直接交换 Handoff Packet）；在注册表中声明（`orchestration.interaction_mode`），角色从其任务 Assignment 的 mode 行读取，失败即关闭为 `route`。 | [Canonical Architecture Decisions & Lessons Learned (EN) — ADR #27](docs/decisions_and_roadmap.en.md) |

分区迷你示例（路径仅为示意）：

```text
Green: docs/**, tests/test_*.py — autonomous
Yellow: AGENTS.md, pyproject.toml — only after local verification
Red: .env*, migrations/**, src/auth/** — only with explicit permission
Anything unmapped is Red (Default Deny).
```

钩子对红区写入默认采用交互式 `ask`；在 `.agents/project_knowledge/boundaries.md` 中设置 `Red-Zone Policy: ask | force_ask | deny` 可按仓库覆盖全局插件标志（`force_ask` 跳过 Antigravity 的 "Always Allow" 缓存；`deny` 硬性拦截；无效或重复指令失败即关闭为 `deny`）。完整优先级与 CLI 标志见 [hooks/README.md](hooks/README.md)。

---

## Meta-Project 组件

- **`templates/`**：
  - `templates/AGENTS.md` — 规范项目护照模板，包含指导原则（North Stars）与机会性刷新协议。
  - `templates/global/AGENTS.md` — 通用全局智能体运行环境配置模板（首次接触规则、Default Deny、熔断器 Circuit Breaker）。
  - `templates/project_knowledge/` — 项目元知识仓库的基线模板（`architecture.md`、`boundaries.md`、`weak_spots.md`、`observations.md`、`tasks.md`）。
  - `templates/team/` — 角色护照模板（`profile.md`）、隔离的私有笔记（`notes.md`）与系统提示词（`system_prompt.md`）。
- **`skills/`**：
  - `skills/init-meta-project/` — 自主技能，支持两种执行模式：对现有 `meta-project` 的安全审计/更新（无数据丢失），或干净仓库的两阶段初始化（含强制核心检查清单 Core Inspection Checklist、规范化交互访谈与原子化内存综合冲刷 In-Memory Synthesis Flush）。
  - `skills/manage-meta-project/` — 创建、审计和编排专用子智能体团队（.agents/team/）的技能，具备规模自适应能力矩阵、角色裁剪与用户中介交接（User-Mediated Handoff）协议。
  - `skills/decommission-meta-project/` — 安全、非破坏性地将专用智能体角色（.agents/team/）退役、调整规模并归档到 `.agents/team/archive/` 的技能，含遥测收尾、根 `AGENTS.md` 同步与无数据丢失的孤儿任务重分配。
  - `skills/ground-meta-project/` — 双模式上下文恢复与漂移诊断技能：在会话变更、仓库迁移、更新或记忆压缩后恢复目标、状态、身份和权限；语义触发、选择性规范阅读、基于验证器的身份识别，以及条件式继续而非无条件停止。
  - `skills/scan-meta-project/` — 快速与深度检查技能：审计仓库元知识完整性、验证 100% 边界覆盖、检测架构漂移，并在不重新初始化的情况下补齐缺失事实。
  - `skills/tune-meta-project/` — 校准与优化技能：诊断 git 摩擦、分析遥测、调整角色拓扑、细化边界分区并结晶北极星不变量。
  - `skills/update-meta-project/` — 非破坏性上游更新技能，支持从 GitHub 或本地缓存更新，具备双层源解析与无缝 `local_repo_data` 保留。
  - `skills/record-observation/` — 将观察记录分类写入 `observations.md` 的技能，含重复抑制与压缩触发器。
  - `skills/sync-architecture/` — 结构清单分析与组件图同步技能。
  - `skills/triage-incident/` — 面向拆分运行时静默失败的证据优先认知分诊技能：强制实证工件检查、未屏蔽的 stderr 捕获、PROBE -> record-evidence -> promote 门控、诊断熔断器，以及 Error-Path / Fallback-Masking 审计（见 docs/decisions_and_roadmap.md §10）。
  - `skills/relay-handoff/` — 可选（场景 `handoff_relay: enabled`）：将结构化 Handoff Packet 递送到另一角色的会话——在 Claude Code 上经通道提供方即时递送，在 ZCode `orchestrator-hosted` 安装上经原生会话工具递送，或在 Antigravity `orchestrator-hosted` 安装上经应用自身的 `agentapi` CLI（`push` 助手）递送；否则在下次会话启动时经 session-start 钩子横幅递送。在 `route` 模式下，已启动的角色聊天会按响报告门铃——朝调度器已登记的聊天发送 `SendToSession`，仅作通知——而调度器接收侧的 `watch` 是保险带。
  - `skills/relaunch-team/` — 可选（安装绑定 `orchestrator-hosted`，场景 `handoff_relay: enabled`）：重建本安装上由 manage 启动的角色聊天——归档它们，按记录的默认模型从存储的系统提示词重新启动每个角色，并写入更改列表为空的 manage 报告。
- **`scripts/`**：
  - `scripts/inspect_meta_project.py` — 零依赖确定性检查引擎，评估 8 个规范仓库状态、能力矩阵与工作树感知（支持 `--json`、`--read-only` 和 `--harness`/`--installation` 运行时上下文）。
  - `scripts/check_boundaries.py` — 零依赖边界门禁 CLI，在本地和 GitHub Actions CI 中强制执行 Green/Yellow/Red 分区与 Default Deny（黑区）（支持用于 100% 路径覆盖的 `--audit-tree` 和用于安装 pre-commit 的 `--install-hook`；已安装的钩子仅通过显式的 `META_PROJECT_ALLOW_RED_ZONE=1` 提交环境变量才放行经用户批准的红区变更）。
    针对自批准的强制执行在 CI 中处理（trusted-base gate）；本地 pre-commit 钩子是便利层，`META_PROJECT_ALLOW_RED_ZONE=1` 是本地操作员覆盖。
    在 CI 中，门禁还接受随传入推送携带的 SHA 绑定维护者批准（`--sanction-file` + `--sanction-base-sha` + `--sanction-actor`，针对 pre-push base SHA 与授权维护者——`CODEOWNERS` 所有者——进行验证）。
  - `scripts/compact_memory.py` — 上下文腐蚀防护（Context Rot Shield）工具，自动将超大的观察表（>20 行）和已完成任务旋转到 `.agents/project_knowledge/archive/`，保留永久 `[pin]` 不变量，并使用跨平台文件锁（`msvcrt`/`fcntl`）。
  - `scripts/sync_templates.py` — 零依赖工具，将规范模板同步到嵌入式技能，将规范源字节复制到 init 懒加载试点的 `resources/` 载荷，并维护 `skills/` 与 `.agents/skills/` 之间的 1 对 1 奇偶性（带用于 CI 的 `--check` 模式）。
  - `scripts/record_obs.py` — 零依赖 CLI，将观察记录原子化写入 `observations.md`，使用与技能文档共享的统一 16 分类词汇、Markdown 管道符转义、`--actor-id` 归属与文件锁。
  - `scripts/verify_identity.py` — 零依赖多运行环境身份验证器，验证 `.agents/meta-project.json` 注册表、合格 `actor_id` 绑定与角色护照同步。
  - `scripts/manage_reports.py` — 零依赖报告引擎，用于 init/manage/update/tune 场景报告：规范模式（`templates/reports/`）、确定性 run ID、过期与接收准入检查（`latest`/`verify` 接受 `--type {init,manage,update,tune}`）。
  - `scripts/update_meta_project.py` — 受管更新引擎（SHA 固定、原子、有日志）：只读 `check`/`plan`、带回滚日志的原子 `apply`、已批准计划完整性与更新报告、离线缓存回退（源失效 + 精确 SHA + 完整缓存）、运行时布局目标映射、清单 `resource` 组件映射、`--adopt-existing` sha 匹配接管，以及引擎自身变更的 `restore`。
  - `scripts/triage_incident.py` — 零依赖认知分诊 CLI，实现确定性子命令：`probe`、`record-evidence`、`promote`（防止过早修复任务的失败即关闭门控）、`close-probe`（就地关闭已验证的 probe）、`check-tasks` 与 `artifact` 比较。
  - `scripts/record_step.py` — 失败即关闭的台账 CLI，将验证过的任务步骤行与调度器 Assignment 写入 `tasks.md`（`--open/--done/--close`、`--assignment-open/--assignment-close/--assignment-mode/--assignment-recount`）；每次写入都在行动角色的护照中记录一行遥测，并要求合格的 `--actor-id`。
  - `scripts/dist_battery.py` — 分发验收电池：将工作树的分发内容镜像到仓库外的临时目录，并在镜像内运行完整测试电池。
  - `scripts/handoff_channel.py` — Handoff 包收件箱与中继通道工具（内部，支撑 `relay-handoff`）：`send`/`list`/`read`/`ack`/`delivered`（大包的 `read --path-only` / `--out`）、接收侧 `watch`（轮询一个收件箱并在第一个新包处退出——调度器的后台唤醒）、Claude Code stdio 通道提供方（`serve`）、Antigravity 载体（经应用自身的 `agentapi` CLI `push`，可选 `--title`/`--model`），以及面向 `orchestrator-hosted` Antigravity 安装上接入调度器的会话生命周期命令 `conv-create-idle`/`conv-status`/`conv-update`/`conv-list`（仅回环客户端），还有自检 `doctor`。
  - `scripts/sync_dist_branch.py` — 分发镜像工具（内部，支撑 `.github/workflows/sync-dist.yml`）：将源分支（默认 `origin/dev`）的分发内容镜像到当前工作树的分发分支（默认 `main`）；默认 dry-run。
- **`hooks/`**：
  - `hooks/install.py` — 零依赖多运行环境钩子安装器（用于 Antigravity、Claude Code、ZCode、Cursor、Gemini CLI、Copilot、Codex 与本地 Git `pre-commit` 的 `install`/`verify`/`uninstall`）。
  - `hooks/dispatch.py` — 零依赖事件调度器，映射 `pre-tool-use`（边界门禁、`Bash`/`run_command` 防绕过守卫、CSRF 令牌打印守卫与 agentapi 垄断守卫——失败即关闭，按命令位置匹配，诚实边界见 `skills/relay-handoff/references/dispatcher-loop.md`——以及，在带启动记录的 `orchestrator-hosted` 安装上，按交互模式的会话工具红线（含朝调度器已登记聊天的 route 模式报告门铃例外）与交互拓扑的台账写入守卫）、`post-tool-use`、`post-tool-use-failure`、`pre-compact`、`pre-invocation` 和 `session-start`（<4000 字符上下文注入），stdout 严格纯净。
  - `hooks/hooks.json` — Claude Code / ZCode 的原生插件钩子清单，注册 `SessionStart`、`PreToolUse`（`--red-policy ask`）、`PostToolUseFailure` 与 `PreCompact`。
  - `hooks.json` — 原生 Antigravity 插件根钩子清单（`meta-project-guard`：`SessionStart`、带 `--red-policy ask` 的 `PreToolUse`、`PostToolUse`、`PreInvocation`）。

两个 Antigravity 命令守卫（CSRF 令牌打印守卫与 agentapi 垄断守卫）防止来自命令行的随意披露与随意垄断调用；它们不是沙箱——拥有 shell 的角色会通过代码（python、node、编译程序）触及环境，并通过变量间接引用、脚本文件、`-EncodedCommand` 载荷、代码嵌入或未知解释器/启动器运行载体。完整的诚实边界声明逐字存在于 [skills/relay-handoff/references/dispatcher-loop.md](skills/relay-handoff/references/dispatcher-loop.md)。
- **`docs/`**：
  - `docs/decisions_and_roadmap.md` — 架构决策记录（规范范围 ADR #14–#23、Polyglot Monorepo Incident 与 Split-Runtime Silent-Failure Incident §10）与路线图。
  - `docs/test_report_alpha_skill.md` — 来自示例 bot 服务测试周期（Tests 1–6）的实证测试报告。
  - `docs/temporary_overrides.md` — 临时规则校准。

---

## 快速启动

### 1. 准备全局智能体运行环境（通用首次接触设置 Universal First-Contact Setup）
要让自主智能体在所有仓库中发现并遵守 Meta-Project 护照（`AGENTS.md`）与知识切片，请使用 `templates/global/AGENTS.md` 配置您的环境：

| 智能体运行环境 | 全局配置路径 | 建议操作 |
| :--- | :--- | :--- |
| **Google Antigravity / Gemini CLI** | `~/.gemini/GEMINI.md` | 追加 `templates/global/AGENTS.md` 的内容 |
| **Claude Code** | `~/.claude/CLAUDE.md` | 追加 `templates/global/AGENTS.md` 的内容 |
| **Cursor / Windsurf** | Global User Rules / `.cursorrules` | 粘贴 `templates/global/AGENTS.md` 的内容 |
| **开放智能体运行器** | `~/AGENTS.md` | 复制 `templates/global/AGENTS.md` |

### 2. 将技能连接到智能体环境
为您的运行环境安装完整插件或软件包（见[安装](#安装)）——它附带全部十二个技能（`init-meta-project`、`manage-meta-project`、`decommission-meta-project`、`ground-meta-project` 以及另外八个）。
单技能副本不是部署路径：`sync-architecture` 是唯一独立技能；其余十一个技能需要仓库的 `scripts/` 和 `templates/` 才能运行（见[安装](#安装)中的说明）。

### 3. 项目初始化
进入任何目标仓库的根目录，并向智能体发出命令：
```text
使用 init-meta-project 技能为智能体工作流准备仓库
```

智能体将：
1. 分析清单和目录结构。
2. 检查关键组件（核心检查清单：数据库、API、Docker、UI/验证）。
3. 生成根 `AGENTS.md` 和元知识目录 `.agents/project_knowledge/`。
4. 安装本地仓库技能（`record-observation`、`sync-architecture`）。

### 4. 智能体团队编排与退役（可选）
要部署和编排专用智能体角色：
```text
使用 manage-meta-project 技能组建智能体团队
```
要安全归档或调整智能体角色规模而不丢失数据：
```text
使用 decommission-meta-project 技能退役智能体团队
```

在 `orchestrator-hosted` 安装上，规范团队是四人组：`agent-intake-dispatcher`（接入、分解与路由）、`agent-dev-lead`（实现）、`agent-quality-guardian`（独立完整性审计）和 `agent-github-steward`（git 卫生与发布治理）。在默认 `route` 交互模式下，角色聊天之间的每次跳转都由接入调度器中转，且只有它被允许使用会话工具；在 `chain` 模式下，已登记的 roster 同伴直接交换 Handoff Packet（[docs/decisions_and_roadmap.en.md](docs/decisions_and_roadmap.en.md) 中的 ADR #27）。可选的 `relay-handoff` 技能（场景 `handoff_relay: enabled`）递送这些包，`relaunch-team` 重建启动时记录的角色聊天。

#### Tier 0（Micro）模式（<3–5k 行代码）
对于紧凑仓库，通过 `manage-meta-project` 使用两个轻量选项避免多角色开销：
- **Solo（无团队）：** 在机器强制执行的边界门禁下直接与您的主智能体合作。
- **Tier 0 Duo：** `Developer`（实现）➔ `Inspector/Guardian`（完整性审计与 git 提交）的最小配对。

### 5. 上下文恢复与漂移诊断
如果智能体在会话变更、仓库迁移、更新或记忆压缩后丢失了目标、状态、身份或权限——或者发生漂移、在推测性修复中循环、或突破角色边界：
```text
使用 ground-meta-project 技能恢复智能体上下文
```

### 6. 部署模式：共享仓库级 vs 不可见覆盖层

Meta-Project 支持两种使用场景：
- **共享仓库级（团队 / 开放标准）：**
  `AGENTS.md` 和 `.agents/` 提交到 Git。规则、架构地图和风险日志在所有开发者、智能体和 CI 流水线之间共享。
- **不可见覆盖层（第三方/工作仓库的个人面板）：**
  `AGENTS.md` 和 `.agents/` 被加入目标项目的本地 `.git/info/exclude`，使其不进入 Git。该模式为实验性：脚手架还会编辑 `.gitignore` 并部署 `scripts/`，它们在仓库中保持可见。

#### 可选彩蛋徽章（Easter Egg Badge）
要表明项目是使用智能体环境设计或维护的，请将徽章添加到其 `README.md`：
```markdown
[![Agent Environment: Meta-Project](https://img.shields.io/badge/Agent%20Environment-Meta--Project-5865F2)](https://github.com/vlv-code/meta-project)
```

### 7. 在新聊天中恢复工作

聊天是一次性的；仓库保留记忆。在目标仓库中打开新聊天，并向智能体给出两个入口点之一：
- **手动：** 如果配置了团队，先发送角色的存储系统提示词，然后询问 `使用 ground-meta-project 恢复上下文。我们上次停在哪里，已经验证了什么，接下来做什么？`（EN：`Recover the context via ground-meta-project. Where did we stop, what have we verified and what is next?`）；没有团队时，直接提出恢复问题。
- **请求调度器：** 在启用自动模式的 `orchestrator-hosted` 安装上，接入调度器会直接将角色提示词和恢复请求中继到已登记的角色聊天。

---

## 测试与验证

项目包含针对技能、YAML frontmatter、模板和规范结构的自动完整性测试：

```bash
# Standard single-process test discovery:
python -m unittest discover -s tests -p "test_*.py" -v

# Fast parallel execution across all available CPU cores:
python tests/run_parallel.py

# Distribution acceptance battery: mirrors the distribution content into a scratch
# directory outside the repository and runs the full test battery inside the mirror:
python scripts/dist_battery.py
```

测试零外部依赖，可在任何带 Python 3.10+ 的平台上运行。

---

## 文档与研究

- [架构决策记录与路线图（ADR）](docs/decisions_and_roadmap.md)
- [规范架构决策与经验教训（EN）](docs/decisions_and_roadmap.en.md)
- [框架哲学与愿景](docs/framework_philosophy_and_vision.md)
- [技能实证测试报告（Tests 1–6）](docs/test_report_alpha_skill.md)
- [编排团队实证报告](docs/test_report_orchestration_team.md)
- [临时规则校准](docs/temporary_overrides.md)

---

## 贡献指南

Meta-Project 正在积极开发中，我们非常欢迎社区贡献！我们特别需要以下方面的帮助：
- **真实场景压力测试：** 在多样化技术栈（Rust、Go、Node.js、C/C++、移动端、微服务）上测试 `init-meta-project` 和智能体团队，并分享您的发现。
- **边界情况与不变量：** 帮助识别边界泄漏、模型漂移模式或架构摩擦点，以丰富 `observations.md` 和默认边界模板。
- **工具与集成：** 扩展零依赖 CLI 工具（`check_boundaries.py`、`compact_memory.py`、`sync_templates.py`），或为其他环境贡献智能体适配器模板。
- **文档与本地化：** 改进指南、双语奇偶性或添加新的使用示例。

提交 Pull Request 前请审阅 [CONTRIBUTING.md](CONTRIBUTING.md)。

所有版本变更都记录在 [CHANGELOG.md](CHANGELOG.md)。

**版本策略：** `1.0.0-alpha.*` — 任何时候都允许破坏性变更（前契约阶段）。`1.0.0-beta.*` — beta 线内的向后兼容是声明的目标；破坏性变更仅在升级次系列时落地（`1.0.0-beta.N` → `1.1.0-alpha.1`，绝不作为 `1.0.0-beta.*` 内的补丁/预发布升级），每次附带迁移说明。`>=1.0.0` — 严格 SemVer。

---

## 支持项目

如果 Meta-Project 对您有帮助，您可以支持它的开发：
- **[Boosty](https://boosty.to/oovlvoo)**
- **加密货币：** USDT，TON 网络（仅限 USDT 且仅限此网络，否则资金将丢失）：
  ```text
  UQDASKlEmcoPuBr5-u5jSjLdXWfCiSfARjPc_wWW0qLbSreC
  ```

---

## 许可证

依据 [MIT](LICENSE) 许可证分发。
