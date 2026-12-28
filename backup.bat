@echo off
REM Nightly backup. Point Windows Task Scheduler at this file, after closing time.
cd /d "%~dp0"
bun run src\backup.js >> backups\backup-log.txt 2>&1
