@echo off
REM Brings the Odoo records in my-garage\odoo-import.json into the online system.
REM Safe to run again: documents already brought in are skipped.
cd /d "%~dp0"
if not exist online.env (
  echo Run set-online-db.bat first.
  pause
  exit /b 1
)
bun --env-file=online.env scripts\import-odoo.js
pause
