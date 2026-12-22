# MatchSystems AML

MatchSystems AML 在 ZCode 里检查加密钱包地址或区块链交易，并报告反洗钱风险。结果包括 0 到 100 的评分、风险等级和发现的风险类别。地址检查和交易检查支持比特币、以太坊和波场。使用 Match Systems 账号登录，发起检查时请说明是哪条区块链。

一次完成的检查会使用登录账号上的一次检查。结果是风险提示，不是法律、制裁或合规决定。

## 插件会访问什么

插件只注册一个远程 MCP 服务器，不在本机启动进程。

- 端点：`https://mcp.matchsystems.com/mcp`
- 传输：HTTP（Streamable HTTP）。不设置 `Authorization` 头，以便 ZCode 启动浏览器 OAuth。
- 登录：在 `https://mcp.matchsystems.com` 完成 OAuth。不需要 API 密钥，也不使用固定 bearer。
- 插件把区块链名称以及钱包地址或交易哈希发送到该服务器。Match Systems 把结果保存在登录账号中，之后可以在检查历史里打开。
- 用户要求付款链接时，链接打开 `https://payments.matchsystems.com`。付款在那里完成，而不是在 ZCode 里。

## 工具

- `check_address_risk` 评估一个钱包地址，网络为 `btc`、`eth` 或 `tron`。
- `check_transaction_risk` 评估一笔交易哈希，网络为 `btc`、`eth` 或 `tron`。
- `get_risk_categories` 返回类别列表和建议上限。
- `get_credits` 返回登录账号剩余的检查次数。
- `create_checkout_link` 只在用户要求时创建付款链接。
- `get_payment_status` 读取登录账号某一订单的状态。

必须说明网络。插件不会猜测网络。

## 技能

- `screen-address` 检查一个钱包地址，并把结果与建议的类别上限比较。
- `screen-transaction` 用同样方式检查一笔交易哈希。
- `aml-report` 检查一份已确认的地址列表，并写出一份摘要。每个完成的地址检查使用一次检查。超过三个地址时，技能会先请用户确认。

## 安装并登录

1. 从插件市场安装。
2. 打开设置，然后打开 MCP Servers。
3. 在 MatchSystems AML 一行选择 Open authorization，并在浏览器中完成登录。
4. 发起检查时说明是哪条区块链。例如：检查这个以太坊地址的反洗钱风险：`0x3711570B68fb01d51713Fc45347d2F1390cb2364`。

ZCode Desktop 3.15.1 有一个未修复的问题：需要 OAuth 的 HTTP 服务器可能始终不出现 Open authorization 按钮（`zai-org/zcode-plugins` issue 88）。如果该行一直停在等待授权且没有按钮，问题在这个桌面版本，不在本插件。本插件把服务器声明为 `type: http`，且不带 `Authorization` 头，这正是 ZCode 用来提供该按钮的配置。

## 条款

使用服务须遵守[条款](https://matchsystems.com/terms)和[隐私政策](https://matchsystems.com/privacy-policy)。反洗钱声明：<https://matchsystems.com/aml-cft-policy>。支持：info@matchsystems.com。

`assets/matchsystems-aml/icon.png` 中的图形是 Match Systems 标志。
