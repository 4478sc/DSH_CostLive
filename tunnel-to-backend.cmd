@echo off
chcp 65001 >nul
setlocal
REM Keep the dashboard on loopback and reach the backend machine through an
REM SSH local forward. Run this on the client machine. The SSH server is the
REM machine that runs the dashboard.
REM
REM   tunnel-to-backend.cmd user@backend-host [local-port] [remote-port]
REM
REM Then open http://127.0.0.1:<local-port>/ in a browser on this machine.

if "%~1"=="" goto usage
set "TARGET=%~1"
set "LOCAL=%~2"
if "%LOCAL%"=="" set "LOCAL=4173"
set "REMOTE=%~3"
if "%REMOTE%"=="" set "REMOTE=4173"

echo %LOCAL%| findstr /r "^[0-9][0-9]*$" >nul || goto badport
echo %REMOTE%| findstr /r "^[0-9][0-9]*$" >nul || goto badport

where ssh >nul 2>nul
if errorlevel 1 (
  echo [dsh-cost] OpenSSH client ^(ssh.exe^) was not found on PATH.
  echo [dsh-cost] Windows: Settings ^> Apps ^> Optional features ^> OpenSSH Client.
  exit /b 1
)

echo [dsh-cost] forwarding 127.0.0.1:%LOCAL% to %TARGET%:127.0.0.1:%REMOTE%
echo [dsh-cost] open http://127.0.0.1:%LOCAL%/ ; press Ctrl+C to stop
ssh -N -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -L 127.0.0.1:%LOCAL%:127.0.0.1:%REMOTE% "%TARGET%"
exit /b %ERRORLEVEL%

:badport
echo [dsh-cost] ports must be numbers: %LOCAL% %REMOTE%
exit /b 2

:usage
echo usage: %~nx0 user@backend-host [local-port] [remote-port]
exit /b 2
