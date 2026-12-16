@echo off
chcp 65001 >nul
title AgentHub
cd /d "%~dp0app"
where node >nul 2>nul
if errorlevel 1 (
  echo 没有找到 Node.js。AgentHub 需要 Node.js 22 或更新的版本，装好以后再双击这个文件。
  pause
  exit /b 1
)
node server.mjs %*
if errorlevel 1 pause
