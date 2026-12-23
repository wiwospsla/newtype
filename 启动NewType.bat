@echo off
chcp 65001 >nul
title NewType v3 - 自主工程师与大白话治理大脑
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo [提示] 没检测到 Node.js，请先安装 Node 20+ 后再双击本文件。
  pause
  exit /b 1
)
echo [启动中] 正在启动 NewType v3（自动加载标准经验库 + 巡检心跳 + 打开浏览器）...
node tools\start_newtype.mjs
if errorlevel 1 (
  echo [异常] 启动失败，请把上面的报错粘给 AI 的“万能大白话翻译器”。
  pause
)
