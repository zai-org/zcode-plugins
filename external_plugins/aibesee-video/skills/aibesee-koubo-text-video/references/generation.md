# 预检、实时报价与浏览器确认生成

1. **预检与实时报价（不扣点）**：调用 `check_generation_inputs(mode=..., inputs=...)` 和 `get_cost_preview(mode=..., inputs=...)`，核对素材可用性、时长、多卡点分段及实时点数，同时展示当前余额（`get_balance` 的 `points.remaining`）。明确说明预检不代替原后端最终审核。
2. **余额不足处理**：若 `enough == false`，原样附上工具返回的 `recharge_link` 或调用 `get_website_entry(section="recharge")` 给出官网充值页链接，说明用户在网页点击充值后扫码到小程序完成付款；也可调用 `get_invitation_summary` 查看邀请活动。充值完成后重新调用 `get_balance` 核对。
3. **准备生成与浏览器本人确认**：用户确认方案与报价后，调用 `prepare_generation(mode=..., inputs=...)`（需 `mcp:create`），将返回的 `confirmation_url` 作为可点击链接交给用户，并附带 `request_id`。
   - 明确说明：仅拿到 `request_id` 与确认链接**不会提交任务、不会扣点**。
   - 用户打开链接核对账号、费用与素材，勾选素材授权（口播/文本另须勾选声音授权 1.0）并点击“确认授权并开始生成”后才真正提交；若不想生成可直接点“取消”。
   - 若浏览器未登录，引导点击页面上的“微信扫码登录后继续”，使用同一 AIBeSee 账号扫码后返回原确认单。
4. **链接过期与防重复提交**：先用 `get_local_request(request_id)` 核对真实状态；若为 `uncertain`，先查 `list_works` / `list_work_history` 核实是否已建单，**严禁自动重新提交**。仅确认未提交时，按用户要求重新调用 `prepare_generation`。
