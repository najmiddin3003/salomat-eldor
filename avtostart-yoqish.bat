@echo off
chcp 65001 >nul
set "VBS=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Markaziy shifoxona.vbs"
> "%VBS%" echo Set s = CreateObject("WScript.Shell")
>> "%VBS%" echo s.Run """%~dp0ishga-tushirish.bat""", 7, False
echo.
echo Tayyor! Endi kompyuter yoqilganda server o'zi ishga tushadi.
echo Hozir ham ishga tushirilmoqda...
start "" wscript "%VBS%"
echo.
pause