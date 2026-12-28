@echo off
REM Checks this version of the program against the online test database (Neon's test branch).
REM HOSTING.md, step 3. It takes a few minutes. Nothing the staff use is touched.
cd /d "%~dp0"
if not exist online.env (
  echo Run set-online-db.bat first.
  pause
  exit /b 1
)
bun --env-file=online.env scripts\check-online.js
pause
