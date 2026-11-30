@echo off
cd /d "%~dp0"
del /Q publish_log.txt >nul 2>&1
del /Q publish_done.marker >nul 2>&1
powershell -NoProfile -ExecutionPolicy Bypass -File ".\Publish-Prod.ps1" > publish_log.txt 2>&1
echo DONE_EXIT_CODE=%ERRORLEVEL% >> publish_log.txt
echo done > publish_done.marker
