# ZCode TPS Monitor

[English](./README.md)

ZCode 桌面端的最小化 Token 速率监控：在输入框底部显示当前会话的 `tok/s`，悬停查看本轮整轮统计。不包含斜杠命令、钩子、MCP server 或独立监控大屏。

本插件是 [shy3130/zcode-tps-monitor](https://github.com/shy3130/zcode-tps-monitor)（MIT）的社区分支，由 [lblblong](https://github.com/lblblong) 维护。

## 功能

- **底栏速率。** 生成中显示 ZCode 上报的实时估算，完成后显示本轮均速；本轮还没有有效样本时回退到最近一段的保存读数。
- **悬停卡片。** 显示会话轮数与步数、模型用时、工具调用用时、首 token 平均延迟（TTFT）和整轮输出速度（TPS）。
- **一个刷新命令。** 点击底栏状态位会刷新当前会话的悬停统计。ZCode 的 `composer.status` 槽位必须绑定一个命令，所以这是插件里唯一保留的命令。
- **中英文界面。** 卡片跟随 ZCode 界面语言切换。

## 环境要求

- **ZCode 桌面端 3.18.2 或更高版本。**
- **`PATH` 上的 Node.js 22.13 或更高版本。** 扩展通过 `node:sqlite` 以只读方式查询 ZCode 的 usage 数据库。

## 安装

在 ZCode 插件市场中安装 **ZCode TPS Monitor**：

1. 打开 **设置 → 插件管理 → 发现**。
2. 搜索 **ZCode TPS Monitor** 并安装。
3. 重启 ZCode，然后重新发一条消息。

如需在市场发布前测试源码版本，可以把分支添加为自定义市场：

```text
/plugin marketplace add lblblong/zcode-tps-monitor
/plugin install zcode-tps-monitor@tps-local-marketplace
```

## 使用

安装后发起一条请求。输入框底部的波形旁会显示速率；悬停查看本轮统计。

底栏状态位的显示规则：

- 生成中：ZCode 上报的实时估算
- 完成后：本轮有效段的加权均速
- 本轮没有有效样本：最近一段的保存读数

## 统计口径

| 字段 | 计算方式 |
| --- | --- |
| 底栏 `tok/s` | 生成中显示实时估算；完成后显示本轮均速。 |
| 模型用时 | 各段首 token 等待时间与解码时间之和。 |
| 工具调用用时 | 相邻两段之间的空档：上一段完成到下一条请求开始。 |
| 首 token 平均（TTFT） | 本轮各段首字延迟的平均值。 |
| 输出速度（TPS） | 有效段的 provider `output_tokens` 总数除以这些段的解码时间总和。`output_tokens` 已包含思考 token，不再重复相加。 |

净生成时间不足 200 ms 的段不参与 TPS 计算。所有 `tok/s` 展示均四舍五入为整数，较大数值使用 `k/M/B` 缩写且不带小数位。

ZCode 原生悬停提示只支持纯文本，因此悬停面板用空格对齐，无法渲染圆角卡片或真正的右对齐表格。

## 数据与权限

- 以只读方式打开 `~/.zcode/cli/db/db.sqlite`，不写入 ZCode 数据库；可用 `ZCODE_USAGE_DB` 指定其他路径。
- 已完成的会话速率保存在插件数据目录的 `rates/<session-id>.json`。
- 不包含 hooks、MCP server、斜杠命令、遥测或监控大屏。
- 不发起外部网络请求。
- 唯一保留的命令 `refresh` 只用于满足 `composer.status` 的点击目标要求。

## 第三方声明与来源

- 代码基于 [shy3130/zcode-tps-monitor](https://github.com/shy3130/zcode-tps-monitor)，采用 MIT 许可证。参见 [LICENSE](./LICENSE)。
- 图标派生自上游项目的 MIT 许可资源。
- 运行时只使用 Node.js 内置模块，不包含第三方运行时依赖。

## 开发

```bash
git clone https://github.com/lblblong/zcode-tps-monitor.git
cd zcode-tps-monitor
node --test
```

当前测试 24/24 通过。

## 许可证

MIT，参见 [LICENSE](./LICENSE)。
