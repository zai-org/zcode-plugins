---
name: finance-prospecting
description: "对公客户研究中的筛选与证据规则。在构建候选名单、分析园区/产业链、商机或拜访前画像时读取；对用户现有名单的筛选和线索研究也适用。Not for: 信用准入与风险尽调（finance-due-diligence/finance-credit）。"
---

<!-- Adapted from Zwork Skill Store finance-prospecting 1.0.1: ZCode relative links and financial tool integration. -->
# 对公客户研究

保留地域、行业、主体、条件、期间和本轮范围。关键词命中集、标签成员、园区名单和全部区域企业不同；部分名单不能推全量密度。工商字段、线索及商业需求推断分开，缺失不补零。查询/留存时间和请求日期不能代替数据时点；原始返回或披露未给出数据时点时，明确标为未提供。

不联系客户，不批准授信、定价或准入，不给企业资质“通过/安全”结论。电话、邮箱只输出实际渠道存在标志，不输出号码/邮箱；公开姓名职务按任务必要性使用，不扩展个人非工作信息。没有用户实际提供和授权的内部数据，就不编CRM、存贷款、额度、钱包份额或收入归因。

沿用用户已明确的口径。若结合前文仍有多种合理解释，且选错会明显改变结果或造成返工，只问一个能区分选项的问题，等答复后再做相关取数或计算，不提前给出各口径的结果。字段含义不明先查来源；查不到符合要求的数据就说明缺口，不用其他口径替代，也不反问用户是否改口径。

## 在相应工作前读取

| 当前问题 | 方法 |
|---|---|
| 按条件建目标候选或核心企业上下游名单 | [客户筛选](references/prospect-screen.md) |
| 单户拜访准备、对接角色及一跳线索 | [客户画像](references/client-portrait.md) |
| 园区/产业集群/行政区结构与密度 | [区域图谱](references/park-cluster-map.md) |
| 一家或名单在指定窗口的新商机 | [商机扫描](references/opportunity-scan.md) |

只查登记字段无需完整画像；使用企业筛选/人员/关系/供应链/招投标数据前读[企业记录](../finance-overview/references/enterprise-records.md)，覆盖及来源冲突读[证据](../finance-overview/references/evidence.md)。信号优先级评价后续研究价值，不是信用严重度或自动联系授权。

天眼查定位企业和关系，公告、政策、新闻补实际缺口；工具和参数按宿主MCP当前schema。先复用有效材料，只提交必要查询信息。具名有日期的预测可作背景，不代替原记录。

同一任务金融查询预计累计超100次（含委派、扩查），先询问用户再查；已同意范围内不重复问。

主Agent直接完成或自行委派，跨域研究共用主体/条件/来源。文件、状态和调度归宿主；建立、续更或恢复客户跟踪名单前读[研究状态](../finance-overview/references/research-state.md)。

金融取数通过 ZCode 的 ToolSearch 发现已启用数据源的真实工具，按当前 inputSchema 直接调用；已有工具定义可直接使用。来源编号由金融包 Hook 另行给出，用 `financial_analysis_sources` 的 `list/read` 回读，不能从远端响应中假定存在来源回执。首次取数或回读前读[取数与来源](../finance-overview/references/data-access.md)；已有有效结果先复用。
