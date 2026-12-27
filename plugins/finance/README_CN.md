# 金融分析

一个金融领域插件，包含 11 个 Skill（总览及 10 个业务域），依赖五个独立数据源插件，并提供查询来源的自动保存与只读回读。主 Agent 按需选用 Skill；不注册固定专家或子 Agent。

## 安装与使用

在 ZCode 插件市场安装并启用 **金融分析（finance）**。同一市场中的 `hexin`、`wind`、`tianyancha`、`sec-search`、`finance-search` 是声明的安装依赖；五个数据源仍可各自独立使用。已安装旧版时，一起更新金融分析和 Wind，才能调用新增的 Wind 综合分析并保存查询来源。已有依赖如处于停用状态，需按任务启用，并在 MCP 页面确认连接及账号权限。数据源的认证和访问规则由 ZCode 与提供方处理。

本地来源功能需要 Node.js 20+；无需配置供应商密钥或额外 token。

可直接提问：“分析贵州茅台最近一期财报，保留数据来源，随后复用这些数据更新模型。”模型会按任务读取相关 Skill、工具已加载时按当前参数定义直接调用；启用 ToolSearch 且工具未加载时，先用它发现工具和参数。续问“列出本会话已保存的金融来源，并回读其中一条”，会调用金融包的 `financial_analysis_sources`。

| Skill | 用途 |
|---|---|
| `finance-overview` | 可选总览、跨域组合与已有成品独立复核 |
| `finance-company-research` | 公司、行业、竞争与业绩 |
| `finance-modeling` | 估值、三表与模型 |
| `finance-deals` | 并购、融资与交易测算 |
| `finance-funds` | 基金、经理、费用与持仓 |
| `finance-credit` | 债券、曲线与信用 |
| `finance-macro` | 宏观与跨资产研究 |
| `finance-quant` | 策略、回测与因子 |
| `finance-portfolio` | 账户、持仓、风险与跟踪 |
| `finance-due-diligence` | 工商、股权与司法尽调 |
| `finance-prospecting` | 对公客户筛选与研究 |

同一任务预计累计超过 100 次金融查询（含委派和扩查）时，仍须先征得用户同意；已同意范围内不重复询问。

## 会话指引

`SessionStart` Hook 在 ZCode 新建、恢复、清空会话或压缩后重建上下文时，只提醒按需读取对应金融 Skill，需要拆解、跨域组合或明确要求独立复核已有成品时可读 `finance-overview`，并附本次安装的 Skills 目录。

该 Hook 只检查总览入口是否存在且可读，不注入正文、不查询提供方、不读取用户资料或来源数据、不写文件。入口缺失或 Hook 失败不阻塞会话，沿用现有 Node.js 20+ 运行时；停用金融包后两个 Hook 都不运行。

## 来源如何保存与读取

`hooks/hooks.json` 注册一个 `PostToolUse` Hook，精确匹配五个数据源的 15 个子服务。成功查询后自动保存参数、原工具返回、工具/调用编号及保存时间，并向模型追加来源编号。它不改写远端返回，也不发起第二次查询；可识别的失败返回不保存，包括 ToolHub 金融垂搜以 `错误:` 开头、但 `isError` 为 false 的正文。保存失败只提示，不阻断原查询。

`.mcp.json` 仅注册本地 `sources` stdio 服务，暴露只读工具 `financial_analysis_sources`（ZCode 名称为 `mcp__plugin_finance_sources__financial_analysis_sources`）：

1. `{"action":"list","limit":20}` 查看来源；用返回的 `nextCursor` 继续分页。
2. 使用返回的真实 `sourceId` 调用 `action="read"`；按 `nextOffset` 回读后续内容。

完整使用约定见[取数与来源](skills/finance-overview/references/data-access.md)。source 不代理远端 MCP，不能从它发起新查询。金融包未启用时，五个数据源仍正常工作，只是不保存这类本地来源。

## 数据、权限与边界

- 两个 Hook 执行 Node.js 脚本；本地 `sources` MCP 声明 `isolation: "global"`，可跨会话与工作区共用单个 Node.js 常驻进程，每次调用按宿主请求 `_meta` 中的项目目录和会话 ID 路由（旧宿主回退 `ZCODE_PROJECT_DIR`）。它们不访问网络、不读登录凭据，不修改五个数据源的认证。
- 来源保存到 `${ZCODE_PLUGIN_DATA}/sources-v1/`，按工作目录和会话隔离，快照不可覆盖；升级不写安装目录，不主动删除既有数据。
- 结果上限 16 MiB；过大的返回会提示保存失败，不静默截断成“完整来源”。列表只读取小型索引，结果正文按需分页读取。
- 同一会话与工作目录可续问和恢复；新会话、不同目录或独立子 Agent 不自动共享来源。目录并非账号隔离库；来源是本机保存的数据，与该会话材料一样需由用户管理。
- 本机磁盘权限是数据边界，不是加密存储。凭据字段会脱敏，但正常查询内容可能包含商业数据，分享前按材料本身处理。
- 保存的返回不证明数据完整或准确，保存时间不等于行情/披露时点。来源保存故障时保留原结果，不要为补编号重复查询。

若还安装着旧一体化 `finance@finance-plugins` 或旧金融专家包，启用本插件前停用旧包，避免同名 Skill、旧统一 MCP 入口与新插件重复加载。保留原有数据；本插件不自动导入旧来源库。

## 来源与许可

Skill 从 Zwork 金融包迁移，保留业务方法，调整相对链接及 ZCode 工具/source 协议。来源和修改范围见 [NOTICE](NOTICE)，本包源码许可为 [Apache-2.0](LICENSE)。本地 source MCP 不依赖第三方库。
