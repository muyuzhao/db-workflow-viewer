@echo off
chcp 65001 >nul
title Workflow Viewer
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0start.ps1" -PickDatabase
if errorlevel 1 (
    echo.
    echo Startup failed. Review the error message above.
    pause
)
