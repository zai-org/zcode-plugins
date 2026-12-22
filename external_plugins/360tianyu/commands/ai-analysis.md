---
description: 为已有检测任务创建或继续 AI 解读，获取结果并合并到该任务报告。
argument-hint: "[检测平台、任务 ID、解读需求；已有解读请提供 analysisId]"
skills: 360tianyu
---

# 检测结果 AI 解读

每次调用先读取并遵守 [统一回复与子命令提示](../OUTPUT.md)，按规定顺序组织正文，并在末尾保留子命令引导。

返回 [命令指南](../COMMANDS.md)；业务资料见 [AI 解读流程](../skills/360tianyu/references/detection/ai.md)。

## 执行请求

用户请求：

$ARGUMENTS

先读取 [Skill](../skills/360tianyu/SKILL.md) 和 [共同执行要求](../COMMANDS.md#共同执行要求)。本命令只对已有检测任务执行 AI 解读，不重新上传应用或启动检测。

1. 核对检测平台、真实 taskId 和解读目标。已有 analysisId 时直接查询或恢复；仅要求查询却没有解读 ID 时先补齐，不为取得 ID 自动创建解读。普通咨询不创建任务。
2. 文件读写或执行命令前落实 [执行环境约定](../skills/360tianyu/references/execution-environment.md)。使用检测分类的凭证；缺失时按 [本机配置步骤](../ZCODE.md#本插件的配置步骤) 引导，不索取实际 ID／KEY。
3. 按 [AI 流程](../skills/360tianyu/references/detection/ai.md) 读取当前子接口。用户已要求新解读且授权覆盖资源消耗时，创建一次并保存响应根级 data 中的真实 analysisId。查询状态使用 GET，获取结果使用 POST；不将 taskId、token 或 rid 当作 analysisId。
4. 遵守 [有限轮询与恢复](../skills/360tianyu/references/workflows.md#有限轮询与恢复)。`100508` 表示已提交／处理中，保留 ID 并继续查询；启动超时或受理情况不明时不重复创建。失败后的重新解读须在授权范围内，不无限重建；不能仅凭结构不完整的状态响应宣称取得解读结果。
5. 获取实际结果后，保留原始风险证据与解读局限。按 [单份任务报告规范](../skills/360tianyu/references/task-report.md) 和 [检测模板](../skills/360tianyu/assets/report-templates/detection.md)，将 analysisId、过程和解读内容并入所属检测任务的唯一报告，不单独生成 AI 报告，也不把 AI 解读等同于重新检测。
