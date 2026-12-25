# 360TianYu ZCode 插件

[English](README.md)

在 ZCode 中使用三六零天御完成应用加固、安全检测、任务查询、产物和报告获取、风险项查询及 AI 解读。插件版本为 `0.1.19`，分类为 `developer-tools`。

## 目录

- [使用](#使用)
- [手册与快速入门](#手册与快速入门)
- [统一回复与命令提示](#统一回复与命令提示)
- [凭证配置](#凭证配置)
- [依赖、权限与副作用](#依赖权限与副作用)
- [离线内容与更新](#离线内容与更新)
- [来源与验证](#来源与验证)

## 使用

从项目提供的本地市场安装并启用 `360tianyu` 后，直接说明业务需求，或使用命令：

```text
/360tianyu:help
/360tianyu:quickstart APK 加固
/360tianyu:setup 配置 Android 加固环境
/360tianyu:jiagu 使用三六零天御加固工作区中的 release.apk
/360tianyu:scan 检测工作区中的 release.apk，整理安全检测结果
/360tianyu:status 查询 Android 检测任务 <taskId> 的进度
/360tianyu:details 查看 Android 检测任务 <taskId> 的风险项
/360tianyu:download 下载 Android APK 加固任务 <taskId> 的产物
/360tianyu:ai-analysis 解读 Android 检测任务 <taskId> 的风险
```

查询时提供真实任务 ID，替换示例中的占位符；执行新任务时提供明确的文件和必要选项。命令将请求传入 `360tianyu` Skill，并按业务索引加载所需接口。命令格式是自然语言请求，不是固定的命令行参数协议。

| 命令 | 用途 |
| --- | --- |
| [`/360tianyu:help`](commands/help.md) | 标准使用手册或指定主题、命令的说明 |
| [`/360tianyu:quickstart`](commands/quickstart.md) | 首次使用步骤和按业务提供的命令示例 |
| [`/360tianyu:run`](commands/run.md) | 通用入口，按需求选择业务、咨询或组合已授权流程 |
| [`/360tianyu:setup`](commands/setup.md) | 工作目录、工具环境、凭证配置指导和就绪检查，不创建业务任务 |
| [`/360tianyu:jiagu`](commands/jiagu.md) | 应用加固、进度跟踪、产物与报告；已有任务直接恢复 |
| [`/360tianyu:scan`](commands/scan.md) | 安全检测、结果与报告；已有任务直接恢复，范围以实际产品能力为准 |
| [`/360tianyu:status`](commands/status.md) | 查询已有加固、检测或 AI 解读任务状态 |
| [`/360tianyu:details`](commands/details.md) | 查询已有加固任务详情、检测全量详情或仅风险项 |
| [`/360tianyu:download`](commands/download.md) | 获取已有加固产物或平台检测报告内容，遵守单份任务报告规则 |
| [`/360tianyu:ai-analysis`](commands/ai-analysis.md) | 对已有检测任务创建或继续 AI 解读，结果并入所属任务报告 |

`status`、`details`、`download` 不创建任务；查询 AI 状态还需已有 analysisId。新任务须有相应的用户请求、必要输入和资源消耗授权；仅咨询不创建任务。检测后追加 AI 解读等组合需求可使用 `/360tianyu:run`。参数、示例、共同执行要求及恢复方式见 [命令指南](COMMANDS.md)。

- [Skill 入口](skills/360tianyu/SKILL.md)
- [离线目录与索引](skills/360tianyu/references/index.md)
- [ZCode 工具与凭证配置](ZCODE.md)
- [工作目录、命令环境与权限](skills/360tianyu/references/execution-environment.md)
- [单份任务报告与功能状态](skills/360tianyu/references/task-report.md)
- [加固报告模板](skills/360tianyu/assets/report-templates/hardening.md)／[检测报告模板](skills/360tianyu/assets/report-templates/detection.md)

每个加固／检测任务只生成一份有目录和概要的独立完整报告，将任务过程、结果和恢复信息合并其中，不另存参数记录文件。“任务过程”按业务步骤列出操作、参数、功能状态和结果；报告各章节均不记录具体调用接口、请求地址或调用日志，地址类参数保留字段及配置状态，值按规范替换。敏感值脱敏，未知值明确标注。

加固、检测分别使用随包固定模板，同一业务跨平台、子类型及重复任务保持标题、章节、固定步骤、基础字段及表头一致；服务差异填写在相应内容中，未执行或不适用的步骤保留说明。过程时间统一为 `yyyy-mm-dd HH:MM:SS`，精确到秒，并在报告内注明统一时区；历史记录缺少秒级时间时如实标注。报告默认以 Markdown 保存在业务工作目录的 `output/`，或采用用户已指定的最终格式；AI 解读并入所属检测报告。

## 手册与快速入门

输入 `/360tianyu:help` 在对话中查看带目录的标准手册，或输入 `/360tianyu:help jiagu`、`/360tianyu:help 凭证配置` 查看指定主题。输入 `/360tianyu:quickstart` 查看首次使用的五步指导，也可指定目标，例如 `/360tianyu:quickstart 应用检测`。

两个命令只展示说明和示例，不探测环境、读取凭证、创建业务目录或发送业务请求。实际配置检查使用 `setup`，业务使用对应命令。随包文档：[标准使用手册](MANUAL.md)／[快速入门](QUICKSTART.md)。

## 统一回复与命令提示

在 `/` 菜单选择本 Skill（通常称 `/360tianyu`）或使用 `run`，没有业务需求时展示固定的功能、十个子命令、示例和下一步。带请求的回复按“当前事项 → 结果／状态 → 下一步 → 子命令提示”组织，末尾保留 `help`、`quickstart` 和至多一个相关入口。具体格式见 [统一回复规则](OUTPUT.md)，任务报告继续采用对应固定模板。

## 凭证配置

API_ID、API_KEY 的实际值都不发送到聊天中。本插件使用 ZCode 当前会话的命令工具读取进程环境变量，请直接按 [本插件的配置步骤](ZCODE.md#本插件的配置步骤) 操作。没有 MCP 服务或原生凭证表单，不需要进入 MCP 设置或模型 API Key 设置来配置天御业务凭证；官方能力的适用性见 [能力核对](ZCODE.md#官方配置能力核对)。

需要保留当前 ZCode 时，使用 [免重启临时配置](TEMPORARY-CREDENTIALS.md)：由用户在独立终端使用随包 Shell／PowerShell 工具私密输入，生成一小时有效的受限临时引用，只供本次业务进程读取；不强制 Python，结束后清理。已有配置可用时直接复用。

也可按 [Windows](skills/360tianyu/references/credential-setup/windows.md) 或 [macOS／Linux](skills/360tianyu/references/credential-setup/macos-linux.md) 的常规方式操作：Windows 用户变量配置后完整重启；macOS／Linux 隐藏输入后启动新客户端。两种方式都只在实际业务工具中检查，不为验证配置创建任务。临时方式不可用时说明限制并采用可行的常规路径，不绕过策略或安装解释器。

## 依赖、权限与副作用

技能和命令由 ZCode 当前会话中的 Agent 执行；业务文件及 HTTP 请求通过会话已有的工具处理。实际运行需要相应的文件读取／写入、命令或 HTTP 权限，以及有效的三六零天御产品资源和本次业务配置的 APIId／APIKey。产品调用权限以对应 API 的实际响应为准。凭证配置见 [ZCode 接入说明](ZCODE.md)，不要将 ID 或 KEY 的实际值提交到项目或对话中。

执行前先确认专用工作目录；用户没有专用目录且同意后，使用当前项目的 `.tianyu`。辅助脚本集中存放在本次任务的临时目录中并复用；目录边界、Windows 的 PowerShell 探测与 cmd 切换、普通权限默认值及两类权限例外见 [执行环境约定](skills/360tianyu/references/execution-environment.md)。

本插件不包含独立 HTTP 执行服务、MCP server、Hook、UI 面板或额外模型服务，也不声明插件依赖。Python 3.9 及以上版本仅用于文档维护、校验与构建，不是使用指导或临时凭证配置的前提。Shell 临时工具使用 Bash 3.2+ 和系统命令；Windows 临时工具使用允许执行的 PowerShell 与系统加密能力。输入仅由用户在独立本机终端完成，权限、临时存储和清理要求见 [临时配置说明](TEMPORARY-CREDENTIALS.md)。

应用上传和业务调用访问 `https://api.tianyu.360.cn`，会发送用户指定的应用及必要业务参数，可能收费或消耗已购额度；以用户实际配置的部署地址为准。执行工具在已确认的业务工作目录或另行获准的输出位置保存业务产物及每个任务唯一的完整报告。文档更新工具按需访问 `https://jiagu.360.cn` 及文档引用的 `s0–s4.ssl.qhimg.com` 公开资源，并把候选文件写入本次任务的专用临时目录。原始说明图片已随包离线保存。

## 离线内容与更新

随包保留所需的完整参考文档、示例、图片、来源快照和维护脚本，包括 14 个端点、48 条错误码、144 条加固参数和 127 条检测响应字段。日常按索引读取所需的文档。

官方业务文档：[三六零天御 API 中心](https://jiagu.360.cn/#/global/api/center)。检查官方文档变化、重建本地文档的方法见随包提供的 [更新流程](skills/360tianyu/references/updates.md)。安装内容变化时，插件清单和市场条目必须同时升级版本，并重新构建 ZCode 安装包。

## 来源与验证

解压后可根据 `SHA256SUMS` 校验插件文件。在插件根目录运行 `shasum -a 256 -c SHA256SUMS`，或使用 `sha256sum -c SHA256SUMS`。

ZCode 格式依据：[插件开发教程](https://github.com/zai-org/zcode-plugins/blob/0cc58d6aa29644f50af1d7ac2fa4c4eb7ada95d9/docs/PLUGIN_DEVELOPMENT_CN.md)。第三方资料的来源与许可说明见 [NOTICE.md](NOTICE.md)。

在源码目录校验插件结构、安装包、命令名称与 Skill 绑定，以及文档完整性。运行验收应在 ZCode 中检查技能发现、十个命令、凭证读取、请求签名和真实结果；文档校验不能代替业务联调。
