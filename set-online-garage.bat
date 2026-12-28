@echo off
REM Puts the garage's own name, address, phone, email and logo pictures (from the my-garage folder)
REM into the online records, so the live site and its printed papers show them.
cd /d "%~dp0"
if not exist online.env (
  echo Run set-online-db.bat first.
  pause
  exit /b 1
)
bun --env-file=online.env scripts\set-online-garage.js
pause
