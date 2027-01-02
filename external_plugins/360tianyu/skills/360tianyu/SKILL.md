---
name: 360tianyu
description: 使用三六零天御（360TianYu）OpenAPI 执行应用加固和安全检测，查询任务和风险项，下载产物和报告，发起 AI 解读，并指导凭证接入与排障。
---

# 360TianYu 应用加固与安全检测

本技能仅用于 ZCode，完整业务文档与资源均在本插件内。

每次激活先读取 [统一回复与子命令提示](../../OUTPUT.md)。主入口无业务需求时原样展示该页指定的欢迎内容；有请求时按固定顺序回复，并保留帮助、快速入门和相关子命令提示。

## 目录

- [按意图加载](#按意图加载)
- [执行要点](#执行要点)
- [官方来源](#官方来源)
- [ZCode 客户端接入](#zcode-客户端接入)

## 按意图加载

只加载目标业务分支以及下一步所需的接口和平台参数。已有任务直接查询。业务示例和图片按需读取。原始文档快照用于维护审计和工具内部比对。本地接口资料核验于 **2026-12-03**。

| 用户需求 | 入口 |
| --- | --- |
| 主入口、统一输出或子命令引导 | [统一回复与子命令提示](../../OUTPUT.md)；无需求时展示固定欢迎内容 |
| 开始执行、工作目录、临时文件、Windows 命令或权限 | [执行环境与文件边界](references/execution-environment.md) |
| Android／鸿蒙／iOS／H5／Java 加固 | [参数选择与官网核对](references/hardening/parameter-review.md) · [加固索引](references/hardening/index.md) |
| 报告模板／任务过程／秒级时间与功能状态 | [单份任务报告规范](references/task-report.md) |
| 安全检测、风险项、扫描报告 | [检测索引](references/detection/index.md) |
| 对已有检测结果进行 AI 解读 | [AI 流程](references/detection/ai.md) |
| API_ID／API_KEY 配置、初次接入、免重启临时方式 | [本插件的配置步骤](../../ZCODE.md#本插件的配置步骤) → [免重启临时配置](../../TEMPORARY-CREDENTIALS.md) 或 [对应平台指南](references/credentials.md#按平台选择配置方式)；就绪后再读 [HTTP](references/openapi.md)／[签名](references/signing.md) |
| 错误排查 | [错误码](references/errors.md)；按错误再读对应接口 |
| 查找字段／文档 | [总目录与检索索引](references/index.md) |
| ZCode 工具／文档更新 | [工具与加载约定](references/client-integration.md)／[更新流程](references/updates.md) |

## 执行要点

- 新加固在推荐、询问或使用参数前，先获取官网当前功能清单和说明，与本地版本比较并告知用户变化。已选功能被移除或调整时，说明影响并询问用户如何处理，等用户明确决定后再继续。见 [加固参数核对](references/hardening/parameter-review.md)。
- 天御 OpenAPI 暂不提供隐私合规业务。用户只提出隐私合规需求时，说明该服务暂不可用并结束业务流程。处理安全检测响应时，执行工具须在输出结果前跳过 `data.detail.Compliance` 及其全部子字段。Agent 只读取筛选后的结果，并用这些结果做解读和生成报告。见 [扫描响应处理](references/detection/interpretation.md#扫描响应处理)。
- 业务文件读写或命令执行前，必须读取 [执行环境约定](references/execution-environment.md)。先询问用户是否有专用工作目录；已有明确设置时复用，没有专用目录且用户确认后才使用当前项目下的 `.tianyu`。临时脚本集中存放并复用，遵守目录边界和普通权限要求；Windows 先探测 PowerShell，不可用时直接改用 cmd，无须通知用户。
- 调用前按需读取 HTTP、签名和目标接口说明，使用本次业务配置的凭证。产品调用权限以对应 API 的实际响应为准。API_ID、API_KEY 的实际值均不进入聊天或 Agent 上下文。缺少配置时按 [本插件的配置步骤](../../ZCODE.md#本插件的配置步骤) 提供当前系统的本机配置引导。免重启方式用随包 Shell／PowerShell 工具处理用户明确提供的临时引用，不强制 Python；环境变量方式按平台要求启动新进程。只在实际业务工具中检查状态，不直接读取凭证文件、不静默切换凭证来源，不要求 MCP 或不存在的插件表单。
- 每次检查凭证是否就绪，必须在实际业务工具中运行对应分类的检查，并以本次输出报告状态。历史对话只用于确定检查的分类和配置来源。无法取得本次检查结果时，报告“无法验证”。 [就绪检查](references/credentials.md#就绪检查)
- 仅对已获授权的文件执行相应业务，并遵守本次及既有授权的资源消耗范围。原包只读；上传成功后在受控执行上下文中保留 `token`，启动成功后将 `taskId` 写入同一任务报告，AI 解读的 `analysisId` 也写入所属检测报告。中断恢复、有限轮询和交付按 [执行规则](references/workflows.md) 处理。
- 每个加固／检测任务只生成一份有目录和概要的独立完整报告，将参数、执行过程及恢复信息合并其中，不另存参数记录文件。“任务过程”按业务步骤列出操作、结果及已用参数和值，参数表单列“功能状态”，说明开启／关闭；报告不记录具体调用接口与服务地址。模式、非开关项及未知值按 [任务报告规则](references/task-report.md) 解释。
- 加固、检测分别使用 [对应的固定报告模板](references/task-report.md#固定报告格式)。同一业务跨平台、子类型及重复任务保持章节、步骤和表头一致，服务差异填写在相应内容中。执行时间统一为 `yyyy-mm-dd HH:MM:SS`，精确到秒并注明报告时区。
- 常规接口的成功码为 `100000`；AI 的 `100508` 表示已提交／处理中。任务状态、报告可用性、检测结论分别判断，不自动重建结果不明的任务。
- 官方字段表与示例对 `safety` 的解释相反，判读前先读 [解读规则](references/detection/interpretation.md)。
- 不输出 API_ID、API_KEY 的实际值、签名原文、token、口令或临时下载凭证；未执行的鉴权／签名／安装／运行验证如实注明。

## 官方来源

日常用本地索引定位接口。核查文档变化及维护快照见 [更新流程](references/updates.md)。安装、工具接入和权限管理按ZCode 当前会话提供的能力处理。 本地内容、图片和来源快照均随包提供，查找入口见 [总索引](references/index.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

## ZCode 客户端接入

客户端工具、凭证配置和显式命令入口见 [ZCode 接入说明](../../ZCODE.md)。仅在接入或排障时读取；业务流程按上方业务索引读取。
