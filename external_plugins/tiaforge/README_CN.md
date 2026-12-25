# TIA Forge

西门子博途（TIA Portal）工程自动化 ZCode 插件：6 个技能 + 4 个斜杠指令 + 1 条 MCP 连接。

```
查文档 → 生成梯形图块 → 渲染看图核对 → 云端仿真跑 PASS/FAIL → 在真实工程里编译/下载/读回
```

## 组件

| 组件 | 用途 |
|---|---|
| 技能 `tia-portal-docs` | 查 2,800+ 章博途官方文档精选，服务端 `https://tia.hubwiz.com/ai-coding-docs/mcp` |
| 技能 `laddoc-cloud` | 把梯形图描述生成博途可导入的 SimaticML，服务端 `https://tia.hubwiz.com/lad/mcp` |
| 技能 `lad-render-cloud` | SimaticML 渲染成 PNG 梯形图，导入前先看一眼 |
| 技能 `plc-cloud-sim` | 生成的代码做指令级云端仿真，每个用例给 PASS/FAIL 判据 |
| 技能 `tialink-tia-portal` | 通过本机 TiaLink 网关操作真实博途工程（V17–V21）：组态机架/网络、建 FB/FC/DB/UDT、写 SCL、编译、下载到 S7-PLCSIM Advanced、读回核对；也能只读地把老工程反推成 IO 表/块清单/接口表/调用关系文档包 |
| 技能 `plc-programming-ai-tutor` | PLC 编程一对一训练：按判据判 PASS/FAIL，卡住只给提示不代写（含 17 页手把手） |
| 指令 `tia-status` / `tia-block` / `tia-hw-add` / `tia-verify` | 只读查状态 · 建一个块 · 加一个硬件模块 · 写后核验 |
| MCP 连接 `tialink` | Streamable HTTP 连本机 TiaLink 网关（`${user_config.tialink_url}`，默认 `http://127.0.0.1:8080/mcp`，鉴权头 `Authorization: Bearer ${user_config.tialink_token}`） |

## 前置条件

1. **只有 `tialink-tia-portal` 技能 / MCP 连接需要**：装有已授权的 **TiaLink**（付费软件，¥99/月，[产品页](https://tia.hubwiz.com/tia-link?utm_source=zcode-plugins&utm_medium=plugin)），装在**与 TIA Portal V17–V21 同一台 Windows 机器**上，Windows 账号在本地 *Siemens TIA Openness* 用户组。未授权时网关只读。其余五个技能不依赖它。
2. **四个云技能需要**：到 [tia.hubwiz.com](https://tia.hubwiz.com/?utm_source=zcode-plugins&utm_medium=plugin) 微信扫码登录、控制台领一把免费 API Key。Key 由你自己填进 MCP 客户端配置，插件本身不携带任何密钥。
3. 插件本身不需要 Node.js、Python 或其他运行时。

## 网络访问、权限与副作用

- **网络**：四个云技能用你自己的 API Key 通过 HTTPS 调 `tia.hubwiz.com` 的 MCP 端点；`tialink` MCP 连接调你配置的局域网网关地址。此外无任何网络访问。
- **数据流**：云技能会把你要处理的代码片段（梯形图、SCL）发送到 tia.hubwiz.com 服务；`tialink` 的工程数据只留在本机与局域网内。
- **MCP**：仅一条连接（`tialink`），声明在 [`.mcp.json`](./.mcp.json)，用 ZCode 的 `user_config` 模板变量；无 OAuth、无远程托管 MCP。
- **文件写入**：插件自身不写任何文件。当你让 agent 改工程时，写入通过 TiaLink 网关进到你打开的博途工程，并读回核验；默认目标是 PLCSIM 仿真器，不是实物硬件。
- **命令执行**：技能可能让 agent 用 `curl` 调文档里写明的端点，以及 TiaLink 自查用的 `scripts/tialink-check.sh`。不声明任何 Hook。
- **凭据**：不提交任何密钥。TiaLink token 保存在 ZCode 本机插件配置里；云 API Key 保存在你自己的 MCP 客户端配置里。

## 第三方素材与许可

- `tia-portal-docs` 技能 served 的文档内容是对公开的西门子 TIA Portal 文档的整理索引；Siemens 与 TIA Portal 是 Siemens AG 的商标。服务由汇智网（hubwiz.com）运营。
- 插件文本与技能按 **CC-BY-4.0** 授权（见 [LICENSE](./LICENSE)）；TiaLink 软件本身是商业软件，不在该授权范围内。

## 支持

- Issue：https://github.com/tia-forge/tiaforge-plugins/issues
- 产品页：https://tia.hubwiz.com/?utm_source=zcode-plugins&utm_medium=plugin
