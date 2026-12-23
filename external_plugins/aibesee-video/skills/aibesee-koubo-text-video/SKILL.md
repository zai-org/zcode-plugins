---
name: aibesee-koubo-text-video
description: "新用户免费送 20 点！使用 AIBeSee 口播变身（koubo）或文本变身（text）制作 AI 口播短视频：支持 1 至 1200 字自然口播脚本撰写、≤30 秒参考音频规格与声音授权核验、实时点数报价与浏览器确认生成。未连接时独立交付完整口播脚本包与录音指导。"
---

# 口播与文本变身：音色驱动成片

## 在插件中的位置

本技能处于阶段 ②，覆盖 **口播变身（`mode="koubo"`）** 与 **文本变身（`mode="text"`）**：有动作原视频选 `koubo`，无源视频纯靠文案 + 人物图 + 授权音色成片选 `text`。

## 不连接也能完成

本技能不依赖 AIBeSee 连接即可独立交付：按 [独立交付模板](references/standalone.md) 的「口播与文本脚本包」输出前 3 秒钩子、带停顿标注的分段短句口播稿（1–1200 字）、字数时长换算与 30 秒参考音色录音指导。未连接时直接交付，末尾一句话说明连接后可预检报价并出片。

## AIBeSee 连接（可选增强）

- MCP 服务：「AIBeSee 创意视频工作室」（本插件内置的 MCP 服务 `aibesee`）
- 来源：随本插件安装的远程 MCP（https://jimeng.yunzhi-union.cn/aibesee-open/mcp）
- 认证方式：OAuth 2.0，微信扫码登录本人 AIBeSee 账号，授权本身不扣点数
- 用途：核对带音色的人物库条目、上传授权音频、预检报价并准备生成确认单
- 未连接时：按上一节的独立交付完成任务

执行前先按 [AIBeSee 连接就绪检查](references/readiness.md) 判断连接状态，全程遵守 [通用规则](references/rules.md) 与 [五种模式](references/modes.md)。

## 执行步骤

1. **分流 `koubo` 与 `text`**：核对用户选择；文本变身须确保 `script` 为用户最终确认的 1–1200 字原文（不擅自篡改事实），估算成片 ≤300 秒；参考音频须 ≤10 MiB、≤30 秒（MP3/WAV/M4A）。
2. **声音授权与素材准备**：按 [素材上传与导入](references/materials.md) 复用人物库中的 `image.id` 和 `audio.id`，或取得 `material_consent=true` 与 `voice_consent=true` 后上传授权音频，严禁冒用未经授权的他人音色。
3. **预检与实时报价**：按 [生成与确认](references/generation.md) 调用 `check_generation_inputs` 与 `get_cost_preview`，展示预计点数与余额（余额不足附 `recharge_link`）。
4. **确认生成与交付**：用户确认后调用 `prepare_generation`，交付 `confirmation_url` 并提醒用户在浏览器勾选素材授权及“声音克隆及生成使用授权（1.0）”后提交；提交后按 [作品与交付](references/delivery.md) 查询并交付 `playback_page_url`。
