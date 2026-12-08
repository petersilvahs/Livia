@echo off
title AI Influencer Studio - Servidor Local
echo Iniciando AI Influencer Studio em http://localhost:3847 ...
start "" "http://localhost:3847"
pwsh -NoProfile -ExecutionPolicy Bypass -File "%~dp0server.ps1" -Port 3847
pause
