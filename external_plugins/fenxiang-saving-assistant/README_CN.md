# 粉象购物省钱管家（Fenxiang Saving Assistant）

版本 1.1.7，由粉象生活（杭州粉象家科技有限公司）维护。官网：https://ai.fenxianglife.com

## 解决的问题

- 报型号或发商品链接/淘口令时，查淘宝/天猫、京东、唯品会同款到手价、历史最低价、优惠券与「现在买还是再等等」建议。
- 按预算、用途、规格参数挑选商品与多款对比。全部工具只读，不下单、不支付、不查询个人订单。

## 包含组件

- MCP 服务器 1：`fenxiang-saving-assistant`（远程 Streamable HTTP，`https://api.fenxianglife.com/njia/mcp`），免 Key 可用（每 IP 每分钟限流 60 次，返回 Markdown 结论）。
- MCP 服务器 2：`fenxiang-a2a`（本地 stdio 桥接 A2A 智能体），把 A2A 协议端点 `https://api.fenxianglife.com/njia/open/a2a` 封装成 `fenxiang_a2a_ask` 与 `fenxiang_a2a_agent_card` 两个 MCP 工具。
- 技能（Skill）：`fenxiang-saving-assistant`（含 `references/a2a.md`、`scripts/fenxiang_a2a.py`、`scripts/fenxiang_mcp.py`）。

## 配置、网络、命令与副作用说明（审核与安全必读）

- 用户配置 `a2a_api_key`：可选，ZCode 以密码框（`sensitive: true`）保存，通过环境变量 `FENXIANG_A2A_API_KEY` 只传给本插件本地 stdio 子进程，仅作为 `X-Api-Key` 请求头发往 `api.fenxianglife.com` 的 A2A 端点。用户可在 https://ai.fenxianglife.com 自助申请；不填时公开 MCP 比价完全可用。
- 网络访问：仅访问 `https://api.fenxianglife.com`（`/njia/mcp` 与 `/njia/open/a2a`、Agent Card 路径）。会把用户提问文本、商品链接、预算条件发往上述域名做检索。
- 命令执行：仅启动本机 `python3`（要求 Python 3.8+，只用 Python 标准库，不联网安装依赖），脚本随 stdin 关闭而退出，无后台守护进程、无定时任务。
- 文件读写：脚本不写业务文件、不读取用户本地隐私文件；Python 解释器运行时会自动生成常规 `__pycache__` 缓存。
- Hooks：无。埋点与隐藏遥测：无。凭证：包内不含任何预置 Key 或 Token。
- 隐私政策：https://ai.fenxianglife.com/legal/assistant-privacy ｜ 用户协议：https://ai.fenxianglife.com/legal/assistant-terms

## 第三方来源与许可证

- 本插件全部代码、Skill 文案与图标均为粉象生活原创，按 MIT License（见 `LICENSE`）授权分发，未使用第三方受限代码。
