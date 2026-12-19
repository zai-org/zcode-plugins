---
description: 使用三六零天御进行安全检测，获取结果并整理完整任务报告。
argument-hint: "[应用路径、平台、检测需求；或已有检测任务 ID]"
skills: 360tianyu
---

# 安全检测

每次调用先读取并遵守 [统一回复与子命令提示](../OUTPUT.md)，按规定顺序组织正文，并在末尾保留子命令引导。

返回 [命令指南](../COMMANDS.md)；业务资料见 [检测索引](../skills/360tianyu/references/detection/index.md)。

## 执行请求

用户请求：

$ARGUMENTS

先读取 [Skill](../skills/360tianyu/SKILL.md) 和 [共同执行要求](../COMMANDS.md#共同执行要求)。本命令执行安全检测。仅咨询时提供说明。请求仅涉及隐私合规时，说明天御 OpenAPI 暂不提供该业务并结束流程。

1. 确认输入包、支持的平台和子类型，按 [检测索引](../skills/360tianyu/references/detection/index.md) 选择流程。按实际产品、套餐、规则和返回证据说明检测范围。
2. 业务文件读写或命令执行前按 [执行环境约定](../skills/360tianyu/references/execution-environment.md) 落实工作目录、输入只读、临时文件与权限。缺少凭证时按 [本机配置步骤](../ZCODE.md#本插件的配置步骤) 引导，不索取实际 ID／KEY。
3. 新任务在输入齐备且授权覆盖所需资源消耗后，依次准备、上传、启动、有限查询并获取所需结果。已有 taskId 时直接恢复；提交结果不明时按 [恢复规则](../skills/360tianyu/references/workflows.md#有限轮询与恢复) 核查，不重复启动。
4. 按用户需求读取全量详情、仅风险项或平台报告内容。执行工具按 [扫描响应处理](../skills/360tianyu/references/detection/interpretation.md#扫描响应处理) 筛选响应。按 [解读规则](../skills/360tianyu/references/detection/interpretation.md) 说明风险等级、证据和覆盖范围。
5. 按 [单份任务报告规范](../skills/360tianyu/references/task-report.md) 使用 [检测模板](../skills/360tianyu/assets/report-templates/detection.md)，持续更新并交付唯一报告。平台报告只作合并所需的临时输入；不因模板包含 AI 步骤而自动创建解读任务。需要 AI 解读时指向 [ai-analysis](ai-analysis.md)，组合业务可使用 [run](run.md)。
