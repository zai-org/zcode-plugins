---
description: 使用三六零天御加固应用，跟踪任务并获取加固产物和任务报告。
argument-hint: "[应用路径、平台、加固选项；或已有加固任务 ID]"
skills: 360tianyu
---

# 应用加固

每次调用先读取并遵守 [统一回复与子命令提示](../OUTPUT.md)，按规定顺序组织正文，并在末尾保留子命令引导。

返回 [命令指南](../COMMANDS.md)；业务资料见 [加固索引](../skills/360tianyu/references/hardening/index.md)。

## 执行请求

用户请求：

$ARGUMENTS

先读取 [Skill](../skills/360tianyu/SKILL.md) 和 [共同执行要求](../COMMANDS.md#共同执行要求)。本命令处理加固；仅咨询时不创建任务。

1. 新加固在推荐、询问或采用参数前，先按 [加固参数核对](../skills/360tianyu/references/hardening/parameter-review.md) 读取官网清单，与本地版本比较并告知变化。已选功能被移除或调整时，说明影响，询问用户如何处理并等待明确答复。仅咨询时提供说明。
2. 业务文件读写或命令执行前按 [执行环境约定](../skills/360tianyu/references/execution-environment.md) 落实工作目录、输入只读、临时脚本复用与权限。缺少凭证时按 [本机配置步骤](../ZCODE.md#本插件的配置步骤) 引导，不索取实际 ID／KEY。
3. 新任务在参数确定、输入齐备且授权覆盖所需资源消耗后，依次准备、上传、启动、有限查询、下载和验证。已提供 taskId 时直接恢复相应步骤，不重新上传或启动；提交结果不明时按 [恢复规则](../skills/360tianyu/references/workflows.md#有限轮询与恢复) 核查。
4. 按 [单份任务报告规范](../skills/360tianyu/references/task-report.md) 使用 [加固模板](../skills/360tianyu/assets/report-templates/hardening.md)，在准备请求时记录最终参数和功能状态，后续持续更新同一报告。报告排除具体接口、调用地址和敏感值。
5. 校验产物及任务关联，交付产物和唯一报告。下载成功不等于已签名、已安装或运行通过；这些后续步骤按实际授权、工具与验证结果分别说明。不自动追加检测或 AI 解读。
