---
name: finance-company-research
description: "公司/行业研究与业绩判读规则。用于竞争、选股、经营与监管风险、业绩前瞻，财报口径与数字复核（单季/累计、归母/全口径、实际/预测）、公告/SEC定位与覆盖核对，以及研究看板/论点/验证条件的建立、续更或恢复；短分析、局部追问、已有材料也适用。口径已确定的纯算术、翻译/排版/单位换算无需读取；估值建模用 finance-modeling，工商司法核查用 finance-due-diligence。"
---

<!-- Adapted from Zwork Skill Store finance-company-research 1.0.2: ZCode relative links and financial tool integration. -->
# 公司与行业研究

保留用户对象、期间、公开截止日和问题范围。财年/自然年、单季/累计、归母/全口径、实际/预测分开；缺失不当零。结论附实际来源，推断不冒充披露。按任务给出有依据、有条件的研究判断；目标价、评级及升降级标为“草稿、待分析师确认”，不冒充已发布机构意见，不执行交易。查询/留存时间和请求日期不能代替数据时点；原始返回或披露未给出数据时点时，明确标为未提供。

具名且注明预测期/时点的聚合一致预期可引用；单家券商预测或目标价不作关键研究输入，可讨论逻辑后从披露数据独立测算。“超预期”须有公告前同期间快照，未取得时只谈已知结果。

沿用用户已明确的口径。若结合前文仍有多种合理解释，且选错会明显改变结果或造成返工，只问一个能区分选项的问题，等答复后再做相关取数或计算，不提前给出各口径的结果。字段含义不明先查来源；查不到符合要求的数据就说明缺口，不用其他口径替代，也不反问用户是否改口径。

## 按问题选方法

分析或写入研究状态前，按研究动作读取命中的方法；同题涉及多个动作时组合使用，已有材料、简短回答也适用。已读且仍适用的内容复用。

| 在开展什么工作前 | 读取 |
|---|---|
| 创建供后续沿用的公司研究记录，或恢复/更新已有记录与验证条件 | [研究状态](../finance-overview/references/research-state.md) |
| 公司深度、初次覆盖或综合投资论点 | [完整研究](references/research-report.md) |
| 行业规模与结构、产业链变化传导或受益排序 | [行业研究](references/sector-overview.md) |
| 企业间竞争格局、商业模式、竞争位置或优势比较 | [竞争分析](references/competitive-analysis.md) |
| 从条件或主题寻找股票候选 | [研究线索](references/idea-generation.md) |
| 业绩公告前建立盈利预期、情景和核对重点 | [业绩前瞻](references/earnings-preview.md) |
| 预告、快报、初步点评或批量快筛 | [业绩快评](references/earnings-flash.md) |
| 解读财报、经营数据或电话会，说明本期与去年同期有哪些重要变化、为什么，或核对指标口径及派生数 | 先读[业绩分析](references/earnings-analysis.md)。只问同比时，每项写到“本期与上年同期、变化、原因依据”为止。原因须能指出原文或列出分项算式，否则写“这份材料没解释”。经营现金流量净额始终称净额。 |
| 定位或核对公告/SEC申报的主体、文件类别、日期与原文 | [金融数据](../finance-overview/references/market-data.md) |
| 在冲突材料间取舍、用部分样本判断总体，或作“未发现/不存在/已覆盖”结论 | [证据与覆盖](../finance-overview/references/evidence.md) |
| 解释持股、控制、担保或司法记录的主体角色与状态 | [企业记录](../finance-overview/references/enterprise-records.md) |
| 分析经营/监管风险及其影响，或核查重要主体的风险事件 | [风险记录](../finance-due-diligence/references/risk-scan.md) |

“研究状态”只用于需后续沿用的业务记录；一次性讨论观点/验证条件、展示数据或只改文件格式，不触发状态维护。

单字段查询在正文和当前schema足够时直接完成；不为局部追问读完上述方法。建模/估值时读[建模域](../finance-modeling/SKILL.md)相应方法，已有有效模型复用。

取数前查宿主MCP的实际工具和schema。关键营收、归母净利、CFO进入计算前跨源核对；行情、预测、公告/SEC定位见[金融数据](../finance-overview/references/market-data.md)。已有有效资料先复用，只传必要查询信息。

同一任务金融查询预计累计超100次（含委派、扩查），先询问用户再查；已同意范围内不重复问。

派生数值可复算，摘要/表图/模型同源同版本。文件制作使用宿主能力。主Agent可直接执行；已有综合计划只完成公司部分，委派可选，合并时保留口径、来源和草稿身份。

金融取数通过 ZCode 的 ToolSearch 发现已启用数据源的真实工具，按当前 inputSchema 直接调用；已有工具定义可直接使用。来源编号由金融包 Hook 另行给出，用 `financial_analysis_sources` 的 `list/read` 回读，不能从远端响应中假定存在来源回执。首次取数或回读前读[取数与来源](../finance-overview/references/data-access.md)；已有有效结果先复用。
