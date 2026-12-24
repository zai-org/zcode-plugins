# SuperSwarm

[English](README.md) · [源项目](https://github.com/Qiyuanqiii/super-swarm)

让 ZCode 子智能体分工，在同一张看板上跟踪任务依赖和每次交付的复核结果。上游返工时，SuperSwarm 自动重开受影响的下游任务，保留其他任务的复核结果。

## 先试试看板

在插件市场安装 **SuperSwarm**，启用 `team` MCP 服务。请确保 ZCode 能从 PATH 找到 Node.js 24 或更新版本。新建会话，在侧栏选择 **SuperSwarm**。这里的示例只在内存运行，不读取项目，也不调用模型。打开依赖图或回放事件，可以看到复核员退回初稿、验收修订版的过程。

在包含 README 和 package.json 的项目中输入以下指令，即可试一次只读协作。

```text
/swarm 请两位成员分别核对 README 和 package.json 中的安装步骤，再请独立复核员对照原文件验收。全程不要修改文件。
```

| 命令 | 用途 |
| --- | --- |
| `/swarm demo` | 通过对话工具打开隔离示例 |
| `/swarm board` | 查看当前看板并获取本机私有链接 |
| `/swarm status` 或 `/swarm tasks` | 查看进度或任务清单 |
| `/swarm list` | 列出当前工作区的协作记录 |

主控把任务交给 `super-swarm:worker`。独立的 `super-swarm:verifier` 在新上下文里对照需求与原始产物复核。只有针对当前版本的结论才生效。要继续私有协作，请保留主控会话。仅能看到列表的会话无法据此取得看板权限。

## 权限与数据

- 对话命令使用当前 ZCode 模型，可能消耗模型额度。并行分工需要 Agent 和本地 MCP 工具权限。宿主提供 SendMessage 时，可用它传递后续消息。文件范围用于协调分工，文件与终端操作受 ZCode 权限控制。
- ZCode 通过标准输入输出启动 `node server.mjs`。插件没有 Hook、遥测、独立 API 密钥、云账号或对外 API 请求。成员可以使用你在 ZCode 中授权的工具和服务。浏览器看板在 MCP 进程运行期间使用 `127.0.0.1` 的随机端口。
- 真实任务、消息、证据与复核记录写入 ZCode 分配的数据目录中的 `boards.sqlite`。请勿分享数据库、邀请、角色密钥或看板链接。浏览器在本机保存显示偏好。
- 找不到面板时，检查 Node.js 和 MCP 连接，再新开会话。从本地版切换时只启用一份插件。市场版可能使用独立的数据目录，请保留旧数据直至确认切换成功。

## 来源与许可

SuperSwarm 是独立社区项目。插件代码采用 [MIT 许可](LICENSE)。MCP Apps SDK 及所用依赖的版本和许可随安装包附在 `dist/THIRD_PARTY_NOTICES.txt`。

**头像与表情须署名，不可商用。** GLM 狐娘的原角色设计与立绘作者是 [ZipZipPipe](https://space.bilibili.com/4168597)。原图见 [B 站图集第 3 张](https://www.bilibili.com/opus/1233069202138464289) 和 [Pixiv《AI娘化》第 7 张及使用条件](https://www.pixiv.net/artworks/148186519)。

本插件沿用 [SuperSwarm 的重绘头像与验收表情](https://github.com/Qiyuanqiii/super-swarm/tree/v2.2.0/zcode/zcode-swarm/ui)，制作时另参考了 [AI 萌化百科的 GLM 三视图](https://github.com/SelinLee/ai-moe-atlas/blob/a3b0e05ddfb54d91961ee7f3c8ad57578a5332e1/public/generated/super-chibi-v1/glm/turnaround-v1.png)。原图和三视图均未打包。[图鉴的许可说明](https://github.com/SelinLee/ai-moe-atlas/blob/a3b0e05ddfb54d91961ee7f3c8ad57578a5332e1/LICENSE)将角色美术排除在其代码许可之外。本插件的 [MIT 许可](LICENSE) 也不涵盖角色图。
