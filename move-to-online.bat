@echo off
REM The one-time move of the shop's records into the online database. HOSTING.md, step 8.
REM First copy data\garage.db from the shop computer (server stopped) into the shop-copy folder here.
cd /d "%~dp0"
if not exist online.env (
  echo Run set-online-db.bat first.
  pause
  exit /b 1
)
if not exist shop-copy\garage.db (
  echo Put the copy of the shop computer's data\garage.db in the shop-copy folder first.
  pause
  exit /b 1
)
bun --env-file=online.env scripts\move-to-postgres.js shop-copy\garage.db %*
pause
