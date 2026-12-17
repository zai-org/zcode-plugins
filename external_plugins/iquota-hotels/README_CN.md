# iquota-hotels

通过 [iQuota](https://iquota.io) 远程 MCP 服务查询并预订独立酒店、公寓和别墅的实时价格与空房。直接向业主预订，到店付款，0% 佣金。

目前收录的住宿很少，均在西班牙。当前列表见 https://iquota.io/.well-known/hotel.md。

## 功能

- 声明一个 `iquota` MCP 服务（Streamable HTTP，`https://iquota.io/mcp`，无需 API key），提供以下工具：`search_hotels`、`get_hotel`、`check_rate`、`book_hotel`、`get_booking` 和 `cancel_booking`。
- 内置 `book-independent-hotels` Skill，告诉智能体预订流程：搜索、确认价格、向旅客展示全部条件，只有在旅客明确确认后才预订。

## 安装与启用

1. 安装插件，无需任何配置或 key。
2. 开启新会话——`iquota` MCP 服务随插件一同启用。
3. 例如提问："帮我找 2027 年 6 月 10 日至 14 日、两位成人在 Zahara de los Atunes 的公寓"。

如需在不影响真实住宿的情况下测试预订，请以目的地 `demo` 搜索：该处的预订均为测试预订。

## 网络访问、依赖与副作用

- 每次工具调用都会把请求（目的地、日期、人数；预订时还包括旅客姓名、邮箱和电话）发送到 iQuota 运营的 `https://iquota.io/mcp`。隐私政策：https://iquota.io/privacy
- `book_hotel` 会向住宿发出真实的预订请求；`cancel_booking` 返回旅客本人取消预订的页面。智能体必须先获得旅客的明确确认。
- 从不索取银行卡信息：旅客到店付款。
- 本插件不写文件、不注册 Hook，不执行任何本地命令或进程。

## 第三方组件

| 组件 | 许可证 | 来源 |
| --- | --- | --- |
| iQuota MCP 服务 | 托管服务，免费使用 | https://iquota.io/developers |

插件本身采用 MIT 许可证。联系方式：hello@iquota.io
