---
name: finance-modeling
description: "判断个股估值贵不贵、处于自身什么历史位置，以及估值建模的口径与勾稽规则。在三表、DCF、LBO、可比公司模型的构建、解释、更新、复核、敏感性分析或模型参数测算，以及期货/期权到期损益、对冲情景计算前读取，已有参数和本地模板同样适用。Not for: 策略回测（finance-quant）、并购/融资稀释（finance-deals）、纯表格排版。"
---

<!-- Adapted from Zwork Skill Store finance-modeling 1.0.2: ZCode relative links and financial tool integration. -->
# 估值与财务建模

沿用用户模板、币种、期间、合并范围和本次修改范围；单改参数不默认刷新所有数据。披露历史、市场预期和自定假设分开。保持原始精度，缺失不是零，历史绝对额不能用舍入比率反造。查询/留存时间和请求日期不能代替数据时点；原始返回或披露未给出数据时点时，明确标为未提供。

原始输入及假设有单一归属和来源/依据，派生数值用公式或可复算计算。核对单位、符号、期间及财务勾稽；不能用无依据平衡项掩盖差额。草稿目标价或评级须标明待分析师确认；不当成已发布意见。具名且注明时点的聚合一致预期可用；单家券商预测或目标价不作关键模型输入，可讨论逻辑后从披露数据独立测算。

沿用用户已明确的口径。若结合前文仍有多种合理解释，且选错会明显改变结果或造成返工，只问一个能区分选项的问题，等答复后再做相关取数或计算，不提前给出各口径的结果。字段含义不明先查来源；查不到符合要求的数据就说明缺口，不用其他口径替代，也不反问用户是否改口径。

## 按需要读取

| 在做什么之前 | 读取 |
|---|---|
| 创建、填充或改动三表联动 | [三表模型](references/3-statement-model.md) |
| DCF估值、修改现金流/折现率/终值/股权桥 | [DCF](references/dcf-model.md) |
| 杠杆收购、债务偿还及投资者回报测算 | [LBO](references/lbo-model.md) |
| 判断个股估值高低或历史位置、比较同行、解释估值倍数 | [估值比较](references/comps-analysis.md)；只查当前值不另取历史 |
| 期货/期权逐腿到期损益、权利金费用和现货对冲情景 | [衍生品到期情景](references/derivative-payoff.md) |
| 将新披露或假设带入既有模型 | [模型更新](references/model-update.md) |
| 设计或核对模型校验规则、独立复核、全模型审计或排查公式故障 | [模型审计](references/audit-xls.md) |

已完成等效自检不再自动做一遍独立审计；单项计算不强制生成工作簿。引用的三表、税务、SBC等详细公式只在相关部分被改动或核查时读取。

公告前的盈利情景、分歧与公告后核对重点用[业绩前瞻](../finance-company-research/references/earnings-preview.md)；需要构建或更新模型时，再结合本域相应方法。

外部取数按宿主可用MCP及当前schema；先复用有效数据。关键营收、归母净利、CFO进入模型前跨源核对，方法和行情/SEC口径见[金融数据](../finance-overview/references/market-data.md)。处理来源冲突、缺口或审计发现前读[证据与覆盖](../finance-overview/references/evidence.md)。

同一任务金融查询预计累计超100次（含委派、扩查），先询问用户再查；已同意范围内不重复问。

文件编辑、计算引擎和交付使用宿主能力。区分公式已写入、已重算、独立复算和未验证；正文数值来自同一计算结果。主Agent可直接完成；与其他领域组合时沿用已有范围、来源和假设，避免重复建模。

金融取数通过 ZCode 的 ToolSearch 发现已启用数据源的真实工具，按当前 inputSchema 直接调用；已有工具定义可直接使用。来源编号由金融包 Hook 另行给出，用 `financial_analysis_sources` 的 `list/read` 回读，不能从远端响应中假定存在来源回执。首次取数或回读前读[取数与来源](../finance-overview/references/data-access.md)；已有有效结果先复用。
