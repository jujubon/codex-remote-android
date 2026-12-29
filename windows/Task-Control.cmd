@echo off
setlocal
chcp 65001 >nul
set "NODE=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"
if not exist "%NODE%" set "NODE=node.exe"
"%NODE%" "%~dp0apps\server\dist\task-control.js"
if errorlevel 1 pause
