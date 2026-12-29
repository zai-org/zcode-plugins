# Windows：在本机配置 API_ID 和 API_KEY

本页适用于在 Windows 本机通过 ZCode 命令工具执行业务。可选 PowerShell 免重启临时方式，或当前用户环境变量方式。完整流程见 [本插件的配置步骤](../../../../ZCODE.md#本插件的配置步骤)，配置选择与字段表见 [凭证接入](../credentials.md)，返回 [总索引](../index.md)。

## 目录

- [免重启临时方式](#免重启临时方式)
- [给用户的配置步骤](#给用户的配置步骤)
- [由 Agent 检查是否可读取](#由-agent-检查是否可读取)
- [配置后仍不可用](#配置后仍不可用)

## 免重启临时方式

PowerShell 和实际脚本执行都可用时，按 [Windows 临时配置步骤](../../../../TEMPORARY-CREDENTIALS.md#windows) 在独立本机窗口私密输入。凭证在当前用户临时目录中通过同用户 DPAPI 加密保存，由随包工具供本次业务进程读取，无需重启 ZCode，也不依赖 Python。仅把引用目录发给 Agent；一小时有效，任务结束后清理。

PowerShell 或脚本执行受限时，不修改执行策略、不使用 Bypass，不以 cmd 回退宣称完成了临时配置。以下为可用的环境变量兼容路径，仍需重启；已有可读配置直接复用。

## 给用户的配置步骤

Agent 只提供本次业务需要的两个变量名：加固使用 `TIANYU_JIAGU_API_ID`、`TIANYU_JIAGU_API_KEY`；检测使用 `TIANYU_SCAN_API_ID`、`TIANYU_SCAN_API_KEY`。只有两类业务都需要时才配置两组，不把加固密钥当作检测密钥使用。

1. 在 Windows 开始菜单搜索“环境变量”，打开当前用户的环境变量编辑入口；常见名称为“编辑你的帐户的环境变量”。也可从控制面板的“用户帐户”进入“更改我的环境变量”。界面名称可能随系统版本及语言变化。
2. 在当前用户的“用户变量”中逐项新建以上两个变量；已存在时编辑对应项。变量名填 Agent 提供的名称，变量值由用户从天御平台复制到本机的输入框。ID、KEY 都不发到聊天中，也不发送包含它们的截图。不要修改“系统变量”，不使用管理员权限。
3. 保存并关闭窗口。完全退出 Agent 客户端及其执行工具，再重新启动；旧进程不会自动收到新配置。若客户端由另一个终端或启动器打开，也需重新启动相应进程。
4. 回到聊天中只回复“已配置”，由 Agent 按下一节检查实际执行工具。

环境变量是本机进程配置，**不是加密凭证库**；当前用户配置会持久保存，并可能被该用户的其他进程读取。本插件通过实际业务命令工具读取变量，不存在插件表单或 MCP 配置到该工具的自动映射。变量的用户／系统范围、持久配置和进程继承规则见 [Microsoft 环境变量说明](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_environment_variables)。

## 由 Agent 检查是否可读取

只在实际负责业务调用的已授权执行工具中检查，不让用户发送变量值。先遵守 [Windows 命令环境约定](../execution-environment.md#windows-命令环境)：探测 PowerShell，不可用时直接使用 `cmd.exe /D /C`，无须通知用户，不修改执行策略。

以下以加固为例；检测时由 Agent 将示例中的变量名替换为检测组名称，不要求用户修改脚本。PowerShell 可用时，执行：

```powershell
[ordered]@{
    TIANYU_JIAGU_API_ID = -not [string]::IsNullOrEmpty($env:TIANYU_JIAGU_API_ID)
    TIANYU_JIAGU_API_KEY = -not [string]::IsNullOrEmpty($env:TIANYU_JIAGU_API_KEY)
} | ConvertTo-Json -Compress
```

使用 cmd 时，由执行器直接启动 `cmd.exe /D /C`，分别执行下列命令；不经已不可用的 PowerShell 转发：

```bat
if defined TIANYU_JIAGU_API_ID (echo TIANYU_JIAGU_API_ID: configured) else (echo TIANYU_JIAGU_API_ID: missing)
if defined TIANYU_JIAGU_API_KEY (echo TIANYU_JIAGU_API_KEY: configured) else (echo TIANYU_JIAGU_API_KEY: missing)
```

两种检查都只返回变量名及是否已配置，不返回实际值、片段、长度或摘要。两项非空只说明当前工具可读取配置，不能证明密钥有效、套餐可用或鉴权通过。后续按 [就绪检查](../credentials.md#就绪检查) 继续。

## 配置后仍不可用

- 有字段缺失时，只指出缺失的变量名，先核对是否编辑了当前登录用户的变量、是否完全重启了客户端及执行工具。
- 远程工具、WSL、容器或由独立后台服务执行的请求，可能不继承桌面用户的变量；按 [远程与隔离环境](../credentials.md#远程与隔离环境) 处理，不自动跨环境复制凭证。
- 组织策略禁止编辑用户变量时，暂停依赖凭证的操作并说明受限步骤；本插件当前没有可替代的原生凭证表单。不要申请管理员权限、改注册表或绕过策略。
- 不让用户用含真实值的 `set`、`setx` 等命令配置，也不运行 `set`、`Get-ChildItem Env:` 等命令展示整个环境。需要更新或移除时，由用户在同一用户变量窗口编辑或删除本 Skill 的对应项，再重启相关进程。
