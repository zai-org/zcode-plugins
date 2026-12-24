# SuperSwarm

简体中文 | [English](README.md) · [项目主页](https://github.com/Qiyuanqiii/super-swarm)

在 ZCode 里用 `/swarm` 给几个 Agent 分工，再让另一个 Agent 复核。会话侧栏的 **SuperSwarm** 看板会列出每项任务的负责人、进度和历次复核意见。

## 使用

请使用 Node.js 24 或更高版本，以及支持插件面板的 ZCode 桌面版。在插件市场安装并启用 **SuperSwarm**，确认 `team` MCP 服务已连接，然后新建会话。

打开侧栏的 **SuperSwarm** 可以试用内置示例。第一版安装说明写了 `npm ci` 和 `npm start`，却漏了 `package.json` 里的 Node.js 版本要求。回放时可以看到复核员为什么退回第一版，第二版又补了什么。示例在内存里运行，不读项目文件，也不调用模型。

如果项目里有 `README` 和 `package.json`，可以直接试试下面这条命令。

```text
/swarm 照着 README 能把项目跑起来吗？一个 Agent 看安装步骤，一个看 package.json，再请另一个核对两边的说法。只读文件，别执行命令或改代码。
```

| 命令 | 用途 |
| --- | --- |
| `/swarm demo` | 在对话里打开示例看板 |
| `/swarm board` | 打开当前看板，获取本机浏览器链接 |
| `/swarm status` | 查看整体进度 |
| `/swarm tasks` | 逐项查看任务状态 |
| `/swarm list` | 列出当前工作区的协作记录 |

复核意见只对当时提交的版本有效。比如测试任务依赖接口定义，接口任务重新打开时，测试也要重做。其他无关的任务仍保留原来的复核结果。

## 权限和本地数据

- 分工需要 ZCode 的 Agent 工具和本地 MCP 权限，使用当前模型会消耗相应额度。文件读写和命令执行仍由 ZCode 控制。Agent 可以使用你已授权的工具和服务。
- ZCode 通过标准输入输出运行 `node server.mjs`。插件无需额外的账号或 API 密钥，不设 Hook，不收集遥测数据，也不调用外部 API。看板只监听 `127.0.0.1` 的随机端口，MCP 服务退出后链接失效。
- 任务、消息、复核意见和依据保存在插件数据目录的 `boards.sqlite` 中。浏览器在本机保存显示偏好。请勿分享数据库、看板链接、邀请或角色密钥。
- 继续之前的任务时，请回到发起任务的会话。`/swarm list` 只能列出记录。从本地版切换到市场版时，只启用一份插件。两版的数据目录可能不同，请先保留原数据。

如果侧栏没有显示看板，先检查 `node --version` 和 `team` 的连接状态，再新建会话。

## 署名与许可

GLM 狐娘的角色设计和原画由 [ZipZipPipe](https://space.bilibili.com/4168597) 创作。见 [B 站图集第 3 张](https://www.bilibili.com/opus/1233069202138464289) 和 [Pixiv《AI娘化》第 7 张及使用条件](https://www.pixiv.net/artworks/148186519)。**使用头像和表情须注明作者，不可商用。**

[头像和表情](https://github.com/Qiyuanqiii/super-swarm/tree/v2.2.0/zcode/zcode-swarm/ui)由 SuperSwarm 项目重绘，另参考了 [AI 萌化百科的 GLM 三视图](https://github.com/SelinLee/ai-moe-atlas/blob/a3b0e05ddfb54d91961ee7f3c8ad57578a5332e1/public/generated/super-chibi-v1/glm/turnaround-v1.png)。原画和三视图均未打包。

插件的 [MIT 许可](LICENSE) 仅适用于代码。[图鉴的代码许可](https://github.com/SelinLee/ai-moe-atlas/blob/a3b0e05ddfb54d91961ee7f3c8ad57578a5332e1/LICENSE)同样不涵盖角色美术。随包的 `dist/THIRD_PARTY_NOTICES.txt` 列出了 MCP Apps SDK 和相关依赖的许可。
