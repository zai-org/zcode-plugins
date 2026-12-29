# 三六零天御命令指南

安装并启用插件后，在 ZCode 中输入下列命令，随后用自然语言描述需求。首次使用见 [快速入门](QUICKSTART.md)，完整说明见 [标准使用手册](MANUAL.md)。返回 [插件说明](README_CN.md)；业务资料见 [Skill 入口](skills/360tianyu/SKILL.md)。

## 目录

- [选择命令](#选择命令)
- [参数与示例](#参数与示例)
- [共同执行要求](#共同执行要求)
- [统一回复与子命令提示](#统一回复与子命令提示)
- [恢复与交付](#恢复与交付)

## 选择命令

| 命令 | 业务范围 | 创建任务的条件 |
| --- | --- | --- |
| [/360tianyu:help](commands/help.md) | 展示标准使用手册，或按主题、命令提供说明 | 只提供指导，不创建业务任务 |
| [/360tianyu:quickstart](commands/quickstart.md) | 展示首次使用步骤及所选业务的命令示例 | 只提供指导，不创建业务任务 |
| [/360tianyu:run](commands/run.md) | 通用入口，按需求选择业务或组合已授权步骤 | 仅在用户要求执行相应新业务时创建 |
| [/360tianyu:setup](commands/setup.md) | 工作目录、工具环境、凭证配置指导与就绪检查 | 不创建业务任务 |
| [/360tianyu:jiagu](commands/jiagu.md) | 应用加固、进度跟踪、产物获取与任务报告 | 用户要求加固指定输入且授权覆盖所需资源消耗；已有任务直接恢复 |
| [/360tianyu:scan](commands/scan.md) | 安全检测、结果获取与任务报告 | 用户要求检测指定输入且授权覆盖所需资源消耗；已有任务直接恢复 |
| [/360tianyu:status](commands/status.md) | 已有加固、检测或 AI 解读任务的状态 | 不创建业务任务 |
| [/360tianyu:details](commands/details.md) | 已有加固任务详情、检测全量详情或仅风险项 | 不创建业务任务或 AI 解读任务 |
| [/360tianyu:download](commands/download.md) | 已有加固任务的产物、已有检测任务的平台报告内容 | 不创建业务任务 |
| [/360tianyu:ai-analysis](commands/ai-analysis.md) | 对已有检测任务创建或继续 AI 解读，获取结果 | 仅在用户要求 AI 解读且授权覆盖所需资源消耗时创建；已有解读直接恢复 |

加固命令名称使用 `jiagu`，AI 解读命令名称使用 `ai-analysis`。所有命令共用本插件的业务文档、凭证规则和报告模板。

## 参数与示例

命令后的内容是自然语言，不是固定的命令行选项。`help` 和 `quickstart` 可不带参数直接查看指导，也可分别指定主题或业务目标。首次执行业务提供业务目标、明确的输入路径和已知选项。新加固按 [加固参数核对](skills/360tianyu/references/hardening/parameter-review.md) 先比对官网，再确定选项。查询提供业务分类、平台与真实任务 ID。加固产物下载还需要子类型；AI 查询需要所属检测任务 ID 和解读 ID。已知信息直接复用，只补问缺少的内容。

```text
/360tianyu:help
/360tianyu:help jiagu
/360tianyu:quickstart
/360tianyu:quickstart 应用检测
/360tianyu:setup 配置 Android 加固所需的环境和凭证
/360tianyu:jiagu 加固工作区中的 release.apk，使用已确认的加固选项
/360tianyu:scan 检测工作区中的 release.apk，整理安全检测结果
/360tianyu:status 查询 Android 加固任务 <taskId> 的进度
/360tianyu:details 查询 Android 检测任务 <taskId>，只查看风险项
/360tianyu:download 下载 Android APK 加固任务 <taskId> 的产物
/360tianyu:download 获取 Android 检测任务 <taskId> 的平台报告内容，合并到该任务的唯一报告
/360tianyu:ai-analysis 解读 Android 检测任务 <taskId> 的风险
/360tianyu:ai-analysis 继续查询 Android 检测任务 <taskId> 的解读 <analysisId>
/360tianyu:run 检测工作区中的 release.apk，完成后进行 AI 解读
```

示例中的 `<taskId>`、`<analysisId>` 须替换为真实标识。命令不从示例生成任务 ID，也不把 taskId、analysisId、上传 token 混用。输入路径应指向用户实际选定的文件。

## 共同执行要求

所有命令执行前读取 [Skill](skills/360tianyu/SKILL.md)，仅加载当前业务与下一步所需资料。仅咨询时回答问题，不因调用了命令就上传应用或创建任务。

`help` 和 `quickstart` 只读取随包文档并在对话中提供说明，不执行配置检查或业务命令、探测环境、读取凭证或创建目录／报告。实际配置检查由 `setup` 处理，业务由对应命令执行；以下执行要求在开展相应操作时适用。

1. 业务文件读写或命令执行前，读取 [工作目录、命令环境与权限](skills/360tianyu/references/execution-environment.md)。复用明确设置的工作目录；未设置时先询问。仅在用户没有专用目录且同意后使用项目内的 `.tianyu`。必要临时脚本集中存放并复用，输入包保持只读。
2. 需要配置或核对工具时读取 [ZCode 接入说明](ZCODE.md)。缺少凭证时按 [本插件的配置步骤](ZCODE.md#本插件的配置步骤) 提供当前系统的本机配置，包含 [免重启临时方式](TEMPORARY-CREDENTIALS.md)。已有环境变量或明确的临时引用可用时复用，不强制安装 Python。API_ID、API_KEY 的实际值不得进入聊天、Agent 上下文、工具参数、日志或报告。就绪检查只返回实际业务工具中的配置状态，不为验证配置创建业务任务。
3. 依照 [通用执行、恢复与交付](skills/360tianyu/references/workflows.md) 落实授权、签名、有限轮询与错误处理。已授权且输入齐备时直接执行，不重复确认。具体业务入口只执行表内范围；组合业务使用通用入口，并核对步骤顺序、输入和授权。
4. 准备请求或整理报告时，读取 [单份任务报告规范](skills/360tianyu/references/task-report.md)，按业务使用 [加固模板](skills/360tianyu/assets/report-templates/hardening.md) 或 [检测模板](skills/360tianyu/assets/report-templates/detection.md)。每个任务只有一份完整报告，AI 解读并入所属检测报告；报告不含具体调用接口、请求地址或调用日志，不另存参数记录文件。

## 统一回复与子命令提示

每次使用本 Skill 或任一子命令，均按 [统一回复规则](OUTPUT.md) 组织输出。主入口 `/360tianyu` 和通用入口 `run` 无参数时展示同一份固定欢迎内容，包含功能、十个子命令、示例和下一步；有请求时依次说明当前事项、结果／状态、下一步，并在末尾保留 `help`、`quickstart` 及至多一个相关命令提示。状态与参数按实际结果填写，不要求不同任务给出相同结论。

## 恢复与交付

有 taskId 时复用已有任务；有 analysisId 时继续已有解读。提交超时或结果不明时先核查，不自动重复上传、启动或重新解读。达到等待上限后返回当前状态和继续方法，不声称后台仍在运行。

恢复时更新该任务原有的唯一报告；用户只要求查询时不补跑未执行步骤，不用缺少历史数据作为重新提交的理由。沿用固定模板的章节、步骤和表头，未执行或未知项如实标注。过程时间使用 `yyyy-mm-dd HH:MM:SS` 并注明统一时区，不编造历史时间。加固产物单独交付；平台检测报告先作为临时输入，内容合并到唯一任务报告后清理不再需要的文件。输出路径及验证结果应明确，未完成事项应说明原因和下一步。
