# dsh-quest

把 AI 的长任务变成可验收、可留痕的任务工作流 —— 一个 ZCode 插件，暴露 `dsh-quest-service` MCP 服务和一个使用技能。

## 它做什么

`dsh-quest` 给 AI agent 一条任务执行车道：

- **后台执行**：派发的命令在独立后台进程里跑，不阻塞对话，会话退出任务也还在。
- **任务线（DAG）**：多节点任务线，`after` 串依赖、`when` 做条件分支。
- **机器判据验收**：`success` 判据（日志关键词 / 产物 / 指标）由机器核对，不是模型自述。判定：ok / crashed / timeout / suspect / aborted。
- **门禁**：危险命令和工作区外操作会被拦下，等人工确认。
- **回执与账本**：每个终态都有回执，并写入 append-only 账本（解释器版本 + git HEAD 环境指纹）。
- **本地控制台**：任务线路线图、节点状态 / 判定 / 耗时、日志尾：`http://127.0.0.1:3110/dashboard`。

## 组件

| 组件 | 位置 | 说明 |
| --- | --- | --- |
| MCP 服务 | `.mcp.json` -> `dsh-quest` | `npx -y dsh-quest-service@0.9.7`（stdio），17 个 MCP 工具 |
| 技能 | `skills/dsh-quest/SKILL.md` | 何时用 quest_run / quest_plan，以及 success 判据怎么写 |

## 工具（17 个）

`quest_run`、`quest_plan`、`quest_dispatch`、`quest_status`、`quest_log`、`quest_probe`、`quest_notify`、`quest_cancel`、`quest_spawn`、`quest_tell`、`quest_track`、`quest_specify`、`quest_files`、`quest_lit`、`quest_flip`、`quest_register_main`、`quest_register_role`。

部分工具依赖 DSH（DeepSeek Harness）宿主：没有 DSH 时 `quest_spawn`、`quest_tell` 等会返回明确提示。`quest_lit` 和 `quest_flip` 现在只返回指引文字。

## 依赖与环境要求

- **Node.js >= 20**（`npx` 需要）。
- **网络**：首次运行会从 npm 下载 `dsh-quest-service@0.9.7`（依赖：`@modelcontextprotocol/sdk`、`fzstd`、`zod`）。quest 本身不需要其他网络访问；可选的 webhook 通知只在用户自行配置时使用。
- **本地存储**：`~/.dsh/quests/`（默认数据目录，可用 `QUEST_HOME` 覆盖），存放 plan、账本、日志和配置。
- **本地端口**：`127.0.0.1:3110`（quest 服务 + 控制台）。

## 权限与副作用

- 会以本地进程方式执行派发的命令（在指定的 `cwd` 里）。
- 删除类 / 系统类 / 工作区外的命令会被门禁拦下，等人工确认。
- 不运行模型；只有配置了可选的总结 / 自动修复后端时才会用到模型。

## 用法

启用插件后，对 agent 说，例如：

- “用 quest_run 在后台跑 `python train.py`，success 关键词 `TRAIN_DONE`”
- “用 quest_status 看看现在有哪些任务在跑、哪些失败了”
- “把训练、评估、写报告串成一条任务线（quest_plan）”

或直接调用 MCP 工具：`quest_run`、`quest_plan`、`quest_status`、`quest_log`。

## 源码与许可

- 源码：https://github.com/Amano-Tooko/dsh-quest
- npm：https://www.npmjs.com/package/dsh-quest-service
- License: MIT。本插件包不包含第三方代码。
