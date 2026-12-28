@echo off
REM Keep the shop computer awake so the garage system answers the other PCs.
REM Run this once, by right-clicking it and choosing "Run as administrator".
REM The screen may still switch off; the computer and the system stay on.

powercfg /change standby-timeout-ac 0
powercfg /change hibernate-timeout-ac 0
powercfg /change disk-timeout-ac 0
powercfg /change monitor-timeout-ac 15
powercfg /change standby-timeout-dc 0

echo.
echo Done. This computer no longer goes to sleep.
echo Check it in Settings ^> System ^> Power and battery.
pause
