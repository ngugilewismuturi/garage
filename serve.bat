@echo off
REM Garage records - start for the shop network, without opening a browser.
REM Windows runs this file at login from the Startup folder. Keep this window open.
cd /d "%~dp0"
set HOST=0.0.0.0
set PORT=8787
where bun >nul 2>&1
if errorlevel 1 (
  echo Bun is not installed on this computer.
  echo Install it from https://bun.sh, then run this file again.
  pause
  exit /b 1
)
echo Garage records on http://0.0.0.0:8787
echo Other devices on the shop network can open this computer's address on port 8787.
bun run server.js
echo.
echo The server stopped. Press any key to close this window.
pause
