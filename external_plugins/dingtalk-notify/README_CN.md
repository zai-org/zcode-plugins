# dingtalk-notify — ZCode 钉钉提醒

[English](README.md)

远程跑 ZCode 任务时,不再无感知干等:**等待权限确认**或**回合结束等你回复**的瞬间,
钉钉群立刻收到一张卡片(项目 / 工具 / 命令摘要 / 会话号 / 时间),可附
**"▶ 打开远程控制"** 按钮,手机点一下即进入这台电脑的 ZCode 远程控制台。

- 零依赖:使用 ZCode 每台机器自带的 `zcode-python`,无需安装 Node 或任何包。
- 跨平台:Windows / macOS / Linux(polyglot 包装器,与官方 design 插件同方案)。
- 尽力而为:推送失败、运行时缺失都静默放行,**绝不阻塞或拒绝会话**。
- 密钥只存本机 `~/.zcode/hooks/dingtalk-notify.json`,不随插件分发。

## 安装

- **官方市场**:设置 → 插件管理 → 发现 → 搜索 `dingtalk-notify`(钉钉提醒)→ 安装。
- **从源码**:获取插件仓库后,设置 → 插件管理 → 添加 → 添加插件市场,粘贴仓库根目录
  (含 `marketplace.json` 的那层),再从该市场安装。

安装后**重开一个 ZCode 会话**——hook 在会话启动时加载。

## 配置

对 agent 说"**配置钉钉提醒**"(触发插件自带的 `setup-dingtalk-notify` skill),
按引导完成:建钉钉群机器人(安全设置选**加签**)→ 粘贴 Webhook 与 SEC 密钥 →
可选粘贴远程控制链接 → 自动发测试消息验证。

手动配置也行,写入 `~/.zcode/hooks/dingtalk-notify.json`:

```json
{
  "webhook": "https://oapi.dingtalk.com/robot/send?access_token=...",
  "secret": "SEC...",
  "remoteUrl": "https://zcode.z.ai/remote/v4?sid=...&mid=...&name=...&app_version=...",
  "debug": false
}
```

- `remoteUrl` 可留空:卡片自动退回无按钮样式。获取方式:桌面端 ZCode 的
  Web 远程控制对话框里复制链接。手机首次打开需登录 zcode.z.ai。
- `debug: true` 时日志写入同目录 `dingtalk-notify.log`,排障后改回 `false`。

## 工作原理

| 事件 | 触发时机 | 卡片 |
|---|---|---|
| `PermissionRequest` | 弹出权限确认对话框 | ⏸ 等待权限确认 + 工具/命令摘要 |
| `Stop` | 回合结束、等待用户输入 | ✅ 回合结束待回复 |

hook 脚本从 stdin 读取事件 JSON → 组装 markdown → 钉钉加签(HMAC-SHA256)→ POST。
任何异常都 exit 0,权限对话框照常弹出,由人正常处理。

## 行为披露

- **网络**:每个事件向 `oapi.dingtalk.com`(用户配置的机器人 webhook)发一次 HTTPS POST。无其他端点、无遥测、无模型/API 依赖。
- **文件写入**:读取 `~/.zcode/hooks/dingtalk-notify.json`;仅当 `debug: true` 时向同目录 `dingtalk-notify.log` 追加日志,目录不存在则创建。不写其他任何文件。
- **命令**:包装器调用自带 `zcode-python`(回退 `python3`/`python`/`py -3`)运行插件内脚本;绝不执行事件输入里的任何 shell 命令。
- **Hook / 副作用**:仅通知。hook 不做允许/拒绝决定,不阻塞会话。无 MCP server。
- **第三方材料**:未捆绑任何第三方代码。MIT 许可。

## 能力边界(当前 ZCode 版本)

- 远程控制链接只能打开**控制台首页**,不能直达某条具体会话(链接是设备级的,
  网页端不读取会话参数);卡片里的项目名+会话号前 8 位帮你快速定位。
- agent 用 AskUserQuestion 提的**多选业务问题不触发 hook**,无法推送,也无法远程代答。
- 推送是单向的;在钉钉里直接"允许/拒绝"需要额外的桥接服务,本插件不包含。

## 安全

- `webhook`、`secret`、`remoteUrl` 都相当于凭据:只存本机用户目录,
  **不要提交进仓库、不要外发**;泄露后在钉钉群机器人设置重置 / 重新生成远程链接。
- 插件源码中不含任何真实密钥。

## 卸载

设置 → 插件管理 → 卸载本插件;如需彻底清理,删除
`~/.zcode/hooks/dingtalk-notify.json`(及 `.log`)。

License: MIT
