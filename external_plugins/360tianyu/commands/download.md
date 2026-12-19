---
description: 获取已有任务的加固产物或平台检测报告内容，按单份报告规则交付。
argument-hint: "[业务分类、平台、任务 ID；加固子类型或检测报告格式、输出要求]"
skills: 360tianyu
---

# 已有任务结果下载

每次调用先读取并遵守 [统一回复与子命令提示](../OUTPUT.md)，按规定顺序组织正文，并在末尾保留子命令引导。

返回 [命令指南](../COMMANDS.md)；未就绪时可使用 [状态查询](status.md)。

## 执行请求

用户请求：

$ARGUMENTS

先读取 [Skill](../skills/360tianyu/SKILL.md) 和 [共同执行要求](../COMMANDS.md#共同执行要求)。本命令只获取已有任务结果，不上传应用，不创建加固、检测或 AI 解读任务。

1. 核对业务分类、平台和 taskId。加固还需明确子类型；检测平台报告按 [报告接口](../skills/360tianyu/references/detection/report.md) 支持的 `pdf`、`doc`、`md` 选择，区分平台下载格式与唯一任务报告的最终交付格式。
2. 文件读写或执行命令前按 [执行环境约定](../skills/360tianyu/references/execution-environment.md) 确认输出和临时目录；凭证缺失时使用 [本机配置步骤](../ZCODE.md#本插件的配置步骤)。结果未就绪时返回状态和继续方法，不重建任务。
3. 加固按 [产物下载](../skills/360tianyu/references/hardening/download.md) 保存到获准的输出位置，检测按 [平台报告下载](../skills/360tianyu/references/detection/report.md) 将中间文件保存在任务临时目录。依照 [下载与验证](../skills/360tianyu/references/workflows.md#下载签名与验证) 核对响应、文件非空、格式和任务关联；规范化文件名，避免覆盖原包或跨目录写入，跨主机重定向不转发认证头。
4. 按 [单份任务报告规范](../skills/360tianyu/references/task-report.md) 更新或整理所属任务的唯一报告。平台报告内容完整合并到约定的报告范围后，清理不再需要的中间文件，不额外交付第二份长期检测报告；工具无法读取或转换所需内容时说明未完成，不宣称已合并。
5. 交付加固产物及该任务唯一报告，或检测任务的唯一报告，说明保存路径和验证结果。下载成功不等于运行验证或检测通过。
