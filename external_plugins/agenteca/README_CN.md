# Agenteca

[English](./README.md)

无需离开 ZCode，即可从 [Agenteca](https://agenteca.org) 目录中搜索、查看、安装和更新 AI 智能体包（技能、智能体、命令、钩子、MCP 服务器）。任何改动在写入之前都会先以计划的形式展示给你。

## 功能

- 声明 `agenteca` MCP 服务器，托管于 `https://agenteca.org/mcp`。它只读取公开目录：`catalog_search`、`package_info`、`catalog_uses` 和 `catalog_packs`。无需账号，也无需密钥。
- 内置 `hub` 技能。可以对智能体说 `/hub search <关键词>`、`/hub info <包名>`、`/hub install <包名>`、`/hub packs`（按职业整理好的扩展包，用 `/hub install pack:<名称>` 安装）、`/hub update`、`/hub remove <包名>`、`/hub list` 或 `/hub outdated`，也可以直接让它查找或安装某个技能、智能体或 MCP 服务器。

## 安装流程

安装、更新和移除都通过开源的 Agenteca 命令行工具 `ahub` 完成（Apache-2.0，[Agenteca/agenteca-cli](https://github.com/Agenteca/agenteca-cli)）：

1. 智能体运行 `npx -y @agenteca/cli@0.8.6 add <包名> --tool zcode --dry-run --json`，此时不会写入任何内容。
2. 它会向你展示完整计划：接收该包的工具、写入或删除的每个文件、修改的每项配置、每个钩子和 MCP 服务器及其确切命令，以及安全扫描结果。
3. 只有在你同意之后，它才会用 `--yes --expect-plan <planHash>` 运行同一命令：严格按该计划执行，若有任何变化则停止。

每个包在安装前都会经过扫描（隐藏的 Unicode 字符、直接执行的下载、编码后执行的命令等），发现严重问题时会阻止安装。你手动修改过的文件，未经你逐个同意绝不会被覆盖。

## 网络访问、依赖与副作用

- **网络**：搜索内容和包名会发送到 `agenteca.org`。首次使用时，`npx` 会从 npm 仓库下载 `@agenteca/cli`；之后 `ahub` 会从包的 git 仓库（在托管平台支持时只下载所需的文件夹）或目录中读取所选的包。
- **依赖**：Node.js 22 或更高版本（用于 `npx`）以及 `git`。
- **命令**：技能只会按你的要求，在项目文件夹中运行 `npx -y @agenteca/cli@0.8.6 …`。ZCode 会在每条命令执行前征求你的同意。
- **文件**：安装会把包的文件写入你的项目（使用 `-g` 时写入用户目录），放在 ZCode 读取的路径下（`.agents/skills`、`.zcode/agents`、`.zcode/commands`、`.zcode/config.json`），并写入 `apm.yml` 和 `apm.lock.yaml`，以便之后干净地更新或移除。
- **安装计数**：安装完成后，`ahub` 可能会向目录发送一条匿名计数（包名、版本、工具）。首次发送前会先告知你；可用 `npx -y @agenteca/cli@0.8.6 config set install-count off` 关闭。
- 插件本身不注册任何钩子。

## 第三方组件与许可证

| 组件 | 许可证 | 来源 |
| --- | --- | --- |
| `hub` 技能和插件清单 | Apache-2.0 | https://github.com/Agenteca/agenteca-zcode |
| `@agenteca/cli`（`ahub`） | Apache-2.0 | https://github.com/Agenteca/agenteca-cli |
| Agenteca MCP 服务器（`agenteca.org/mcp`） | AGPL-3.0（服务器代码） | https://github.com/Agenteca/agenteca-server |

从目录安装的包保留各自的许可证，可在每个包的页面上查看。

隐私政策：https://agenteca.org/privacy
