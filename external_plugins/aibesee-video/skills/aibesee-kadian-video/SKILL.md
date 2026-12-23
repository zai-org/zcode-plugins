---
name: aibesee-kadian-video
description: "新用户免费送 20 点！制作 AIBeSee 音乐卡点变身短视频，支持单卡点前后反差和 2 至 6 段多卡点连续变装，严格校验源视频 ≥8 秒及首尾相邻每段 ≥4 秒约束。未连接时独立交付逐段卡点时间表与视觉反差选图清单；连接后支持预检报价与浏览器确认生成。"
---

# 卡点变身：单卡点与 2–6 段多卡点成片

## 在插件中的位置

本技能处于阶段 ②（卡点变身 `mode="kadian"`），专门处理按音乐节拍切换造型的单卡点与多卡点变装视频。

## 不连接也能完成

本技能不依赖 AIBeSee 连接即可独立交付：按 [独立交付模板](references/standalone.md) 的「单/多卡点节奏时间表」输出完整段数校验、逐段起止秒数表、画面角色安排与选图建议。未连接时直接交付，末尾一句话说明连接后可预检报价并出片。

## AIBeSee 连接（可选增强）

- MCP 服务：「AIBeSee 创意视频工作室」（本插件内置的 MCP 服务 `aibesee`）
- 来源：随本插件安装的远程 MCP（https://jimeng.yunzhi-union.cn/aibesee-open/mcp）
- 认证方式：OAuth 2.0，微信扫码登录本人 AIBeSee 账号，授权本身不扣点数
- 用途：导入卡点原片、上传变装人物图、校验卡点分段与实时报价、准备浏览器确认单
- 未连接时：按上一节的独立交付完成任务

执行前先按 [AIBeSee 连接就绪检查](references/readiness.md) 判断连接状态，全程遵守 [通用规则](references/rules.md) 与 [五种模式](references/modes.md)。

## 执行步骤

1. **核对卡点硬约束**：源视频必须 **≥ 8 秒**（上限 1200 秒）。单卡点（`before_asset_id`/`after_asset_id` + `transition_point`）与多卡点（`stages` 2–6 段 + `cuts` 段数-1）互斥；多卡点 `cuts` 严格递增，**第一段、相邻两段和最后一段均 ≥ 4 秒**，`null` 保留原片，至少 1 段含真实图片 ID。
2. **准备素材**：按 [素材上传与导入](references/materials.md) 确认视频库 ID 或解析抖音/TikTok 链接，人物照片用 `image.id` 或通过 `prepare_image_upload` 原图直传。
3. **预检与实时报价**：按 [生成与确认](references/generation.md) 调用 `check_generation_inputs(mode="kadian")` 与 `get_cost_preview`，展示预计点数与余额（余额不足附 `recharge_link`）。
4. **确认生成与交付**：用户确认后调用 `prepare_generation(mode="kadian")` 交付 `confirmation_url` 由本人在浏览器确认提交；提交后按 [作品与交付](references/delivery.md) 查询并交付 `playback_page_url`。
