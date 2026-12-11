@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

REM Portable launcher for the packaged build. It never edits PATH, the
REM registry, a firewall rule or a scheduled task; it only runs Node.

where node >nul 2>nul
if errorlevel 1 (
  echo [dsh-cost] Node.js 22.15 or newer was not found on PATH.
  echo [dsh-cost] Install Node.js from https://nodejs.org/ and run this file again.
  exit /b 1
)

node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=15)?0:1)"
if errorlevel 1 (
  echo [dsh-cost] This build needs Node.js 22.15 or newer.
  node -p "'[dsh-cost] Current version: ' + process.versions.node"
  exit /b 1
)

node "%~dp0bin\dsh-cost-live.mjs" %*
set "CODE=%ERRORLEVEL%"
if not "%CODE%"=="0" (
  echo [dsh-cost] dsh-cost-live exited with code %CODE%.
  echo [dsh-cost] Run "node bin\dsh-cost-live.mjs --help" for options.
)
exit /b %CODE%
