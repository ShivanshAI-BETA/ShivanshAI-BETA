@echo off
title ShivanshAI ChatGPT Helper
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Install Node.js LTS from the page opening now.
  echo Then double-click this launcher again.
  start "" "https://nodejs.org/en/download"
  pause
  exit /b 1
)
node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 20 ? 0 : 1)"
if errorlevel 1 (
  echo Please update Node.js to version 20 or newer.
  start "" "https://nodejs.org/en/download"
  pause
  exit /b 1
)
echo Return to ShivanshAI and click Continue with ChatGPT.
echo Keep this window open while using your ChatGPT plan.
node server.mjs
echo Helper stopped.
pause
