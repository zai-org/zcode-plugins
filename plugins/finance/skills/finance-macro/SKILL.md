---
name: finance-macro
description: "宏观与跨资产研究的判读和状态维护规则。用于宏观指标、政策、指数估值/历史分位、股债相对价值，以及宏观研究笔记/看板的建立、续更和恢复；分析或修改研究记录前读取，已有数据与页面的局部更新同样适用。Not for: 纯排版；债券曲线/利差测算用 finance-credit，策略回测用 finance-quant。"
---

<!-- Adapted from Zwork Skill Store finance-macro 1.0.2: ZCode relative links and financial tool integration. -->
# 宏观与资产研究

沿用用户已明确的口径。若结合前文仍有多种合理解释，且选错会明显改变结果或造成返工，只问一个能区分选项的问题，等答复后再做相关取数或计算，不提前给出各口径的结果。字段含义不明先查来源；查不到符合要求的数据就说明缺口，不用其他口径替代，也不反问用户是否改口径。

## 在相应判断前读取

按分析或状态操作匹配；用户提供的笔记/序列同样适用。写入研究记录前读取对应专题，已读且仍适用的内容复用。

| 当前问题 | 方法 |
|---|---|
| 创建供后续沿用的宏观假设/证据笔记，或恢复/更新已有记录与验证条件 | [研究状态](../finance-overview/references/research-state.md) |
| 国债等基准曲线、期限/信用利差及其变化 | [曲线与利差](../finance-credit/references/curve-spread.md)及[债券口径](../finance-credit/references/bond-spread-traps.md) |
| 具体债券的条款、收益或利率风险测算 | [固收与信用](../finance-credit/SKILL.md)的相应方法 |
| 经济状态、多指标变化或货币信用象限 | [宏观状态](references/macro-dashboard.md) |
| 政策/规划、通稿变化及落地核验 | [政策跟踪](references/policy-tracker.md) |
| 指数/行业估值位置、历史分位和盈利/估值拆分 | [指数估值](references/index-valuation.md)及[指数口径](references/hexin-index-traps.md) |
| 大类资产观点、股债相对读数及情景传导 | [跨资产研究](references/asset-allocation.md) |
| 在冲突材料间取舍、用部分样本判断总体，或作“未发现/不存在/已覆盖”结论 | [证据与覆盖](../finance-overview/references/evidence.md) |

“研究状态”只用于需后续沿用的业务记录；一次性讨论观点/验证条件、展示数据或只改文件格式，不触发状态维护。

## 口径与取数

沿用经济体、期间、截止日、货币和研究范围。回读指标实际名称/代码、地区、单位、频率、季调及同比/环比；数据年龄、报告期和发布日期分开。缺失不以记忆补数，事实、测算、媒体和传导推断分别标明来源。查询/留存时间和请求日期不能代替数据时点；原始返回或披露未给出数据时点时，明确标为未提供。

指数身份、价格/全收益、PE口径与窗口一致；供应商分位不等于已取得全历史。政策目标、口号和实际实施分开。不设定组合权重，不发布机构评级或个性化建议；具名聚合一致预期可引用，单家券商预测不作关键输入。

单问指标或为模型取利率，在正文和当前schema足够时直接查所需字段，不读完整宏观方法。核对跨源序列或历史可得时点时读[金融数据](../finance-overview/references/market-data.md)。

现有Wind经济、指数和同花顺指数能力各有用途，工具/参数按宿主MCP实时目录；先复用有效序列，只发必要查询信息。

同一任务金融查询预计累计超100次（含委派、扩查），先询问用户再查；已同意范围内不重复问。

派生结果可复算，缺数据只限制依赖它的结论。文件与调度使用宿主能力。主Agent直接完成或自行委派，综合任务共用同一基线、时间窗口与假设，不重复执行各域全流程。

金融取数通过 ZCode 的 ToolSearch 发现已启用数据源的真实工具，按当前 inputSchema 直接调用；已有工具定义可直接使用。来源编号由金融包 Hook 另行给出，用 `financial_analysis_sources` 的 `list/read` 回读，不能从远端响应中假定存在来源回执。首次取数或回读前读[取数与来源](../finance-overview/references/data-access.md)；已有有效结果先复用。
