@echo off
REM Garage records - start on the shop network.
cd /d "%~dp0"
set HOST=0.0.0.0
set PORT=8787
echo Opening the garage system on this computer and the shop network...
start "" http://127.0.0.1:8787
bun run server.js
pause
