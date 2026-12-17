@echo off
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0Set-EMQX.ps1"
pause
