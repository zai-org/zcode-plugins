---
name: zcode-tps-monitor
description: Token 输出速率与吞吐监控。当用户问 tok/s、token 速率、生成速度、TTFT(首 token 延迟)、TPS/QPS 或想看实时监控大屏时使用。
---

# TPS Monitor(token 速率 + 业务吞吐)

两类指标:

- **Token 输出速率(真实)** — 从 ZCode 自身 usage 数据库(`model_usage` 表)计算:每轮的 tok/s、输出 token 数、生成耗时、TTFT、会话平均/峰值。用户问"生成速度/token 速率/tok/s"时用这个。
- **业务 TPS(demo/remote)** — 未配置接口时为演示数据;配置 `metrics_url` 后为真实业务吞吐。

## 取数方式

1. Token 速率(推荐,真实数据):
   ```
   node <插件目录>/scripts/token-rate.mjs                  # 最近一次请求 + 会话统计
   node <插件目录>/scripts/token-rate.mjs --turn --current # 最新一问(本问)即时统计
   node <插件目录>/scripts/token-rate.mjs --json           # JSON
   ```
   可设 `ZCODE_SESSION_ID` 环境变量只统计当前会话;钩子已自动这么做。
2. 业务 TPS:MCP 工具 `tps_snapshot`/`tps_watch`,或 `node <插件目录>/scripts/collect.mjs [--watch N]`。
3. 实时大屏(浏览器,**多会话泳道**:每个会话一条泳道与三态状态,右侧聚焦会话详情,每秒刷新):
   ```
   node <插件目录>/dashboard/server.mjs   # http://127.0.0.1:7423
   ```
   命令行等价总览:`node <插件目录>/scripts/token-rate.mjs --sessions`(一行一会话)。
4. macOS 悬浮窗(置顶常驻小窗,每秒刷新,生成中/空闲/无数据三态):
   ```
   bash <插件目录>/dashboard/overlay/start-macos.sh   # 一键启动,默认 http://127.0.0.1:17873/
   ```

## 展示规范

- 中文回复,指标用表格或列表;token 速率需注明模型名;TTFT 明显偏高(>5s)或速率骤降时可一句简评。
- demo 模式的业务 TPS 要主动标注,并提示可配置 `metrics_url`。
