# ZCode Plugins 参考

<!-- 改编自 Anthropic 的 claude-code-setup（Apache-2.0），为 ZCode 重写 -->

Plugin 是打包好的扩展集合：一个 `.zcode-plugin/plugin.json` 加上若干 skills / commands / hooks / mcpServers / agents。装一个插件等于一次接入多个扩展，所以**能力已被插件覆盖时优先推荐插件**，再考虑手配。

## 获取与管理

- **Settings → Plugin Management**：Installed 管已装，Discover 浏览市场；Discover 页 `+` 可添加市场（GitHub 仓库、Git URL、本地目录、文件）。
- 市场：`zcode-plugins-official`（ZCode 官方）、`claude-plugins-official`（Anthropic 官方，ZCode 兼容其格式，可直接安装）、用户自建。
- **装了 ≠ 启用了**：`~/.zcode/cli/config.json` → `plugins.enabledPlugins["<name>@<market>"]`。已装未启用的，推荐动作是"启用"而不是再装同类。内置插件只能禁用、不能卸载。
- 实时清单：`~/.zcode/cli/plugins/marketplaces/<market>/marketplace.json`（`name`、`description_i18n["zh-CN"]`、`category`）。推荐前查一遍，清单会变，别凭记忆报名字。
- 自己做插件：官方 `plugin-creator`；装不上、组件缺失：`zcode-guide` 的 `diagnosing-plugins`。

## 信号 → 官方市场插件（`zcode-plugins-official`）

| 画像信号 | 插件 | 提供什么 |
|---|---|---|
| `.github/`、PR 流程 | `github` | 基于 gh CLI 的 PR / Issue / Actions 工作流 |
| `.gitlab-ci.yml` | `gitlab` | MR / Issue / CI 工作流 |
| 前端项目、要点页面验证 | `browser-use`、`design` | 内置浏览器操作；设计稿与原型 |
| Web 项目要部署 | `zcode-site` | 改造成云端一键部署包 |
| 支付、鉴权等安全敏感代码 | `mimosa` | 写入前 Hook、Git 门禁、安全扫描 skill |
| 文档产出 | `documents`、`pdf`、`presentations`、`spreadsheets` | Word / PDF / PPT / Excel |
| 交互图表、白板 | `visualize`、`excalidraw` | 对话内交互视图；手绘风格图 |
| Notebook / 数据分析 | `jupyter-notebook` | 侧栏运行 cell |
| Android / iOS | `android-emulator`、`ios-simulator` | 模拟器自动化 |
| 游戏引擎、3D | `godot`、`unity`、`unreal-engine`、`blender` | 对应引擎的开发与调试 |
| 云服务 | `cloudbase-skills`、`alibaba-cloud-cli` | CloudBase；阿里云 CLI |
| 协作工具 | `lark-cli`、`dingtalk-cli`、`wecom-cli`、`tencent-meeting-cli` | 飞书 / 钉钉 / 企微 / 腾讯会议 |
| 金融数据 | `hexin`、`wind`、`tianyancha` | 行情、宏观、企业信息 MCP |
| 要做插件 / 技能本身 | `plugin-creator`、`skill-creator`、`zcode-guide` | 创建、校验、诊断 |
| 要自动迭代实验 | `autoresearch` | 目标 + 度量的自主实验循环 |

Java、Python、Go 等语言专用插件官方市场暂无：语言规范走 skill（例如 `java-rules`、`python-rules` 这类语言规则 skill），代码审查走 subagent。

## 信号 → `claude-plugins-official`（第二来源）

| 画像信号 | 插件 |
|---|---|
| 功能规划、spec 驱动开发 | `feature-dev` |
| 前端设计 | `frontend-design` |
| 提交规范 | `commit-commands` |
| 用自然语言写自动化规则 | `hookify` |
| 写 Claude 兼容插件 | `plugin-dev` |

这些插件按 Claude Code 的约定编写，在 ZCode 里靠格式兼容运行；推荐时提醒用户装后先试一下核心 skill 是否正常触发，不正常的按 `diagnosing-plugins` / `diagnosing-skills` 排查。
