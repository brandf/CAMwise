@echo off
REM Setup for CAMwise on Windows — run once, from this folder.
REM Requires: Bun (bun.sh) on PATH. No Python, no admin rights needed.
REM
REM What it does:
REM   1. checks bun is on PATH
REM   2. runs bun scripts/setup.ts — bun install pulls the whole
REM        pinned dependency tree: occt-wasm (STEP reading; ships
REM        as a WASM payload, no separate download), brepjs
REM        (design programs), three (the 3D view), webgpu (the
REM        Dawn native binary the headless sim runs on), plus the
REM        TypeScript toolchain — then verifies brepjs + kernel
REM        init (preflight)
REM   3. smoke-tests the classifier on the synthetic test part
REM      (expect: 8 layers, 1 flag, Plan A 1 tool / 0 changes / 4.1 min)
REM
REM After this, start the web UI with start.bat, or plan from the
REM CLI with: bun camwise.ts plan your-model.step --auto

where bun >nul 2>nul
if errorlevel 1 (
  echo Bun not found on PATH.
  echo Install it from bun.sh: in PowerShell,
  echo   powershell -c "irm bun.sh/install.ps1 | iex"
  echo then close and reopen this terminal so bun is on PATH,
  echo and re-run this script.
  pause
  exit /b 1
)
bun --version
echo.
echo Installing dependencies (occt-wasm + brepjs + three + Dawn) ...
bun scripts\setup.ts
if errorlevel 1 (
  echo setup failed — check the error above and re-run.
  pause
  exit /b 1
)
echo.
echo Smoke test: classifying the synthetic test part ...
bun camwise.ts plan test\test_part.step --mode full
echo.
echo Done. Next: start.bat for the web UI, or
echo   bun camwise.ts plan your-model.step --auto
pause
