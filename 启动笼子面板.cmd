@echo off
chcp 65001 >nul
set "DATA_DIR=%~dp0data"
set "TOKEN_FILE=%DATA_DIR%\warden_token.txt"
echo 正在启动 NewType 外置大笼子（官方 DeepSeek 通道，绝不碰 wuying）...
start "NewType Cage Proxy" cmd /k node "%~dp0cage-app\proxy.mjs" --upstream https://api.deepseek.com/v1 --port 18900 --data-dir "%DATA_DIR%"
timeout /t 2 /nobreak >nul
set "AUTH_TOKEN="
if exist "%TOKEN_FILE%" set /p AUTH_TOKEN=<"%TOKEN_FILE%"
if defined AUTH_TOKEN (
  start "" "http://127.0.0.1:18900/?auth=%AUTH_TOKEN%"
) else (
  start "" "http://127.0.0.1:18900/"
)
