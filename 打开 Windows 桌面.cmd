@echo off
cd /d "%~dp0"
if exist "%~dp0runtime\node.exe" set "PATH=%~dp0runtime;%PATH%"
node server\main.mjs --open --desktop
if errorlevel 1 pause
