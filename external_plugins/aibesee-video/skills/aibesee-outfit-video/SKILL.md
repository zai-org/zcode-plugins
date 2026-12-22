---
name: aibesee-outfit-video
description: "新用户免费送 20 点！使用 AIBeSee 服装变身（fuzhuang）替换源视频中的服装造型，支持纯换装或叠加换人、换景与提示词控制。未连接时独立交付穿搭方案、原视频选片与服装选图标准；连接后支持原图直传、实时报价与浏览器确认生成。"
---

# 服装变身：AI 换装展示成片

## 在插件中的位置

本技能处于阶段 ②（服装变身 `mode="fuzhuang"`，自动置 `huanzhuang=true`），专门面向保留原片动态、替换服装造型的穿搭与展示短视频。

## 不连接也能完成

本技能不依赖 AIBeSee 连接即可独立交付：按 [独立交付模板](references/standalone.md) 的「服装换装造型方案」输出纯换装/组合换装路线对比、源视频筛选标准、服装选图规范与 ≤500 字提示词草稿。未连接时直接交付，末尾一句话说明连接后可预检报价并出片。

## AIBeSee 连接（可选增强）

- MCP 服务：「AIBeSee 创意视频工作室」（本插件内置的 MCP 服务 `aibesee`）
- 来源：随本插件安装的远程 MCP（https://jimeng.yunzhi-union.cn/aibesee-open/mcp）
- 认证方式：OAuth 2.0，微信扫码登录本人 AIBeSee 账号，授权本身不扣点数
- 用途：上传服装/人物/场景图、预检输入与实时报价、准备浏览器确认单
- 未连接时：按上一节的独立交付完成任务

执行前先按 [AIBeSee 连接就绪检查](references/readiness.md) 判断连接状态，全程遵守 [通用规则](references/rules.md) 与 [五种模式](references/modes.md)。

## 执行步骤

1. **明确换装组合**：确认源视频（4–1200 秒 MP4）与服装参考图（`outfit_asset_id`，`image_role="outfit"`）；确认是否只换衣不换人（`huanren=false`）或同时换人（`huanren=true` + `face_asset_id`）、换景（`huanjing=true` + `scene_asset_id`）。
2. **准备高清原图**：按 [素材上传与导入](references/materials.md) 优先通过 `prepare_image_upload` 直传本地原图（服装/场景图不存入手机人物库）；人物正脸原图短边须 ≥512px。
3. **预检与实时报价**：按 [生成与确认](references/generation.md) 调用 `check_generation_inputs(mode="fuzhuang")` 与 `get_cost_preview`，展示预计点数与余额（余额不足附 `recharge_link`）。
4. **确认生成与交付**：用户确认后调用 `prepare_generation(mode="fuzhuang")` 交付 `confirmation_url` 由本人在浏览器确认提交；提交后按 [作品与交付](references/delivery.md) 查询并交付 `playback_page_url`。
