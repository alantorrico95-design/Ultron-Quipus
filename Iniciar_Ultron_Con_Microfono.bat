@echo off
title ULTRON Khipu AI - Servidor Local (Fish Audio TTS + OpenRouter + Microfono)
cd /d "%~dp0"
echo ============================================================
echo   ULTRON KHIPU AI // FISH AUDIO TTS + OPENROUTER + MICROFONO
echo   Servidor local: http://localhost:8765/IA_Presentador_3_Preguntas_Quipus.html
echo   (Deja esta ventana abierta mientras uses a Ultron)
echo ============================================================

:: Liberar puerto 8765 instantaneamente en cualquier idioma de Windows (sin depender de LISTENING/ESCUCHANDO)
for /f "tokens=5" %%a in ('netstat -aon ^| findstr ":8765 " ^| findstr "0.0.0.0:0"') do (
  if not "%%a"=="0" (
    echo Cerrando servidor anterior en puerto 8765 ^(PID %%a^)...
    taskkill /F /PID %%a >nul 2>nul
  )
)

where node >nul 2>nul
if %errorlevel%==0 (
  start "" cmd /c "timeout /t 1 /nobreak >nul && start \"\" \"http://localhost:8765/IA_Presentador_3_Preguntas_Quipus.html\""
  node server.js
  pause
  goto :eof
)

echo [ERROR] No se encontro Node.js instalado. Instala Node.js LTS para usar Fish Audio TTS y el servidor local.
pause
