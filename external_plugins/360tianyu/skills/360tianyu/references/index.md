# 总目录与快速检索

接口资料核验于 2026-12-03。返回 [Skill 入口](../SKILL.md)。 [天御 API 中心](https://jiagu.360.cn/#/global/api/center)

通常从 [Skill 入口](../SKILL.md) 直接进入业务分支。仅找不到目标时读本页；按需读取接口、平台参数、字段组和业务示例。

## 在线栏目 → 本地位置

| 在线栏目 | 本地入口 |
| --- | --- |
| API 说明／密钥管理 | [凭证、资源与步骤](credentials.md) |
| API 总览 | [加固](hardening/index.md)／[检测](detection/index.md)，包含全部端点索引 |
| 调用说明 | [HTTP、请求头、响应](openapi.md) |
| 签名指南 | [签名算法、差异、Postman](signing.md) |
| 错误码 | [48 条完整码表](errors.md) |
| 安全加固概览及各接口 | [加固索引](hardening/index.md)，包含 10 份子类型参数表 |
| 安全检测概览及各接口 | [检测索引](detection/index.md)，含报告格式、AI 三个子接口 |
| Android／iOS 响应参数 | [响应字段索引](detection/schemas/index.md) |

## 按关键词直达

| 关键词／意图 | 文档 |
| --- | --- |
| /360tianyu、统一回复、欢迎内容、子命令提示 | [统一回复与子命令提示](../../../OUTPUT.md) |
| 免重启、临时凭证、Shell、PowerShell、有效期、清理 | [免重启临时配置](../../../TEMPORARY-CREDENTIALS.md) |
| token、file、md5、taskId、callback | 对应业务索引的上传／启动接口 |
| 最新加固功能、参数变动、旧配置 | [加固参数核对](hardening/parameter-review.md) |
| APK、AAB、SDK、PLUG、hap、app、next、ipa、H5、jar | [加固子类型参数](hardening/index.md) |
| 加固／检测任务报告、目录、概要、任务过程、参数值、功能状态、开启／关闭、调用地址 | [单份任务报告规范](task-report.md) |
| 报告格式一致、加固模板、检测模板、同类型／跨类型报告 | [固定报告格式](task-report.md#固定报告格式) |
| 执行时间、秒级时间、yyyy-mm-dd HH:MM:SS、报告时区 | [时间记录格式](task-report.md#时间记录格式) |
| 扫描详情、响应筛选 | [扫描响应处理](detection/interpretation.md#扫描响应处理) |
| BasicAppInfo、Vuls、safety、aiAgent、AppAuthority、Certificate、Entitlements、ThirdSDK、urls | [字段组索引](detection/schemas/index.md) |
| 仅风险、v3 | [风险项查询](detection/risk.md) |
| analysisId、100508、AI 解读 | [AI 流程](detection/ai.md) |
| pdf、doc、md、平台报告内容 | [平台报告下载](detection/report.md)／[单份任务报告](task-report.md) |
| API_ID、API_KEY、凭证配置、私密输入、环境变量、配置未生效 | [凭证与平台配置引导](credentials.md) |
| nonce、timestamp、sign、100164 | [签名](signing.md)／[错误码](errors.md) |
| 工作目录、.tianyu、临时脚本、PowerShell、cmd、管理员、跨目录访问 | [执行环境与文件边界](execution-environment.md) |
| 中断、超时、重复提交、交付 | [执行规则](workflows.md) |
| 客户端、MCP、安装、工具映射 | [适配约定](client-integration.md) |
| 更新、源地址、完整性、覆盖率 | [更新流程](updates.md) |

如支持文件搜索，可在已确认的业务工作目录中搜索所需的已安装 Skill 文件，例如 `rg -n "soMergePkgName" "<Skill 安装目录>/references/hardening/params"`；先替换实际安装路径，命中后只读取对应文件。来源快照用于维护审计和工具内部比对。
