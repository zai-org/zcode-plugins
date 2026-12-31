---
description: 查询已有加固任务详情、检测全量详情或仅风险项并解释结果。
argument-hint: "[加固或检测、平台、任务 ID；全量详情或仅风险项]"
skills: 360tianyu
---

# 已有任务详情与风险查询

每次调用先读取并遵守 [统一回复与子命令提示](../OUTPUT.md)，按规定顺序组织正文，并在末尾保留子命令引导。

返回 [命令指南](../COMMANDS.md)；AI 解读入口见 [ai-analysis](ai-analysis.md)。

## 执行请求

用户请求：

$ARGUMENTS

先读取 [Skill](../skills/360tianyu/SKILL.md) 和 [共同执行要求](../COMMANDS.md#共同执行要求)。本命令只查询已有加固或安全检测任务。请求仅涉及隐私合规时，说明天御 OpenAPI 暂不提供该业务并结束流程。

1. 核对业务分类、平台和 taskId。加固读取 [加固详情](../skills/360tianyu/references/hardening/details.md)；检测根据需求选择 [全量详情](../skills/360tianyu/references/detection/details.md) 或 [仅风险项](../skills/360tianyu/references/detection/risk.md)，不将两个接口视为相同结果。
2. 文件读写或执行命令前按 [执行环境约定](../skills/360tianyu/references/execution-environment.md) 操作；凭证缺失时使用 [本机配置步骤](../ZCODE.md#本插件的配置步骤)。结果尚未就绪时返回当前情况，只有用户要求等待时才进行有限轮询。
3. 加固详情用于说明任务信息和失败原因。检测响应由执行工具按 [扫描响应处理](../skills/360tianyu/references/detection/interpretation.md#扫描响应处理) 筛选，跳过 `data.detail.Compliance` 后再交给 Agent。检测详情依照 [字段索引](../skills/360tianyu/references/detection/schemas/index.md) 与 [结果解读](../skills/360tianyu/references/detection/interpretation.md) 解释。保留风险等级、原始证据、字段冲突与缺项，不把 safety 等字段跨结构统一映射，也不将“无返回结果”等同于通过。
4. 整理报告时按 [单份任务报告规范](../skills/360tianyu/references/task-report.md) 更新所属任务的唯一报告，使用相应固定模板；过滤敏感值、具体接口和请求地址。AI 解读如未授权，不因用户要求普通结果解释而自动调用。
