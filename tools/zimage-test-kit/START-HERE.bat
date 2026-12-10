@echo off
title OwnGen image-model test
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0run-test.ps1"
echo.
pause
