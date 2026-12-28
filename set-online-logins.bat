@echo off
REM Gives the online system its director and manager sign-ins, each with a new starting password
REM shown once in this window. Each person chooses their own password the first time they sign in.
cd /d "%~dp0"
if not exist online.env (
  echo Run set-online-db.bat first.
  pause
  exit /b 1
)
bun --env-file=online.env scripts\set-online-logins.js
pause
