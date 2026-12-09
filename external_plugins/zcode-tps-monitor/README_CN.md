# ZCode TPS Monitor

[English](./README.md)

ZCode 桌面端的整轮 Token 吞吐监控插件。在输入框底部显示当前会话的 `tok/s`，悬停查看整轮统计，点击打开多会话监控面板。

本插件是 [shy3130/zcode-tps-monitor](https://github.com/shy3130/zcode-tps-monitor)（MIT）的社区分支，由 [lblblong](https://github.com/lblblong) 维护。本分支增加了 WSL 桥接、整轮悬停统计和仅整数 TPS 显示。

## 功能

- **底栏速率。** 生成中显示实时估算，完成后显示本轮加权均速；完成读数按会话保存，切换会话或重启 ZCode 后自动恢复。
- **整轮悬停面板。** 显示会话轮数与步数、模型用时、工具调用用时、首 token 平均延迟（TTFT）和整轮输出速度（TPS）。
- **多会话监控面板。** 列出近 24 小时的会话、累计用量和速率曲线，可锁定某个会话查看详情。
- **命令与 MCP 工具。** `/tps` 查看业务 TPS 快照，`/tps-doctor` 检查运行环境；内置 MCP server 提供 `tps_snapshot` 和 `tps_watch`。
- **WSL 远程工作区。** 桌面端在 Windows、会话在 WSL 时，WSL 侧钩子会拉起仅监听回环地址的大屏服务，桌面端扩展按秒轮询远端会话速率。
- **中英文界面。** 悬停面板和监控面板跟随 ZCode 界面语言切换。

## 环境要求

- **ZCode 桌面端 3.18.2 或更高版本。**
- **`PATH` 上的 Node.js 22.13 或更高版本。** 钩子、命令和 MCP server 使用 `node:sqlite`；低于 22.13 的版本可能不提供该模块。
- macOS、Windows 或 Linux。WSL 远程工作区需要在 Windows 和 WSL 两侧都安装本插件。

## 安装

在 ZCode 插件市场中安装 **ZCode TPS Monitor**：

1. 打开 **设置 → 插件管理 → 发现**。
2. 搜索 **ZCode TPS Monitor** 并安装。
3. 重启 ZCode，然后重新发一条消息。

如需在市场发布前测试源码版本，可以把分支添加为自定义市场：

```text
/plugin marketplace add lblblong/zcode-tps-monitor#wsl-bridge
/plugin install zcode-tps-monitor@tps-local-marketplace
```

## 使用

安装后发起一条请求。输入框底部的波形和 `tok/s` 会出现在上下文用量图标左侧。悬停查看整轮统计；点击波形或数字打开监控面板。

| 操作 | 入口 |
| --- | --- |
| 查看业务 TPS 和系统资源快照 | `/tps` |
| 采样业务 TPS 10 秒 | `/tps 10` |
| 检查 Node.js、用量数据库和会话状态 | `/tps-doctor` |
| 在浏览器中打开独立大屏 | `/zcode-tps-monitor:dashboard` |

## 统计口径

| 字段 | 计算方式 |
| --- | --- |
| 底栏 `tok/s` | 生成中显示 ZCode 上报的实时估算；完成后显示本轮加权均速。本轮还没有有效样本时回退到最近一段的保存读数。 |
| 模型用时 | 各段首 token 等待时间与解码时间之和。 |
| 工具调用用时 | 相邻两段之间的空档：上一段完成到下一条请求开始。 |
| 首 token 平均（TTFT） | 本轮各段首字延迟的平均值。 |
| 输出速度（TPS） | 有效段的输出与思考 token 总数除以这些段的解码时间总和。 |

净生成时间不足 200 ms 的段不参与 TPS 计算。所有 `tok/s` 展示均四舍五入为整数；较大数值使用 `k/M/B` 缩写且不带小数位。计算使用原始数据。

ZCode 原生悬停提示只支持纯文本，因此悬停面板用空格对齐，无法渲染圆角卡片或真正的右对齐表格。

## 配置

- **用量数据库。** 默认以只读方式读取 `~/.zcode/cli/db/db.sqlite`；可用 `ZCODE_USAGE_DB` 指定其他路径。
- **业务 TPS 接口。** 在插件设置中填写 `metrics_url`，指向返回 JSON 的 HTTP 接口；留空则使用内置演示数据。Agent 可通过 MCP 工具查询。
- **报告格式。** 可选配置 `~/.zcode/tps-monitor.config.json` 中的 `statsFormat`，控制手动报告的包裹样式、分隔符、时钟和走势条长度。
- **WSL 桥接。** 在 WSL 中默认开启；设置 `TPS_BRIDGE=0` 可关闭。`TPS_BRIDGE_PORT` 和 `TPS_BRIDGE_URL` 可覆盖回环端口和轮询地址。

## 权限、文件与副作用

本插件会执行本地 Node.js 代码，启用前请确认以下行为。

- **钩子。** `SessionStart`、`UserPromptSubmit` 和 `Stop` 会运行本地 Node.js 脚本，并在 `~/.zcode/` 下写入会话计时状态：`tps-monitor.last-session.json`、`tps-monitor.sessions/<session-id>.json` 以及临时的大屏 PID 文件。钩子输出仅限 JSON 上下文或消息。
- **用量数据库。** 以只读方式打开 ZCode 的 usage SQLite 数据库，不会写入 ZCode 数据库。
- **速率存档。** 已完成的会话速率保存在插件数据目录的 `rates/<session-id>.json`。
- **大屏服务。** 手动启动或由 WSL 钩子拉起时，大屏仅监听 `127.0.0.1:7423`，空闲 30 分钟后自动退出。可选的 macOS 悬浮窗服务监听 `127.0.0.1:17873`。
- **MCP server。** `mcp/tps-server.mjs` 作为本地 stdio MCP server 运行，提供只读指标工具，不写文件。
- **命令。** `/tps`、`/tps-doctor` 和 `/zcode-tps-monitor:dashboard` 会指示 agent 运行插件脚本或启动大屏。

## 网络访问

- Token 速率功能只读取本地 usage 数据库，不发起外部网络请求。
- 配置 `metrics_url` 后，MCP server 和大屏会请求该地址以获取业务 TPS、延迟和错误率。该地址由用户提供；如非必要，请不要在 URL 中嵌入凭据。
- 大屏和桥接流量都走 `127.0.0.1`。

## 第三方声明与来源

- 代码基于 [shy3130/zcode-tps-monitor](https://github.com/shy3130/zcode-tps-monitor)，采用 MIT 许可证。参见 [LICENSE](./LICENSE)。
- 图标派生自上游项目的 MIT 许可资源。
- 运行时只使用 Node.js 内置模块，不包含第三方运行时依赖。
- WSL 桥接、整轮悬停统计和整数 TPS 显示由 lblblong 维护。

## 开发

源码分支位于 [lblblong/zcode-tps-monitor](https://github.com/lblblong/zcode-tps-monitor) 的 `wsl-bridge` 分支。

```bash
git clone --branch wsl-bridge https://github.com/lblblong/zcode-tps-monitor.git
cd zcode-tps-monitor
node --test
```

## 许可证

MIT，参见 [LICENSE](./LICENSE)。
