# Etch

[English](./README.md)

**忆刻，让你的AI记住你。**

Etch 是 Etchion 出品的 AI 记忆组件，为 AI 助手与编程 Agent 提供跨会话的长期记忆。宿主 AI 通过标准 MCP 工具读写记忆，没有审批队列；在支持 hooks 的宿主里，相关记忆会自动注入。Etch 本地优先，同步到你的其他设备是可选项，并且同步内容在离开设备前完成加密。

- **跨会话记得住。** 偏好、约束、项目事实、决定与经验会从一个会话保留到下一个，不用每次重新交代背景。
- **相关时想得起。** 在支持 hooks 的宿主里，相关记忆会以确定性方式自动注入，形式是参考数据而非指令；也可以随时按需搜索。
- **本地优先，账号可选。** 不注册即可使用。记忆数据存放在本机的 `~/.etch`，Etch 不会上传原始对话记录。
- **需要时加密同步。** 注册后，记忆条目可以加密同步到你的其他设备，服务器不保存明文记忆、密码或恢复码。
- **可治理。** 每条记忆都能纠正、遗忘、恢复、查看修改历史；需要时可暂停或设置排除。

## 本地优先与收费说明

Etch 采用「本地优先」设计：无需注册账号，即可免费使用全部本地功能，数据默认保存在本地设备。注册并验证邮箱后，即可开启云同步服务。即使未来云服务调整为收费模式，本地功能与本地数据也将始终保持免费、安全，且可完整访问。

## 安装（ZCode 插件）

Etch 是面向 Windows 64 位的 ZCode 插件。在 ZCode 插件市场搜索 `Etch` 安装并启用。插件自带便携运行时，不需要另外安装 Python。不注册账号也可以使用全部本地功能。

## 可选：连接账号（开启云同步）

1. 新建任务，运行插件命令 `connect-memory`，或直接对 AI 说“连接 etch 记忆账号”。
2. Etch 控制台会在 ZCode 侧栏面板中打开，注册新账号或登录已有账号。（不支持面板的宿主会改为在浏览器打开绑定 `127.0.0.1` 的本地页面。）
   - 默认恢复方式为**托管恢复（hosted）**：换设备/忘记密码用邮箱 + 密码恢复；
   - **严格 E2E（strict）** 为高级可选项，恢复码只显示一次，请立即离线保存；strict 模式下服务器拿不到密钥。
3. 按页面提示完成邮箱验证码验证，控制台显示连接成功后，回到 AI 对话。

账号密码只在本地连接页输入，不要在聊天中提供密码。

## 日常使用

- 正常对话即可：AI 在需要时调用记忆工具；插件 hooks 会自动注入使用说明、召回相关记忆，并暂存本轮原文对话记录到本机。
- 管理记忆：运行插件命令 `manage-memory`，或对 AI 说“管理记忆”，在控制台面板中搜索、纠正、遗忘、恢复记忆、查看修改历史、查看同步状态、生成新设备配对令牌。
- 连接账号后，记忆条目会加密同步到你的其他设备；原始对话记录只留在采集它的设备本地。

## 插件运行内容

- **MCP server**：`etch`（stdio），由随插件分发的 `runtime/python.exe -m etch.mcp` 启动，提供 14 个本地记忆工具。
- **Hooks**：`SessionStart` 注入记忆使用说明；`UserPromptSubmit` 本地只读召回注入；`Stop` 将本轮原始对话记录暂存到本地。hooks 在本机调用随插件运行时的 `etch hook session|prompt|stop`，fail-open、不调用外部模型、不访问网络。
- **Commands**：`connect-memory` 与 `manage-memory` 调用 MCP 工具 `open_web_console`，在 ZCode 侧栏面板中打开 Etch 控制台。控制台由本地 `127.0.0.1` 提供服务并带随机访问令牌，跟随 ZCode 的浅色/深色主题。
- **本地运行时**：随插件分发的 Windows 便携 Python 3.11 运行时及 `cryptography`、`cffi`、`pycparser`、`click`、`colorama`；不要求系统安装 Python 或 Node.js。

## 数据、网络与隐私

- 本地数据目录为 `~/.etch`（记忆库、本地密钥、账号绑定）；卸载插件不会删除它，彻底清除需手动删除该目录。
- 本地模式下记忆不会上传，原始对话记录只保存在产生它的设备上。
- 连接账号后，记忆条目加密同步到你的其他设备；服务器不保存明文记忆、密码或恢复码；strict 模式下服务器拿不到密钥。
- Etch 自身不发送遥测，也不调用外部模型；记忆由你正在使用的宿主模型写入。
- 插件仅在连接账号/同步流程中向 `https://sync.etchion.dev` 发起 HTTPS 请求；本地控制台只监听 `127.0.0.1` 并带随机访问令牌。

## 副作用

- 写入 `~/.etch`（SQLite 数据库与本地设置）。
- 运行 `connect-memory` / `manage-memory` 时在 `127.0.0.1` 启动带随机令牌的短生命周期本地 Web 服务。
- 运行随插件分发的 Python 运行时以提供 MCP server 与 hooks。

## 系统要求

- **操作系统**：Windows 64 位（随插件运行时目前仅支持 Windows）。
- **宿主**：支持 MCP 的 AI 助手或编程 Agent；自动召回需要支持 hooks 的宿主，目前为 ZCode 与 DSH 提供插件封装。

## 文档与开发

- 接入说明：<https://github.com/etchion/etch/blob/main/docs/hosts/zcode.md>
- 用户文档：<https://github.com/etchion/etch/blob/main/docs/user/hosts/zcode.md>
- 源码仓库：<https://github.com/etchion/etch>

插件由 Etch 仓库的 `scripts/build_zcode_plugin.py --package` 构建，构建产物不提交到主仓库。

## 许可证

Apache-2.0。见 [LICENSE](LICENSE)；随插件分发的第三方组件许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 与 `runtime/LICENSES/`。
