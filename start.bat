@echo off
cd /d "%~dp0"
node tern.js %*
if errorlevel 1 pause
