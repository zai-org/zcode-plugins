# 免重启临时凭证配置

本页说明如何让当前 ZCode 会话的业务程序使用临时凭证，不强制安装 Python 3。配置完成后由同一业务工具检查并读取，凭证不会注入已经运行的 ZCode 父进程。常规配置见 [ZCode 接入说明](ZCODE.md#本插件的配置步骤)，返回 [标准使用手册](MANUAL.md#环境与凭证配置)。

## 目录

- [适用条件与配置选择](#适用条件与配置选择)
- [macOS 与 Linux](#macos-与-linux)
- [Windows](#windows)
- [检查与业务调用](#检查与业务调用)
- [有效期与清理](#有效期与清理)
- [凭证与文件边界](#凭证与文件边界)

## 适用条件与配置选择

先复用已经可用的配置。需要临时配置时可输入：

```text
/360tianyu:setup 配置本次加固的免重启临时凭证
```

| 实际执行环境 | 所需已有能力 | 工具 |
| --- | --- | --- |
| macOS／Linux | Bash 3.2+、`stty`、`mktemp`、`stat`、`date` 等系统命令；独立交互终端 | [Shell 临时配置工具](tools/credentials_session.sh) |
| Windows | 可用且允许执行脚本的 Windows PowerShell 5.1+ 或 Windows 上的 PowerShell；当前用户权限和独立交互终端 | [PowerShell 临时配置工具](tools/credentials_session.ps1) |
| SSH／WSL／容器等 | 用户须在实际执行业务的同一系统和用户下操作，引用目录对业务工具可见 | 按实际系统选择；不自动复制本机凭证 |

这两种工具均使用系统已有能力，不依赖 Python、Node.js 或第三方模块。Agent 先核实实际安装路径、解释器、运行权限和执行环境，再提供完整命令。不能满足条件时说明临时方式不可用，提供原有的 [平台配置方式](skills/360tianyu/references/credentials.md#按平台选择配置方式)，不安装解释器、提权或绕过执行策略。Windows PowerShell 或脚本执行受限时按 [执行环境约定](skills/360tianyu/references/execution-environment.md#windows-命令环境) 切换到 cmd 处理可做的操作；cmd 回退本身不提供私密输入，也不能据此声称临时配置成功。

仅配置所需分类：加固为 `hardening`，检测及其 AI 解读为 `detection`；两类都需要才使用 `both`。API ID 和 API KEY 均由用户在独立本机终端隐藏输入；不在聊天、Agent 工具终端或命令参数中填写实际值。

## macOS 与 Linux

1. Agent 先核实实际 Bash 和插件路径。下面只说明结构；给用户前须替换插件路径占位符，并按本机终端正确引用。
2. 用户保留当前 ZCode，打开独立的系统终端，运行已准备的命令：

```sh
bash "<插件安装目录>/tools/credentials_session.sh" create hardening
```

3. 按提示输入本次分类的 ID 和 KEY，每次按回车。两项均隐藏，不接受管道或重定向输入。工具在当前用户的系统临时位置建立独立目录，目录权限为 `700`，文件为 `600`，输入按原值保存，不作为脚本求值。
4. 回到当前 ZCode，只回复“已配置”及工具显示的临时引用目录。目录路径不含凭证值，可以用于检查与调用；不要发送目录内的文件、截图或完整终端记录。

Shell 临时文件会短暂包含明文凭证，访问限制不等于加密；不将它放入工作区、版本库或报告附件。Bash 隐藏输入依据 [GNU Bash `read` 说明](https://www.gnu.org/software/bash/manual/html_node/Bash-Builtins.html)。

## Windows

1. Agent 按执行环境规则确认 PowerShell 和脚本执行可用；仅找到程序或探测命令成功不代表 `.ps1` 一定允许执行。为用户准备实际路径和当前可用 PowerShell 的命令，不使用 `-ExecutionPolicy Bypass`。
2. 用户保留当前 ZCode，打开独立的本机 PowerShell 窗口，运行已准备的命令。下面的插件路径交付前须替换：

```powershell
& "<插件安装目录>\tools\credentials_session.ps1" -Action create -Category hardening
```

3. 按提示分别填写 ID 和 KEY，输入会遮蔽。工具仅在当前用户临时位置创建独立目录，关闭该目录的 ACL 继承并只授予当前用户访问；使用当前 Windows 用户的 DPAPI 加密凭证后保存。加密方式见 [Microsoft `ConvertFrom-SecureString` 说明](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.security/convertfrom-securestring?view=powershell-5.1)，输入方式见 [Read-Host](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.utility/read-host?view=powershell-5.1)。
4. 只向当前聊天回复“已配置”和临时引用目录。必须由同一 Windows 用户的实际业务进程读取，不能把加密文件复制给其他用户或机器来代替配置。

脚本或权限受限时不收集输入、不修改策略。使用 [Windows 用户环境变量方式](skills/360tianyu/references/credential-setup/windows.md) 等实际可用路径时，仍按该路径的重启要求操作；不把它描述为免重启。

## 检查与业务调用

Agent 只把用户明确提供的临时引用目录传给随包工具，不读取、搜索或展示其中的凭证文件。缺少目录引用时补问路径，不扫描整个临时目录。检查工具验证目录和文件权限、所有者、业务分类、有效期与非空状态，不联网，也不创建业务任务。

Shell 检查及业务调用结构：

```sh
bash "<插件安装目录>/tools/credentials_session.sh" check "<临时引用目录>" hardening
bash "<插件安装目录>/tools/credentials_session.sh" run "<临时引用目录>" hardening -- "<已核实的业务解释器或程序>" "<已授权的业务脚本>"
```

Windows 对应结构：

```powershell
& "<插件安装目录>\tools\credentials_session.ps1" -Action check -Category hardening -Session "<临时引用目录>"
& "<插件安装目录>\tools\credentials_session.ps1" -Action run -Category hardening -Session "<临时引用目录>" -BusinessScript "<已授权的业务脚本.ps1>"
```

Agent 须填入实际路径；Windows 的业务脚本通过环境读取本次变量，不包含凭证字面值，也不要求 Python。两种 `run` 均在本次业务进程中提供所选分类变量，不改变 ZCode 父进程或用户的长期设置。当前引用不可用时停止该次调用，不能静默改用另一组凭证。Windows 工具在完成后恢复其进程中的原变量；Shell 工具只向业务子进程导出所选分类。

检查只返回分类、字段名、是否可用和到期时间；正常检查退出码为 `0`，已过期为 `1`，用法、权限或运行条件错误为 `2`。配置可读取不等于鉴权、套餐或业务结果已验证。已有 taskId／analysisId 时继续原任务，不因临时凭证到期重新提交任务。

`run` 只包裹已经检查、获准的业务程序；程序从环境读取并使用凭证，输出业务摘要和脱敏错误。文件流直接保存到授权路径，不能通过工具的文本输出传输。工具合并文本输出并遮蔽完整 ID／KEY 值；业务程序仍不得打印认证头、完整环境、凭证片段、编码后的密钥或签名原文。检查与执行全程不使用 `source`、`eval`、`env` 或文件读取工具把凭证送入 Agent 上下文。

## 有效期与清理

临时引用自输入完成起一小时有效。有效期在每次检查或调用开始时核验，到期后拒绝使用并清理该引用；不自动终止已经开始的本地程序或已提交的云端任务。没有后台清理服务，不声称到点一定自动删除文件；任务结束或用户不再使用时应立即清理，取消配置或重启电脑前也可主动清理。

```sh
bash "<插件安装目录>/tools/credentials_session.sh" clear "<临时引用目录>"
```

```powershell
& "<插件安装目录>\tools\credentials_session.ps1" -Action clear -Session "<临时引用目录>"
```

工具只删除当前引用中自己定义的文件并移除空目录，不递归清空系统临时目录。目录内有额外文件、链接、所有者或权限不符合要求时拒绝继续或清理，说明需处理的引用即可，不打印文件内容。下一次使用重新私密输入；临时引用不是新的平台密钥，也不会撤销平台上的长期 ID／KEY。

## 凭证与文件边界

临时引用只允许用于用户明确选择的业务和实际执行环境。系统临时目录例外仅覆盖工具本次创建并返回的独立目录，遵守 [文件边界](skills/360tianyu/references/execution-environment.md#临时文件与辅助脚本)。Agent 可以调用随包工具检查、使用和清理这个引用，但不能直接读其内容或将其作为源包、产物、日志、报告附件上传。

唯一任务报告中的凭证引用使用分类、配置项名称或别名；不保存实际 ID／KEY、密文或凭证文件内容。只在上下文中保留本次引用路径以便调用和清理；临时配置不自动读取 `.env`，不修改 shell 启动文件、用户环境变量、ZCode 全局设置或其他项目。仅查看 `help`、`quickstart` 或主入口欢迎内容时不执行任何配置操作。
