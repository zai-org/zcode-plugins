---
name: zcode-automation-recommender
description: 分析当前代码库并推荐适配 ZCode 的自动化配置。用户要自动化推荐、想优化或初始化项目的 ZCode 配置、问该用什么 hook / skill / 命令 / subagent / 插件 / MCP、或新项目接入 ZCode 时使用。只读，输出推荐报告。Also for asks like: recommend automations, set up ZCode for this project, which hooks / skills / MCP servers to add.
---

# ZCode 自动化推荐器

<!-- 改编自 Anthropic 的 claude-code-setup（anthropics/claude-plugins-official，Apache-2.0），为 ZCode 重写 -->

读代码库 → 按信号推荐 ZCode 扩展（Hooks、Skills、Commands、Subagents、Plugins、MCP），每类 1～2 条最高价值的。本 skill 只读：产出是一份报告，落地由用户另行发起。

## 第 1 步：代码库画像

```bash
ls -la package.json pyproject.toml requirements.txt Cargo.toml go.mod pom.xml build.gradle* 2>/dev/null
head -60 package.json 2>/dev/null
ls -la src app lib tests test components pages api internal 2>/dev/null
ls -la .github/workflows .gitlab-ci.yml Dockerfile docker-compose* .env* package-lock.json pnpm-lock.yaml yarn.lock 2>/dev/null
ls -la AGENTS.md .zcode .agents 2>/dev/null
```

再按需 grep：依赖里的框架与 SDK（react / vue / next / express / fastapi / mybatis…）、测试配置（jest / vitest / pytest / junit…）、lint 与格式化配置（eslint / prettier / ruff / checkstyle…）。

画像字段，每项填上或标"无"，本步才算完成：

| 字段 | 看什么 |
|---|---|
| 语言 / 运行时 | pom.xml、package.json、pyproject.toml、go.mod… |
| 前端栈 | React / Vue / Angular / Next / 小程序 |
| 后端栈 | Spring Boot、Express、FastAPI、Django… |
| 数据库 | Prisma、MyBatis / JPA、SQL 文件、migrations 目录 |
| 外部服务 | 支付、云 SDK、消息队列 |
| 测试 | 框架 + 配置文件 + 测试目录 |
| Lint / Format | eslint / prettier / ruff / checkstyle 配置 |
| CI/CD | .github/workflows、.gitlab-ci.yml |
| 敏感文件 | .env*、*.pem、密钥目录 |
| 规模 | 源码文件数（排除 node_modules、build、dist） |
| 已有 ZCode 配置 | AGENTS.md、.zcode/、.agents/ |

## 第 2 步：盘点已有扩展

已存在的东西换一种推荐方式，不再重复推荐。逐项查看，把每个候选记成三栏之一：**已有且启用 / 已有未启用 / 没有**。

| 位置 | 看什么 |
|---|---|
| `<repo>/.zcode/`、`<repo>/.agents/`、`<repo>/AGENTS.md` | 项目级 skill、command、config（mcp、hooks） |
| `~/.agents/skills/`、`~/.zcode/skills/` | 用户级 skill 目录名 |
| `~/.zcode/agents/` | 用户级 subagent |
| `~/.zcode/commands/` | 用户级命令 |
| `~/.zcode/cli/plugins/marketplaces/*/marketplace.json` | 各市场的插件清单；条目带 `cachePath` = 已安装（内置插件也在这里，不进 `installed_plugins.json`） |
| `~/.zcode/cli/plugins/installed_plugins.json` | 用户安装的插件（`plugins[].id`） |
| `~/.zcode/cli/config.json` | `plugins.enabledPlugins`（`false` = 未启用，未列出 = 启用；装了 ≠ 启用了）、`mcp.servers`、`hooks` |

读 `config.json` 时只看键名和布尔值：`enabledPlugins` 的键、`mcp.servers` 的 server 名、`hooks.events` 的事件名。`env` / `headers` 里可能有密钥，不读出值，也不写进报告。

完成标准：第 3 步的每条候选，都能说出它落在三栏里的哪一栏。

## 第 3 步：出推荐

默认每类 1～2 条，与代码库无关的类别整类跳过。用户点名了某一类时只讲这一类，给 3～5 条。

选型原则：

- **先插件、后手配**：能力已被市场插件覆盖的（GitHub、浏览器、文档…），优先推荐插件，再考虑手配 MCP。
- **已有未启用 → 推荐"启用"**，而不是再装一个同类。
- **项目约定进 AGENTS.md**：目录结构、编码规范、命令约定这类常驻内容，正解是 `<repo>/AGENTS.md`，没有就建议 `/init`。
- **信号要具体**：每条"为什么"都引用画像里的一个事实。
- **冷门栈查证**：参考表没覆盖的框架或工具，用 WebSearch 查有没有对应的 ZCode 插件或 MCP，核实后再推荐；推荐具体 MCP 前同样核对包名与地址是否仍有效。

各类的信号对照表与可直接粘贴的配置片段按需读取，只读要推荐的那几类：

| 要推荐的类别 | 读取 |
|---|---|
| Hooks | [references/hooks-patterns.md](references/hooks-patterns.md) |
| Skills、Commands | [references/skills-commands-reference.md](references/skills-commands-reference.md) |
| Subagents | [references/subagent-templates.md](references/subagent-templates.md) |
| Plugins | [references/plugins-reference.md](references/plugins-reference.md) |
| MCP | [references/mcp-servers.md](references/mcp-servers.md) |

## 第 4 步：输出报告

报告语言跟随用户——用户用中文就写中文，用英文就写英文，下面模板里的标题按用户语言改写；标识符保留英文。结论先行：开头列最值得先做的 2～3 条，再按类别展开。

```markdown
## ZCode 自动化配置推荐

**最值得先做的**：
1. <类别 · 名称>——一句话理由
2. <类别 · 名称>——一句话理由

### 代码库画像
- **类型 / 框架**：
- **关键依赖**：
- **测试 / CI**：
- **已有 ZCode 配置**：AGENTS.md 有/无；项目级 skill/命令；已启用的插件

### 基线
AGENTS.md：<有，已覆盖 … / 无，建议 /init 生成项目约定>

### 🔌 MCP Servers
#### <名称>
**为什么**：<画像里的具体信号>
**落地**：<配置文件与字段，或 Settings → MCP>
**现状**：已有 / 已装未启用 / 未装

### 🎯 Skills · ⌨️ Commands · ⚡ Hooks · 🤖 Subagents · 📦 Plugins
（同上结构；与代码库无关的类别整节省略）

---
想看某一类的更多选项，直接说（如"多推荐几个 hook"）。想落地其中某一条，告诉我，我再按对应规范帮你建。
```

## 决策速查

| 信号 | 优先考虑 |
|---|---|
| 改完文件要格式化 / lint / 类型检查 | Hook（PostToolUse） |
| 要拦截敏感文件、锁文件的改动 | Hook（PreToolUse，exit 2） |
| 会话开始要带上项目约定 | Hook（SessionStart 注入 additionalContext）或 AGENTS.md |
| 需要专项审查（安全、性能、UI）且量大 | Subagent |
| 固定流程要带参数反复跑 | Command |
| 可复用的领域知识或模板 | Skill |
| 外部系统集成（Git 平台、数据库、浏览器） | 先插件，后 MCP |
| 项目约定、目录规则 | AGENTS.md |
| 多个 skill 要打包分发 | Plugin |
