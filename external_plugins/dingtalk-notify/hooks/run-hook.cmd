: << 'CMDBLOCK'
@echo off
REM Cross-platform wrapper: runs dingtalk-notify.py with ZCode's bundled zcode-python.
REM On Windows cmd.exe runs this batch section; on macOS/Linux sh skips it via the
REM heredoc above and runs the POSIX section below. No Node or Git Bash required.
REM Every path exits 0 so a missing runtime or failed push never blocks the session.
set "HOOK_DIR=%~dp0"
where zcode-python >nul 2>nul && (zcode-python "%HOOK_DIR%dingtalk-notify.py" & exit /b 0)
where python >nul 2>nul && (python "%HOOK_DIR%dingtalk-notify.py" & exit /b 0)
where py >nul 2>nul && (py -3 "%HOOK_DIR%dingtalk-notify.py" & exit /b 0)
exit /b 0
CMDBLOCK

script_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd) || exit 0
for py in zcode-python python3 python; do
  if command -v "$py" >/dev/null 2>&1; then
    exec "$py" "$script_dir/dingtalk-notify.py"
  fi
done
exit 0
