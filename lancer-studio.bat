@echo off
rem Studio Debug du Verse : double-clique pour louvrir dans le navigateur.
cd /d "%~dp0"
title Studio Debug du Verse
start "" cmd /c "timeout /t 2 >nul & start http://localhost:8777/"
python -m http.server 8777 --bind 127.0.0.1
pause
