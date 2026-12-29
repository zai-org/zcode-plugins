---
description: 查询已有加固、检测或 AI 解读任务的进度，不创建新任务。
argument-hint: "[业务分类、平台、任务 ID；AI 解读还需 analysisId]"
skills: 360tianyu
---

# 已有任务状态查询

每次调用先读取并遵守 [统一回复与子命令提示](../OUTPUT.md)，按规定顺序组织正文，并在末尾保留子命令引导。

返回 [命令指南](../COMMANDS.md)；后续可查看 [任务详情](details.md) 或 [获取结果文件](download.md)。

## 执行请求

用户请求：

$ARGUMENTS

先读取 [Skill](../skills/360tianyu/SKILL.md) 和 [共同执行要求](../COMMANDS.md#共同执行要求)。本命令只查询已有任务状态，不上传输入、不启动加固或检测，也不创建 AI 解读任务。

1. 复用已知业务分类、平台和 taskId；AI 状态还需所属检测任务的 analysisId。只补问必要缺项，不猜测标识，也不为取得标识创建新任务。
2. 按业务只读取 [加固状态](../skills/360tianyu/references/hardening/status.md)、[检测状态](../skills/360tianyu/references/detection/status.md) 或 [AI 状态](../skills/360tianyu/references/detection/ai-status.md)。文件读写或执行命令前遵守 [执行环境约定](../skills/360tianyu/references/execution-environment.md)，凭证缺失时使用 [本机配置步骤](../ZCODE.md#本插件的配置步骤)。
3. 默认查询当前状态；用户要求等待时按 [有限轮询](../skills/360tianyu/references/workflows.md#有限轮询与恢复) 执行。AI 的 `100508` 表示已提交／处理中，不能据此重建解读；状态定义不完整时保留原始响应含义，不臆造完成状态。
4. 返回任务标识、原始状态、查询时间及下一步。已有任务报告时按 [报告规范](../skills/360tianyu/references/task-report.md) 更新对应步骤；如需整理报告，使用所属业务模板并保留未知项，不另建第二份报告，不补跑无关业务步骤。
