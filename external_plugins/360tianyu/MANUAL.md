# 三六零天御 ZCode 标准使用手册

本手册说明如何在 ZCode 中使用三六零天御插件和 Skill，完成应用加固、安全检测、已有任务查询及 AI 解读。输入 `/360tianyu:help` 可在对话中查看使用说明；只想了解首次操作步骤时，使用 `/360tianyu:quickstart` 或阅读 [快速入门](QUICKSTART.md)。返回 [插件说明](README_CN.md)。

## 目录

- [功能与适用范围](#功能与适用范围)
- [安装与启用](#安装与启用)
- [命令选择](#命令选择)
- [主入口与回复格式](#主入口与回复格式)
- [输入与选项](#输入与选项)
- [环境与凭证配置](#环境与凭证配置)
- [工作目录与文件](#工作目录与文件)
- [业务操作](#业务操作)
- [结果与报告](#结果与报告)
- [中断与任务恢复](#中断与任务恢复)
- [常见问题](#常见问题)
- [资料索引](#资料索引)

## 功能与适用范围

插件将业务命令、[360TianYu Skill](skills/360tianyu/SKILL.md)、参考资料及报告模板安装到 ZCode。Skill 是 Agent 按业务读取的操作说明；命令是用户快速进入某项功能的入口。业务实际由当前会话可用、已获授权的工具执行，插件没有独立 HTTP 执行服务。

| 功能 | 支持范围与说明 |
| --- | --- |
| 应用加固 | 支持 Android、鸿蒙、iOS、H5、Java。按 [加固参数核对](skills/360tianyu/references/hardening/parameter-review.md) 确认官网当前支持的子类型和选项。 |
| 安全检测 | Android APK／AAB／SDK、iOS IPA／Framework；检测项目以实际产品、套餐、规则和返回证据为准，详见 [检测索引](skills/360tianyu/references/detection/index.md)。 |
| 已有任务处理 | 查询进度、任务详情、检测风险项，获取加固产物或平台检测报告内容。 |
| AI 解读 | 对已有检测任务创建或继续解读，并把解读结果合并到该任务的报告。 |

阅读说明可以离线完成。真实业务需要可用的执行工具、网络、相应凭证和产品权限；上传应用、创建加固／检测／AI 解读任务可能收费或消耗已购额度。安装、启用和查看帮助本身不会创建业务任务。

## 安装与启用

1. 准备插件提供方交付的本地市场目录，或其实际提供的市场地址。本地市场目录应包含 `marketplace.json` 和插件文件；不能把单个命令文件当作完整插件安装。
2. 在 ZCode「插件市场 → 新增」中添加该目录的绝对路径或提供方给出的市场地址，再安装并启用 `360tianyu`。
3. 打开新会话，输入 `/360tianyu:help` 查看手册，或 `/360tianyu:quickstart` 查看首次使用步骤。未发现命令时，检查当前会话所用配置中的插件安装及启用状态。
4. 更新插件后，刷新对应市场并安装新版本，再在新会话核对命令。CLI 与桌面客户端验收应使用同一应用配置。

安装操作由用户完成。`help` 和 `quickstart` 只读取随包文档并展示指导，不代为安装、检查凭证或执行业务。

## 命令选择

命令的完整前缀为 `/360tianyu:`。参数使用自然语言，默认不要求固定的命令行选项。

| 命令 | 用途 | 需要提供的信息 |
| --- | --- | --- |
| [`/360tianyu:help`](commands/help.md) | 标准使用手册或指定主题说明 | 可不填，或填写 `jiagu`、凭证配置、任务恢复等主题 |
| [`/360tianyu:quickstart`](commands/quickstart.md) | 简短入门步骤和示例 | 可不填，或填写 APK 加固、检测、查询已有任务等目标 |
| [`/360tianyu:setup`](commands/setup.md) | 工作目录、工具与凭证配置指导及就绪检查 | 业务分类；系统或执行位置未知时补充 |
| [`/360tianyu:jiagu`](commands/jiagu.md) | 应用加固、进度、产物与报告 | 输入路径、平台／子类型、加固选项；恢复时提供 taskId |
| [`/360tianyu:scan`](commands/scan.md) | 安全检测、结果与报告 | 输入路径、平台／子类型、检测目标；恢复时提供 taskId |
| [`/360tianyu:status`](commands/status.md) | 已有加固、检测或 AI 解读任务状态 | 业务分类、平台、taskId；AI 还需 analysisId |
| [`/360tianyu:details`](commands/details.md) | 已有加固详情、检测全量详情或仅风险项 | 业务分类、平台、taskId 与查询范围 |
| [`/360tianyu:download`](commands/download.md) | 已有加固产物或平台检测报告内容 | 业务分类、平台、taskId；加固还需子类型，检测可指定报告格式 |
| [`/360tianyu:ai-analysis`](commands/ai-analysis.md) | 创建或继续已有检测任务的 AI 解读 | 检测平台、taskId、解读目标；恢复时提供 analysisId |
| [`/360tianyu:run`](commands/run.md) | 通用业务入口与组合流程 | 业务目标、输入、步骤顺序和所需选项 |

`help`、`quickstart` 提供指导，`setup` 处理配置与检查。`status`、`details`、`download` 只处理已有任务。新任务仅在用户提出相应业务请求、必要输入齐备且授权覆盖资源消耗时创建。详细范围见 [命令指南](COMMANDS.md)。

## 主入口与回复格式

在 `/` 菜单选择本 Skill（通常称 `/360tianyu`）而没有附需求时，展示固定的功能介绍、十个子命令、示例和下一步；`/360tianyu:run` 空请求展示相同内容，不检查环境或创建任务。

有具体需求时，最终回复按“当前事项 → 结果／状态 → 下一步 → 子命令提示”组织，末尾固定包含 `/360tianyu:help` 和 `/360tianyu:quickstart`，再按需要推荐一个相关入口。业务结果与状态仍以实际证据为准。规则见 [统一回复与子命令提示](OUTPUT.md)；完整任务报告继续使用对应固定模板。

## 输入与选项

执行新业务时，说明需要处理的文件路径、平台或文件子类型、业务目标与必要选项。相对路径必须能在当前工作区中明确定位；不确定时提供绝对路径。Agent 复用已有信息，只补问缺项，不根据示例猜测真实输入或替用户选择未明确的加固选项。

查询时，`taskId` 是加固或检测任务标识；`analysisId` 是某次 AI 解读的标识。它们不能互相替代，也不是上传 token。以下 `<taskId>`、`<analysisId>` 是占位符，使用前替换为真实标识；`release.apk` 是示例文件名，须替换为实际输入。

```text
/360tianyu:help jiagu
/360tianyu:help 凭证配置
/360tianyu:quickstart 应用检测
/360tianyu:jiagu 加固工作区中的 release.apk，先核对所需加固选项
/360tianyu:scan 检测工作区中的 release.apk，整理安全检测结果
/360tianyu:details 查看 Android 检测任务 <taskId>，只列风险项
/360tianyu:ai-analysis 继续查询 Android 检测任务 <taskId> 的解读 <analysisId>
```

新加固选参数前先 [核对官网功能](skills/360tianyu/references/hardening/parameter-review.md) 并告知变化。已选功能有变动时，由用户决定如何处理。天御 OpenAPI 暂不提供隐私合规业务。需要组合“加固后检测”等步骤时，使用 `run` 并明确检测原包还是加固后的包，以及步骤顺序。

## 环境与凭证配置

使用 `/360tianyu:setup` 说明要开展的业务。Agent 核对实际执行位置、工具和工作目录；本机、SSH、WSL 或容器应以实际发送业务请求的环境为准。

| 业务 | 在本机配置的变量名 |
| --- | --- |
| 加固 | `TIANYU_JIAGU_API_ID`、`TIANYU_JIAGU_API_KEY` |
| 检测及检测结果 AI 解读 | `TIANYU_SCAN_API_ID`、`TIANYU_SCAN_API_KEY` |

按本次业务选择表中的配置项。产品调用权限以对应 API 的实际响应为准。API_ID、API_KEY 的实际值由用户在本机填写，不发送到聊天、附件或 Agent 工具参数中，不写入报告或项目文件。

- 免重启临时方式：按 [临时配置指导](TEMPORARY-CREDENTIALS.md)，使用已有 Shell／PowerShell 工具在独立本机终端私密输入。当前用户的受限临时引用一小时有效，供本次业务进程读取，不强制 Python；工具与权限须可用，任务结束后清理。
- Windows 常规方式：按 [本机配置步骤](skills/360tianyu/references/credential-setup/windows.md) 设置当前用户环境变量，完整退出并重启 ZCode，再打开新会话。
- macOS／Linux 常规方式：按 [本机配置步骤](skills/360tianyu/references/credential-setup/macos-linux.md)，隐藏输入并启动真正的新 ZCode 进程；实际路径与启动方式由 Agent 先核实。
- 远程或隔离执行：按 [远程配置边界](skills/360tianyu/references/credentials.md#远程与隔离环境) 配置实际执行环境，不假定本机变量会自动传入。

用户只回复“已配置”；临时方式另外提供工具返回的引用目录，不发送其中内容。由实际业务命令工具检查所选来源，只返回状态及临时方式的到期信息。临时方式不改变已经运行的 ZCode 环境，也不在另一个终端设置变量后就假定当前客户端可用。可读取不代表鉴权、平台密钥有效期或套餐已验证，不为测试配置上传或创建任务。详细步骤和条件见 [ZCode 配置步骤](ZCODE.md#本插件的配置步骤)。

## 工作目录与文件

执行前告知 Agent 是否有专用业务工作目录；已经明确设置时直接复用。仅在没有专用目录且用户同意后，才使用当前项目中的 `.tianyu`。查看帮助或快速入门不会创建该目录。

原始应用包保持只读。加固产物和任务报告默认保存在已确认工作目录的 `output/`，其他输出位置需要明确指定并授权。必要辅助脚本和下载中间文件集中放在本次任务的临时目录，脚本复用，任务结束后清理不再需要的文件。因此，业务执行期间出现临时脚本可以是正常现象，但不应在输入文件旁为每次查询不断新增脚本。

Windows 的 PowerShell 探测与 cmd 切换、权限和文件边界遵循 [执行环境约定](skills/360tianyu/references/execution-environment.md)。默认使用普通权限，执行失败不自动触发提权。

## 业务操作

### 加固

使用 `jiagu` 提供输入与选项。新加固依次核对官网并确定选项、准备输入、上传、启动、查询进度、下载产物、验证并交付。已有 taskId 时恢复对应步骤。产物下载完成与后续签名、安装、运行验证分别说明，不因下载成功就标记运行通过。各平台要求见 [加固索引](skills/360tianyu/references/hardening/index.md)。

### 检测

使用 `scan` 提供输入与检测目标。流程为准备输入、上传、启动、查询进度、取得结果并整理报告。根据需求选择全量详情、仅风险项或平台报告内容；保留证据、原始风险等级和实际覆盖范围。没有结果或证据的项目不能标为通过。流程和字段说明见 [检测索引](skills/360tianyu/references/detection/index.md)。

### AI 解读

使用 `ai-analysis` 指定已有检测任务，明确解读目标。创建后保存真实 analysisId，并继续查询状态与结果；已有 analysisId 时直接恢复。用户只要求查询时，不为获得标识创建新解读。普通结果说明不自动启动 AI 任务；解读内容并入所属检测报告。流程见 [AI 解读](skills/360tianyu/references/detection/ai.md)。

## 结果与报告

每个加固／检测任务只交付一份完整报告，包含目录、概要、任务信息、按固定步骤记录的过程、结果与验证、后续动作。参数、功能状态、恢复信息和 AI 解读均纳入所属任务的同一报告。使用对应的 [加固模板](skills/360tianyu/assets/report-templates/hardening.md) 或 [检测模板](skills/360tianyu/assets/report-templates/detection.md)；未知、未执行和不适用项如实说明。

报告默认采用 Markdown，或使用用户指定的最终格式。平台检测报告按需下载到任务临时目录，将约定范围内的完整内容合并到唯一任务报告后清理中间文件；不额外交付第二份长期检测报告。若工具无法读取、合并或转换所需内容，应明确说明未完成。

报告过程时间统一为 `yyyy-mm-dd HH:MM:SS` 并注明时区，缺失历史时间不编造。报告不包含实际 ID／KEY、token、签名原文、具体调用接口或请求地址。交付时说明产物／报告路径、任务标识、状态与验证情况；加固产物单独保存。详细规则见 [单份任务报告规范](skills/360tianyu/references/task-report.md)。

## 中断与任务恢复

保留已有任务报告，其中记录 taskId；检测报告还记录已取得的 analysisId。恢复时提供业务分类、平台、真实标识和已有报告位置，沿用同一报告，不重新提交应用。

```text
/360tianyu:status 查询 Android 加固任务 <taskId> 的当前状态
/360tianyu:download 下载 Android APK 加固任务 <taskId> 的产物
/360tianyu:status 查询 Android 检测任务 <taskId> 的 AI 解读 <analysisId> 的状态
/360tianyu:ai-analysis 继续获取 Android 检测任务 <taskId> 的解读 <analysisId>
```

默认查询当前状态；要求等待时遵守有限轮询规则，达到上限返回最新状态和继续方法。停止本地等待不等于取消远程任务，也不保证会话结束后继续监控。上传或启动超时不能证明任务未被受理；提交结果不明时先核查，不自动重复创建。完整要求见 [恢复规则](skills/360tianyu/references/workflows.md#有限轮询与恢复)。

## 常见问题

| 情况 | 处理方法 |
| --- | --- |
| 找不到 `help` 或 `quickstart` | 检查是否安装并启用了包含这两个命令的版本；刷新市场、更新插件后打开新会话。核对当前配置，避免把另一个 CLI 配置的安装结果当作桌面结果。 |
| 不知道先用哪个命令 | 首次了解使用 `quickstart`；完整说明使用 `help`；准备实际执行时使用 `setup` 和对应业务命令。 |
| 配置了凭证仍提示未配置 | 环境方式核对新进程继承；临时方式核对引用、同一用户、分类、权限与有效期。用 `setup` 在同一业务工具中检查，不粘贴实际值。 |
| 想配置凭证但暂时不能重启 | 使用 `setup` 选择 [免重启临时方式](TEMPORARY-CREDENTIALS.md)。Shell／PowerShell 须已可用且获准；受限时说明实际可行的常规路径，不要求安装 Python。 |
| 临时凭证到期或任务已完成 | 到期后拒用，检查或调用时清理；任务结束立即用工具 `clear` 清理。不声称后台到点必定删除。恢复原任务前重新私密配置，沿用原 taskId／analysisId。 |
| 项目中出现 `.tianyu` 或临时脚本 | 核对是否已确认该工作目录。必要脚本应集中复用，永久交付为业务产物及每个任务唯一报告；详见工作目录一节。 |
| 任务一直处理中 | 使用真实标识查询状态，达到等待上限后保留报告并稍后恢复。AI 的 `100508` 表示已提交／处理中，不应因此重建解读。 |
| 提交超时但没有 taskId | 保留“提交结果不明”，通过可信平台记录核查；不自动重新提交，也不虚构任务列表接口。 |
| 要查看风险，不需要 AI 服务 | 使用 `details` 并说明“仅风险项”；不会创建 AI 解读任务。 |
| 下载完成是否代表业务通过 | 下载、产物验证、签名、安装、运行和检测结论分别判断；以实际证据为准。 |
| 鉴权、参数或额度错误 | 根据脱敏错误和 [错误码表](skills/360tianyu/references/errors.md) 修正，不循环重试；只提供必要的非敏感诊断信息。 |

## 资料索引

- [快速入门](QUICKSTART.md)：首次使用步骤。
- [命令指南](COMMANDS.md)：全部入口、参数示例及执行范围。
- [ZCode 接入说明](ZCODE.md)：配置、工具、权限和恢复约定。
- [免重启临时配置](TEMPORARY-CREDENTIALS.md)：系统条件、私密输入、引用、有效期与清理。
- [统一回复与子命令提示](OUTPUT.md)：固定欢迎内容与对话回复顺序。
- [Skill 入口](skills/360tianyu/SKILL.md)与 [业务资料总索引](skills/360tianyu/references/index.md)：平台参数、响应字段、错误码、示例及官方来源。
