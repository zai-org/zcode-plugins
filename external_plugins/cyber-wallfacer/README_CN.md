# Cyber Wallfacer（面壁者）ZCode 插件

蓝队优先的白盒 AI 安全 Agent，提供零第三方运行时依赖的 stdio MCP Server 与配套技能手册，支持逆向攻击链推演、`LayeredAnchor` 机械防幻觉验证与隔离沙箱闭环证明。

## 依赖安装

- Python 3.10+
- 零第三方依赖安装 CLI / MCP 入口：

```bash
pip install cyber-wallfacer
```

可选扫描器（`semgrep`、`trivy`、Docker、云/WAF/EDR 快照）均非必需；缺失层可通过 `disabled_layers` 优雅降级。

## 包含组件

- **MCP Server（`.mcp.json`）**：以 `stdio` 模式启动 `wallfacer mcp --allow-root .`，并预设 `timeoutMs: 180000`（3 分钟）以避免长流水线调用超时。暴露 10 个正交工具，覆盖工作区初始化、图谱查询、锚点校验、逆向推演、Choke Point 排序、隔离沙箱探测与闭环证明。
- **Skills（`skills/`）**：
  - `wallfacer`：白盒蓝队安全工作流手册（含 `_state` 状态游标、CLI 退路与超时护栏说明）。
  - `wallfacer-collect`：只读产物导出与开放标准（SARIF / CycloneDX / OCSF / IaC IR / Gateway IR）接入指南。

## 网络、权限与副作用说明

- **默认完全离线**：本地引导、静态对齐与 `local_rule` 推演**不发起任何外网请求**。
- **只读与根目录限制**：MCP Server 通过 `--allow-root .` 限制访问范围；采集器保持只读，不修改目标业务源码，不直打生产环境。
- **零明文凭证**：插件内不含任何 API Key 或 Token；如可选启用隔离靶场或 BYOK LLM，仅引用环境变量名。
- **副作用范围**：仅在用户显式初始化工作区时，于授权工作区目录内写入配置与审计产物。

## 链接

- 仓库：https://github.com/kentzjh-cmd/cyber-wallfacer
- 许可证：MIT
