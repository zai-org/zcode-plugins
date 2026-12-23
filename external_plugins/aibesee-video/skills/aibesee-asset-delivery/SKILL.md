---
name: aibesee-asset-delivery
description: "新用户免费送 20 点！管理 AIBeSee 手机人物库与视频库（上传原图、命名入库、改名、换图换音、抖音/TikTok 分享链接导入、库容量查看），查询作品进度与历史、交付同域播放成片链接、解释失败与退款状态、查询余额充值与邀请，以及受网页二次确认保护的安全删除与改昵称。未连接时交付素材规范与成片验收清单。"
---

# 素材库管理与成片交付

## 在插件中的位置

本技能处于阶段 ③，负责全周期的素材库读写、分享链接导入、作品进度跟进、成片播放页交付、失败排查、余额/充值/邀请查询以及受 `mcp:manage` 保护的安全管理操作，**不自动发起新的视频生成**。

## 不连接也能完成

本技能不依赖 AIBeSee 连接即可独立交付：按 [独立交付模板](references/standalone.md) 的「素材管理与成片验收清单」输出人物库/视频库命名复用规范、五维成片验收表与下一版优化建议。未连接时直接交付，末尾一句话说明连接后可实时查进度、播成片和管理素材库。

## AIBeSee 连接（可选增强）

- MCP 服务：「AIBeSee 创意视频工作室」（本插件内置的 MCP 服务 `aibesee`）
- 来源：随本插件安装的远程 MCP（https://jimeng.yunzhi-union.cn/aibesee-open/mcp）
- 认证方式：OAuth 2.0，微信扫码登录本人 AIBeSee 账号，授权本身不扣点数
- 用途：管理人物库与视频库、查询进度与播放页、核实失败退款、查询余额充值与受保护管理
- 未连接时：按上一节的独立交付完成任务

执行前先按 [AIBeSee 连接就绪检查](references/readiness.md) 判断连接状态，全程遵守 [通用规则](references/rules.md) 与 [授权规范](references/oauth.md)。

## 执行步骤

1. **成片查询与播放交付**：按 [作品与交付](references/delivery.md) 使用 `get_local_request` / `get_work` / `list_works` / `list_work_history` 核实进度；仅在 `succeeded` 且有真实链接时交付 `playback_page_url`；链接过期只重查刷新不重新生成；失败调用 `explain_work_result`。
2. **人物库与视频库管理**：按 [素材上传与导入](references/materials.md) 使用 `list_person_profiles`、`list_video_library`、`get_library_item`、`get_library_usage`、`prepare_image_upload`、`save_person_profile`、`rename_person_profile`、`replace_person_material`、`save_video_to_library`、`rename_library_video` 与 `parse_video_link` / `import_video_link`。
3. **余额、充值与邀请**：调用 `get_balance`、`get_recharge_packages`、`list_recharge_orders`、`get_invitation_summary` / `get_invitation_records` / `get_invitation_receipt`；充值务必附 `get_website_entry(section="recharge")` 可点击链接。
4. **高危管理操作（`mcp:manage`）**：删除人物/音频/视频/已结束作品或改昵称，先查列表核对目标，再调用 `prepare_management_action` 返回逐次网页确认链接，绝不批量删除。
