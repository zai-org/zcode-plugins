@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-mangaflow-cli.ps1" %*
exit /b %ERRORLEVEL%
