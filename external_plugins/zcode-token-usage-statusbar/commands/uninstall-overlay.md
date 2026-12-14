---
description: 从本机 ZCode 桌面客户端卸载悬浮用量状态条（重启客户端生效，此后 hook 不再提示）
---
从本机 ZCode 桌面客户端卸载 zcode-token-usage-statusbar 的悬浮状态条。

执行：用 Bash 运行（插件根目录 = 本命令文件所在目录的上一级）：

    python3 "<插件根目录>/overlay_install.py" remove

解释器依次尝试 `zcode-python`、`python3`、`python`、`py -3`：`zcode-python` 是 ZCode 桌面 3.19.0+ 自带的托管解释器，机器没有独立安装 Python 时（Windows 的 `python3`/`python` 是 Microsoft Store 存根：能启动、退出码 9009、零输出，也没有 `py` 启动器）只有它能跑通；macOS/Linux 用 `python3`。

结果处理：

- 成功（含"当前 asar 未注入"）：告知用户「重启 ZCode 后浮层消失」。卸载会同时移除系统后台 `app.asar` 更新自愈监听并写入豁免标记，SessionStart hook 此后不再提示、也不再自动安装。
- 待收尾（退出码 `3`，输出「卸载已排定」）：ZCode 运行中属预期而不是失败，卸载已受理。豁免标记与收尾监控通常都已就位，以安装器输出为准：输出说明豁免标记未能写入时，告知下次会话启动会自动补写。告知用户完全退出 ZCode（从托盘退出，只关窗口不算）后自动完成，无需重跑；安装器可能弹出监控窗口，请勿关闭。退出重开后浮层仍在时，运行 `/zusage-doctor` 看「待替换包」一行的建议，或重跑同一条命令。
- 失败（其余非零退出码）：把安装器输出原样转述，不宣称已卸载；权限不足时按安装器给出的命令重跑。
- 若用户只是暂时不想看到提示（不想卸载浮层）：改为创建豁免标记即可，不要执行 remove：
  `mkdir -p ~/.zcode/zcode-token-usage-statusbar && touch ~/.zcode/zcode-token-usage-statusbar/.plugin-overlay-optout`
  说明：删除该文件可恢复提示。

用户附加要求：$ARGUMENTS
