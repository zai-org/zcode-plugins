---
name: aibesee-video-transform
description: "新用户免费送 20 点！保留源视频动作与镜头节奏，通过 AIBeSee 视频变身（video）替换画面主角（整人或面部），并可选叠加场景替换、换装与提示词微调。未连接时独立交付选片标准、选图清单与提示词方案；连接后支持素材上传、预检报价与浏览器确认生成。"
---

# 视频变身：主角与场景替换

## 在插件中的位置

本技能处于阶段 ②（视频变身 `mode="video"`），适合已有 4–1200 秒动作原片并希望替换主角或场景的需求；若要做音乐卡点转场请用「卡点变身」，若要口播/文案驱动请用「口播与文本变身」，若主诉求是换服装请用「服装变身」。

## 不连接也能完成

本技能不依赖 AIBeSee 连接即可独立交付：按 [独立交付模板](references/standalone.md) 的「主角与场景变身方案」输出原视频筛选标准、整人/面部替换建议、正脸与场景选图要点及 ≤500 字提示词草稿。未连接时直接交付，末尾一句话提示连接后可真实报价并生成成片。

## AIBeSee 连接（可选增强）

- MCP 服务：「AIBeSee 创意视频工作室」（本插件内置的 MCP 服务 `aibesee`）
- 来源：随本插件安装的远程 MCP（https://jimeng.yunzhi-union.cn/aibesee-open/mcp）
- 认证方式：OAuth 2.0，微信扫码登录本人 AIBeSee 账号，授权本身不扣点数
- 用途：管理素材、预检输入、查询实时报价并生成浏览器确认单
- 未连接时：按上一节的独立交付完成任务

执行前先按 [AIBeSee 连接就绪检查](references/readiness.md) 判断连接状态，全程遵守 [通用规则](references/rules.md) 与 [授权规范](references/oauth.md)。

## 执行步骤

1. **确认参数组合**：明确源视频（4–1200 秒 MP4）、替换方式（`person` 整人或 `face` 面部）、是否换人（`huanren`）、是否叠加换景（`huanjing` + `scene_asset_id`）及可选 `prompt`（≤500 字）。
2. **准备素材**：按 [素材上传与导入](references/materials.md) 复用人物库（用 `image.id`）/视频库，或通过 `prepare_image_upload` 浏览器直传原图、`parse_video_link` + `import_video_link` 导入分享链接。
3. **预检与实时报价**：按 [生成与确认](references/generation.md) 调用 `check_generation_inputs(mode="video")` 与 `get_cost_preview`，展示预计点数与当前余额（余额不足附 `recharge_link`）。
4. **准备生成与交付交接**：用户确认后调用 `prepare_generation(mode="video")`，将 `confirmation_url` 作为可点击链接交给用户由本人在浏览器亲自确认提交；提交后按 [作品与交付](references/delivery.md) 查进度并交付 `playback_page_url`。
