---
name: aibesee-video-plan
description: "新用户免费送 20 点！根据现有照片、视频、音色或文案，在 AIBeSee 五种创意视频模式（视频变身、卡点变身、口播变身、文本变身、服装变身）中推荐最合适方案，核对素材门槛并查询实时点数报价与账号余额，不创建视频任务。未连接时独立交付完整模式对比、素材清单与授权自查。"
---

# 变身方案与报价诊断

## 在插件中的位置

本插件按“① 方案与报价诊断 → ② 四大创作路径 → ③ 素材库与成片交付”协作。本技能处于阶段 ①，只负责选型、素材预检与实时报价，**不准备或提交生成任务**。

## 不连接也能完成

本技能不依赖 AIBeSee 连接即可独立完成一次完整任务：按 [独立交付模板](references/standalone.md) 的「变身方案与模式诊断」输出主推模式、素材门槛清单与肖像/声音授权自查。未连接时直接交付，不中断流程，末尾用一句话说明连接后可查实时点数和余额。

## AIBeSee 连接（可选增强）

- MCP 服务：「AIBeSee 创意视频工作室」（本插件内置的 MCP 服务 `aibesee`）
- 来源：随本插件安装的远程 MCP（https://jimeng.yunzhi-union.cn/aibesee-open/mcp）
- 认证方式：OAuth 2.0，微信扫码登录本人 AIBeSee 账号，授权本身不扣点数
- 用途：查询创作模式规格、余额、现有素材库、预检与实时报价
- 未连接时：按上一节的独立交付完成任务

执行前先按 [AIBeSee 连接就绪检查](references/readiness.md) 判断连接状态，全程遵守 [通用规则](references/rules.md)。

## 执行步骤

1. **梳理诉求与素材**：确认用户已有素材（人物正脸照、源视频及大致时长、服装/场景图、参考音频、文案）和期望呈现效果，对照 [五种模式](references/modes.md) 明确 1 个主推模式与最多 1 个备选。
2. **线上查询（已连接时）**：调用 `get_creation_options`、`get_balance`（展示 `points.remaining`），并按需查 `list_person_profiles` / `list_video_library` 查看可直接复用的素材。
3. **预检与报价（不扣点）**：若素材已齐备，调用 `check_generation_inputs` 与 `get_cost_preview` 获取真实点数消耗与余额对比；余额不足时原样附上 `recharge_link` 或 `get_website_entry(section="recharge")`。
4. **交接下一步**：把确认好的模式与素材清单交由对应出片技能执行，本技能不调用 `prepare_generation`。
