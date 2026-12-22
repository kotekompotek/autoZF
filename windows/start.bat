@echo off
chcp 65001 >nul
cd /d "%~dp0.."
title autoZF
echo Бот играет, пока открыто это окно. Остановить: Ctrl+C или закрыть окно.
.venv\Scripts\autozf run
pause
