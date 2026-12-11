# ZCode 嘉立创 EDA 专业版插件

[English](README.md)

为 **嘉立创 EDA 专业版 / EasyEDA Pro** 提供原理图审查、可编辑工程生成和图元格式查询。安装后有四个斜杠命令、三个技能；它与仓库里已有的 KiCad 插件独立安装、互不改动。

## 使用入口

| 命令 | 产出 | 是否需要桌面客户端 |
| --- | --- | --- |
| `/easyeda-doctor` | 只读检测专业版 CLI 的发行版、路径和版本 | 不需要 |
| `/easyeda-review <路径.enet>` | 审查导出的 JLCEDA 网表，输出 HTML 报告 | 不需要 |
| `/easyeda-review <路径.eprj3>` | 经专业版 CLI 打开本地工程并审查原理图 | 需要专业版 v4.1.70+ |
| `/easyeda-project <电路需求>` | 创建可编辑 `.eprj3` 工程并检查 | 离线生成可不装；原生复核需要 |
| `/easyeda-format <类型或记录>` | 查询图元字段，用随包 Schema 校验生成的记录 | 不需要 |

例如：「审查这份 JLCEDA `.enet`，解释 P0/P1 问题，并说明未覆盖范围。」或「在嘉立创 EDA 专业版里生成 NE555 原理图和布线 PCB，展示网表、DRC 结果；若装有客户端，再完成原生复核。」

审查引擎支持确定性规则和逐包 AI 审查，报告记录覆盖率与被省略的发现。工程引擎从真实引脚、焊盘几何出发，显式写入原理图与 PCB 几何，产出 ERC、网表比对及本地 DRC。格式工具包含 2026 年 11 月的 Schema 快照和免安装校验器；通过 Schema 不等于已在原生客户端导入成功。仅凭本地检查不能宣称可投产。

对生成工程做原生复核时，先用已安装客户端的 `format validate --file` 分别检查 `.esch2` 和 `.epcb2`；复制生成的工程，再对副本运行 `node "${ZCODE_PLUGIN_ROOT}/vendor/project/scripts/eda.js" run --dir <工程副本目录> --file "${ZCODE_PLUGIN_ROOT}/scripts/native-sync.js" --cli <检测到的CLI>`，把原理图变更导入副本的 PCB。重新打开副本，核查原生 PCB DRC、原理图网表及可见布局。离线结果与原生结果应分别记录；完整步骤见 `easyeda-project` 技能。同步会修改工程副本，需要 v4.1.94+ 的桌面 CLI；已在 v4.1.126 验证。

## 依赖与边界

- 随包脚本需 Node.js 18+；macOS/Linux 的检测脚本需 Bash，Windows 有 PowerShell 检测脚本。
- 离线 `quick` 审查和工程生成不需要模型或云端 API；可选的 `standard`/`strict` 审查会让已配置的 ZCode 模型分析证据包，因此会使用该模型服务的网络连接。
- 经 CLI 审查工程需要已安装 **嘉立创 EDA 专业版 / EasyEDA Pro** v4.1.70+。导出的 `.enet` 可离线审查；使用随包库可离线生成工程，客户端原生检查与导出仍需安装客户端。
- 检测不会安装或启动客户端。CLI 审查会打开并关闭自己创建的编辑器会话；新版客户端打开旧 `.eprj3` 可能升级其格式，需保留原件时应先复制工程。
- 报告和新工程写入当前工作区的新目录。除用户明确要求编辑外，技能把输入工程保持只读。插件不注册 Hook、后台进程、遥测或网络请求；用户启动相应工作流时，随包引擎才可能调用已安装的客户端。
- 附件的 3D 光追示例缺少其 README 所列贴图，故未入包。从网表生成 epro2 原理图的通用脚本也有价值，但附件没有再分发许可证，暂未公开发布到此插件。数千篇固定 API 页面未入包；优先通过当前客户端的 `doc api` 查询匹配版本的资料。

脚本位于 `vendor/cli/scripts/`、`vendor/review/scripts/`、`vendor/project/scripts/` 和 `vendor/format/`。详细参数看各引擎随包的 `SKILL.md`；准确来源、提交和许可证见 [PROVENANCE.md](PROVENANCE.md)。上游仓库：[CLI](https://github.com/easyeda/easyeda-cli-skill)、[原理图审查](https://github.com/easyeda/easyeda-schematic-review-skill)、[工程生成](https://github.com/easyeda/easyeda-eprj3-skill)、[格式技能](https://github.com/easyeda/easyeda-format-skill)。

「嘉立创 EDA」用于说明兼容对象；本插件独立打包，不代表嘉立创或 EasyEDA 官方背书。
