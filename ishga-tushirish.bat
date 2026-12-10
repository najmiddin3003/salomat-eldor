@echo off
chcp 65001 >nul
title Markaziy shifoxona - server
cd /d "%~dp0"
if not exist node_modules\mongodb (
  echo MongoDB kutubxonasi o'rnatilmoqda...
  call npm install
)
:qayta
echo [%date% %time%] Server ishga tushmoqda...
node server.js
echo.
echo Server to'xtadi. 5 soniyadan keyin qayta ishga tushadi (butunlay to'xtatish uchun oynani yoping).
timeout /t 5 /nobreak >nul
goto qayta