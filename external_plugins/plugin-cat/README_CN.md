# 插件猫（plugin-cat）

[English](./README.md)

插件猫是项目开工前的“能力检查”插件：在 agent 开始执行项目计划之前，识别缺少哪些能力、对照已安装插件找出缺口，并从跨市场目录快照中最多推荐 3 个最匹配的插件——每个都给出推荐理由、安装提示、前提条件、费用说明和来源可信度。

> 诚实标注：除非存在已完成的实测对比卡，否则推荐仅基于目录信息和来源可信度。没有实测结果的推荐一律标注 **“未实测”**，绝不称为“最优质”“最专业”。本版本附带 7 张对比卡，全部为待实测状态，不包含任何编造的评分或结论。

## 组件

| 组件 | 路径 | 作用 |
|---|---|---|
| 技能 | `skills/plugin-cat/SKILL.md` | 主流程：调用本地匹配脚本，把 JSON 结果整理成简洁的推荐卡 |
| 命令 | `commands/find-plugin.md` | 手动触发：`/find-plugin <项目或计划描述>` |
| 钩子 | `hooks/hooks.json` → `hooks/trigger-hook.mjs` | `UserPromptSubmit`：当用户像是在描述项目或计划时，注入一条简短提醒，引导主模型先做能力检查 |
| 匹配脚本 | `scripts/plugin-cat.mjs`、`scripts/lib/` | 零依赖 Node.js CLI：`match --plan "..." --host zcode --json` |
| 兜底参考 | `references/catalog.md`、`references/matching-rules.md` | 仅在 Node.js 不可用或脚本失败时使用 |
| 内置数据 | `data/taxonomy.json`、`data/plugins.json`、`data/cards.json` | 宿主列表、35 个能力标签、102 个插件条目、7 张待实测对比卡（快照） |

## 支持的宿主

`zcode` · `claude-code` · `trae` · `deepseek-dsh`（DeepSeek Harness）。DeepSeek 消费端 App 没有插件位，因此不在覆盖范围内。

## 网络访问、依赖与副作用

本插件在运行时**完全离线、只读**：

- **网络访问：无。** 匹配脚本只读取随插件打包的 JSON 文件；没有遥测、统计或上传行为。
- **模型 / API / 服务依赖：无。** 只使用宿主自身的模型。推荐环境带 Node.js ≥ 18 以运行 `scripts/plugin-cat.mjs`；若 `node` 不可用，技能会退回读取 `references/catalog.md` 由模型匹配（精度会下降）。
- **文件写入：插件自身不写任何文件。** 钩子从 stdin 读取一条 JSON 事件，最多向 stdout 输出一条 JSON；脚本只读内置数据并向 stdout 打印。安装目录由 ZCode 自行管理。
- **命令执行：** 钩子会本地启动 `node <插件根目录>/hooks/trigger-hook.mjs`（超时 3 秒）；技能会要求 agent 运行 `node <插件根目录>/scripts/plugin-cat.mjs match ...`（本地只读）。不下载、不安装依赖、不执行任意 shell 命令。
- **钩子：** 只有一个 `UserPromptSubmit` 钩子。每条用户消息都会启动该本地脚本；除非消息长度 ≥ 12 且包含“项目 / 计划 / 做一个 / 游戏 / 网站”等项目类信号词、且没有提到 `plugin-cat` / `找插件`，否则脚本静默退出、不输出任何内容。命中时注入一条简短提醒，请主模型先调用 `plugin-cat` 技能（已检查过或不需要插件时可忽略）。钩子不记录、不保存用户输入。
- **MCP 服务：无。**
- **权限：** 不需要特殊权限、凭证或环境变量；除自身内置数据外不读取用户文件。

## 数据来源与时效

内置目录是 **2027-01-01** 构建的快照：

| 来源 | 条目数 | 说明 |
|---|---|---|
| ZCode 官方插件市场（`zcode-plugins-official`） | 82 | 名称、版本、中文说明来自公开的市场清单；能力标签与前提条件由作者人工映射 |
| 公开的 Claude Code 插件/技能（claude.com 市场热榜快照 2026-11-10；`anthropics/skills`） | 15 | 安装量为第三方快照数字，不是实时数据；多数可信度保守标为 `community` |
| Trae / DeepSeek Harness 通用 MCP（filesystem、playwright、context7、github、sequential-thinking） | 5 | `host_verified: false`——宿主内是否可用、如何配置尚未核实 |

目录信息可能**过时**；费用、权限、前提条件和安装方式请以目标宿主市场的实时页面为准。本插件只是选型辅助，不构成安全审计或背书。附带的 7 张对比卡均为待实测状态，本版本不包含任何实测分数或“已验证”结论。

## 隐私

插件不发送、不保存用户输入（包括计划和提示词）或任何个人数据。所有匹配都在本地对内置文件完成，不访问任何第三方服务。

## 第三方材料与许可证

- 插件代码、技能、命令、钩子与内置数据：**MIT License**。
- 插件名称、描述与市场元数据来自各插件/市场的公开列表，权利归各自所有者；仅用于识别与比较。不包含任何第三方代码、二进制、字体或图片素材。
- “ZCode”“Claude Code”“Trae”“DeepSeek”仅用于说明宿主兼容性，不代表关联或背书。

## 安装与使用

- 通过 ZCode 官方插件市场（收录后）或本地插件市场安装。
- 启用后请**新建一个会话**（插件钩子与技能在会话启动时加载）。
- 试用：输入 `/find-plugin 我想做一个 2D 小游戏，有画面、有音效`，或直接描述项目计划。若自动提醒未触发，`/find-plugin` 和在输入框里选择 `plugin-cat` 技能仍然可用。
- 如需项目级规则，可在 `AGENTS.md` 追加：

  ```markdown
  ## 插件猫
  用户给出项目计划或需求后、开始执行前，先调用 plugin-cat 技能做一次能力检查；只在确实缺少能力时推荐插件。
  ```

## 文件结构

```text
plugin-cat/
├── .zcode-plugin/plugin.json
├── skills/plugin-cat/SKILL.md
├── commands/find-plugin.md
├── hooks/hooks.json
├── hooks/trigger-hook.mjs
├── scripts/plugin-cat.mjs
├── scripts/lib/{catalog.js,recommender.js}
├── data/{taxonomy.json,plugins.json,cards.json}
├── references/{catalog.md,matching-rules.md}
├── README.md
└── README_CN.md
```

## 许可证

MIT
