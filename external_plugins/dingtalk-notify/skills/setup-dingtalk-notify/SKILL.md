---
name: setup-dingtalk-notify
description: 配置钉钉提醒插件(dingtalk-notify)。引导用户创建钉钉群自定义机器人、写入 webhook 与加签密钥、可选配置远程控制链接,并发送测试消息验证。当用户说"配置钉钉提醒""设置钉钉通知""钉钉推送 setup""dingtalk notify 配置"时使用。
---

# 配置钉钉提醒(dingtalk-notify)

本插件在 ZCode **等待权限确认**(PermissionRequest)和**回合结束等待输入**(Stop)时,
向钉钉群机器人推送 markdown 卡片。本 skill 引导完成一次性配置。

配置文件固定在 `~/.zcode/hooks/dingtalk-notify.json`(Windows 为
`C:\Users\<用户名>\.zcode\hooks\dingtalk-notify.json`)。**该文件含密钥,绝不提交到任何
git 仓库、绝不粘贴到公开渠道。**

## 步骤

### 1. 检查现状

读取配置文件。若已存在且 `webhook` 非空,询问用户是要重新配置还是仅测试;不要擅自覆盖。

### 2. 引导创建钉钉机器人(用户手动操作)

1. 钉钉里建一个群(建议专建"ZCode 提醒"群;建群后可移出其他成员),或用现有群。
2. 群设置 → 机器人 → 添加机器人 → **自定义(Webhook 接入)**。
3. 安全设置勾选**加签**。
4. 复制 **Webhook 地址**(`https://oapi.dingtalk.com/robot/send?access_token=...`)
   和 **SEC 开头的加签密钥**,粘贴到对话中。

### 3. 可选:远程控制链接

若用户希望卡片带"▶ 打开远程控制"按钮(手机点一下进入本机 ZCode 远程控制台):
让用户在桌面端 ZCode 打开 Web 远程控制对话框,复制其中的链接
(形如 `https://zcode.z.ai/remote/v4?sid=...&mid=...&name=...&app_version=...`),
作为 `remoteUrl` 字段。没有则留空字符串,卡片自动退回纯文本样式。
提醒:该链接含设备配对凭据,同样不外泄;手机首次打开需登录 zcode.z.ai 账号。

### 4. 写入配置

```json
{
  "webhook": "<用户提供的 Webhook 地址>",
  "secret": "<SEC 开头的加签密钥>",
  "remoteUrl": "<可选,远程控制链接或空字符串>",
  "debug": false
}
```

用文件工具写入 `~/.zcode/hooks/dingtalk-notify.json`(目录不存在则创建)。
排障时可临时把 `debug` 设为 `true`,日志在同目录 `dingtalk-notify.log`。

### 5. 发送测试消息验证

用 ZCode 自带的 `zcode-python` 运行插件内脚本(插件安装路径可从
Settings → Plugins 查看;源码目录则为 `<插件根>/hooks/dingtalk-notify.py`):

```bash
echo '{"session_id":"sess_setup_test","cwd":"<当前工作区路径>","hook_event_name":"PermissionRequest","tool_name":"Bash","tool_input":{"command":"echo test","description":"【测试】配置验证"}}' | zcode-python "<插件根>/hooks/dingtalk-notify.py"
```

脚本总是 exit 0;开启 `debug` 后检查日志末行应为 `response 200: {"errcode":0,"errmsg":"ok"}`,
并请用户确认钉钉群收到卡片。常见错误:
- `errcode 310000` → 加签密钥错误或安全设置不是"加签";
- 无日志/无响应 → webhook 为空或网络不通;
- 关键词拦截 → 机器人安全设置误选了"自定义关键词",改用加签。

### 6. 收尾提醒

- hook 在**新会话**启动时加载,配置后重开 ZCode 会话才生效。
- 若用户此前手工在 `~/.zcode/cli/config.json` 配过同名 hook,安装本插件后应删除那段
  `hooks.events` 配置,避免一次事件双份推送(删除前向用户确认)。
- 能力边界:卡片链接只能打开远程控制台首页,不能直达具体会话;agent 的
  AskUserQuestion 多选提问不触发 hook,无法推送。
