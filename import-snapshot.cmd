@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo [dsh-cost] Node.js 22.15 or newer was not found on PATH.
  exit /b 1
)
node "%~dp0tools\import-dsh-snapshot.mjs" %*
exit /b %ERRORLEVEL%
