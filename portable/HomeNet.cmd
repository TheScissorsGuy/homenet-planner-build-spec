@echo off
rem HomeNet Planner: starts HomeNet with the Node.js next to it and opens your browser.
rem Leave the window open while you use HomeNet; close it to stop.
title HomeNet Planner
"%~dp0node\node.exe" "%~dp0app\server\dist\portable.js" %*
if errorlevel 1 pause
