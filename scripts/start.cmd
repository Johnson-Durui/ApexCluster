@echo off
setlocal
chcp 65001 >nul
title ApexCluster
cd /d "%~dp0.." || goto :failed

where node.exe >nul 2>&1
if errorlevel 1 (
  echo Node.js 22.12 or newer is needed: https://nodejs.org
  goto :failed
)
node.exe scripts\prepare.mjs
if errorlevel 1 goto :failed
node.exe "node_modules\tsx\dist\cli.mjs" "src\server\main.ts"
if not errorlevel 1 exit /b 0

:failed
echo.
pause
exit /b 1
