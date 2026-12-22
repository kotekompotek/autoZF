@echo off
chcp 65001 >nul
cd /d "%~dp0.."
py -3 -c "import sys; sys.exit(sys.version_info < (3, 11))" 2>nul
if errorlevel 1 (
  echo Нужен Python 3.11 или новее. Скачайте его с https://www.python.org/downloads/ и запустите этот файл снова.
  pause
  exit /b 1
)
if not exist .venv py -3 -m venv .venv
.venv\Scripts\python -m pip install --quiet --upgrade pip
.venv\Scripts\python -m pip install --quiet -e .
if errorlevel 1 (
  echo Установка не удалась, текст ошибки выше.
  pause
  exit /b 1
)
if not exist config.toml copy config.example.toml config.toml >nul
echo Введите логин и пароль от сайта. Пароль на экране не виден и никуда не записывается.
.venv\Scripts\autozf login
if errorlevel 1 (
  pause
  exit /b 1
)
echo.
echo Что бот собирается сделать (в игре он пока ничего не меняет):
.venv\Scripts\autozf plan
echo.
echo Готово. Запуск игры: windows\start.bat
pause
