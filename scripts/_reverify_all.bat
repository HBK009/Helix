@echo off
REM Re-verifies every regression harness after the documentation and comment
REM corrections. Electron harnesses must run one at a time or they fight over
REM the single-instance lock.
cd /d C:\Users\admin\Helix

echo === syntax check on edited backend ===
node --check backend\whisperstt.js
if errorlevel 1 (echo SYNTAX FAIL & exit /b 1)
node --check public\pet.js
if errorlevel 1 (echo SYNTAX FAIL pet.js & exit /b 1)
node --check public\renderer.js
if errorlevel 1 (echo SYNTAX FAIL renderer.js & exit /b 1)
echo syntax ok

taskkill /f /im electron.exe >nul 2>&1
timeout /t 3 /nobreak >nul

echo.
REM These three are Electron main-process harnesses. They MUST run under the
REM electron runtime: `node _test_pet.js` loads the electron module as a path
REM string, so app.disableHardwareAcceleration() throws and the harness silently
REM checks nothing while still exiting 0.
echo === _test_ipc.js ===
call npx electron _test_ipc.js
echo.
echo === _test_pet.js ===
call npx electron _test_pet.js
echo.
echo === _test_pet_voice.js ===
call npx electron _test_pet_voice.js
echo.
echo === _test_free_features.js (plain node is correct here) ===
call node _test_free_features.js
echo.
echo === all harnesses finished ===