@echo off
REM Loads a backup file (from the garage Gmail) into an EMPTY online database. HOSTING.md, "Restoring a backup".
REM Drag the backup file onto this file.
if "%~1"=="" (
  echo Drag the backup file, garage-backup-YYYY-MM-DD.json.gz, onto this file.
  pause
  exit /b 1
)
cd /d "%~dp0"
if not exist online.env (
  echo Run set-online-db.bat first.
  pause
  exit /b 1
)
bun --env-file=online.env scripts\restore-backup.js "%~1"
pause
