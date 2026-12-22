# 作品查询、成片交付与账户管理

1. **进度查询**：用户确认提交后，先用 `get_local_request(request_id)` 取得作品编号，再用 `get_work(work_id)` 查询进度。查询最近 20 条用 `list_works`；查询更早作品或按日期/模式/状态/关键词筛选用 `list_work_history` 按 `has_more` 翻页（注明时区）。
2. **成片交付**：仅在 `status == "succeeded"` 且有真实成片地址时交付。优先把 `playback_page_url` 以中文标题“播放成片”做成可点击链接，不把原始带签名 OSS 地址当首选卡片，不使用第三方短链。链接过期只重查 `get_work(work_id)` 刷新，**绝不重新生成**。
3. **失败原因与退款核实**：作品失败时调用 `explain_work_result(work_id)` 如实说明失败原因、扣点及 `refunded` 状态；仅当接口明确 `refunded == true` 时说已退款，不承诺退款时间，不自动重提。
4. **充值、订单与邀请查询**：用 `get_recharge_packages`、`list_recharge_orders` 查询套餐与订单（`amount_cents` 可能为估算值）；用 `get_invitation_summary`、`get_invitation_records`、`get_invitation_receipt` 查询邀请状态（不据此声称已邀请或已发奖）。
5. **受保护的管理操作**：删除人物、移除人物音频、删除视频、删除已结束作品、修改账号昵称均须先查列表确认目标 ID/名称，再调用 `prepare_management_action`（需 `mcp:manage`）生成逐次网页确认单，不批量删除、不猜测执行结果。
6. **PC 网页接续**：调用 `get_website_entry(section=..., mode=...)` 返回固定官网入口（`https://jimeng.yunzhi-union.cn/website/#/`），不编造路径、不拼接凭据，网页操作后回到对话重新查询刷新。
