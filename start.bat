@echo off
title Khuur Parts
cd /d "%~dp0"
set "ENVDIR=%USERPROFILE%\.khuur-parts\env"
if exist "%ENVDIR%\ready.txt" goto run
echo Setting up for the first time. This takes a few minutes.
where ffmpeg >nul 2>nul || (echo Please install ffmpeg first:  winget install Gyan.FFmpeg & pause & exit /b 1)
where node >nul 2>nul || (echo Please install Node.js first:  winget install OpenJS.NodeJS.LTS & pause & exit /b 1)
py -V:3.14 -c "" 2>nul || py install 3.14 || (echo Please install Python 3.14 from python.org & pause & exit /b 1)
py -V:3.14 -m venv "%ENVDIR%" || (pause & exit /b 1)
"%ENVDIR%\Scripts\python.exe" -m pip install --disable-pip-version-check -r requirements.txt || (pause & exit /b 1)
echo done> "%ENVDIR%\ready.txt"
:run
"%ENVDIR%\Scripts\python.exe" -m app.server %*
if errorlevel 1 pause
