@echo off
REM Saves the online database's address (from neon.tech) on this computer, in online.env.
REM HOSTING.md, step 2. online.env stays on this computer: never send it to anyone.
cd /d "%~dp0"
where bun >nul 2>&1
if errorlevel 1 (
  echo Bun is not installed on this computer. Install it from https://bun.sh, then run this file again.
  pause
  exit /b 1
)
bun scripts\set-online-db.js
pause
