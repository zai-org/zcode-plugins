# ZCode Skills 与 Commands 参考

<!-- 改编自 Anthropic 的 claude-code-setup（Apache-2.0），为 ZCode 重写 -->

两者都是 Markdown 文件，差别在触发方式：**Skill** 由模型按 description 自动触发，也可手输名字；**Command** 是用户在输入框敲 `/名字` 才跑的固定流程。ZCode 的 skill frontmatter 没有"禁止模型调用"的开关——带 description 的 skill 模型都能自动触发，所以只该由用户发起的流程（部署、提交、发消息这类有副作用的）做成 Command。

## Skill

`<目录>/SKILL.md`，frontmatter 是扁平的 `key: value`：

```markdown
---
name: gen-test
description: 为指定源码文件生成单元测试时使用。读取项目的测试框架与既有用例风格，生成同目录下的测试文件。
---

# 生成测试

（流程、模板、检查清单）
```

| 项 | 规则 |
|---|---|
| 识别键 | `name`、`description`、`when_to_use`、`license`、`metadata`；其他键被忽略 |
| 必填 | `name`、`description` 缺一即不加载；`description` ≤ 1024 字符 |
| 触发 | 模型看到的是 `name` + `description` 前 ~250 字符——触发条件写在 description 开头 |
| 位置 | 项目级 `<repo>/.zcode/skills/`、`<repo>/.agents/skills/`；用户级 `~/.zcode/skills/`、`~/.agents/skills/` |
| 优先级 | 用户级 > 项目级 > 插件；同级别 `.zcode` > `.agents`；同名只加载优先级最高的那个 |
| 调用 | 按 `name` 或 `plugin:skill`，不带前导 `/` |
| 附带文件 | 同目录可放 `references/`、`scripts/`、模板，按需读取 |
| 创建工具 | 官方 `skill-creator` 插件 |

放哪里：只在这个仓库用 → `<repo>/.zcode/skills/`，随仓库共享给团队；个人跨项目用 → `~/.agents/skills/`（其他读这个目录的 agent 也能用）。

## Command

`<目录>/<名字>.md`，**文件名就是命令名**：

```markdown
---
description: 按清单检查当前分支的改动，输出 PR 前必须处理的问题
argument-hint: [base=main]
allowed-tools: Read, Bash
---

# PR 前检查

对比基准分支：$1（缺省 main）
（流程）
```

| 项 | 规则 |
|---|---|
| 名字 | `^[a-z0-9][a-z0-9_:-]{0,63}$`；子目录 `review/code.md` → `/review:code` |
| frontmatter | `description`、`argument-hint`、`allowed-tools`、`model`、`skills`、`disable-noninteractive`，全部单行、连字符 |
| 必填 | `description` 或非空正文至少有一样 |
| 参数 | `$ARGUMENTS` 全部参数；`$1`、`$2` 位置参数 |
| 位置 | 与 skill 同一套目录：`~/.zcode/commands/`、`~/.agents/commands/`、`<repo>/.zcode/commands/`、`<repo>/.agents/commands/` |
| 优先级 | 同名命令先到先得：用户级 > 项目级 > 插件 |
| 保留名 | 与内置命令（含 `compress`）同名的会被 `/` 菜单过滤，换个名字 |

## 信号 → Skill / Command

市场里现成的 skill 插件（`claude-plugins-official`，ZCode 可直接装）：`feature-dev`（功能规划）、`frontend-design`（前端设计）、`commit-commands`（提交规范）、`hookify`（用自然语言写自动化规则）、`plugin-dev`（写插件）。先查用户是否已装，再决定推荐安装还是启用。

| 画像信号 | 建议新建 | 类型 | 名字 |
|---|---|---|---|
| API 路由（controller、router） | 生成 OpenAPI 文档 | Skill | `api-doc` |
| 数据库 migrations 目录 | 带校验的迁移脚本 | Command | `/create-migration` |
| 测试套件 | 按既有风格生成测试 | Skill + Command | `gen-test` / `/gen-test` |
| 组件库、`components/` | 按模板新建组件 | Command | `/new-component` |
| PR 流程（CONTRIBUTING、PR 模板） | PR 前检查清单 | Command | `/pr-check` |
| 有 release / tag 规范 | 从 git 历史生成发布说明 | Command | `/release-notes` |
| 项目约定、目录规则 | 写进 AGENTS.md | AGENTS.md | `/init` |
| 新人上手成本高 | 环境检查 + 启动指引 | Command | `/setup-dev` |
