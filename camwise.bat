@echo off
REM camwise — headless CLI for CAMwise (V4.14). Windows double-click use.
REM Usage: camwise.bat plan container.step -o container_out
REM        camwise.bat serve   (starts the Bun web server)
REM Runs camwise.ts with Bun (bun on PATH, or CAMWISE_BUN when Bun lives
REM somewhere unusual). The whole pipeline is the TypeScript library —
REM no Python anywhere in the chain.
setlocal
set "HERE=%~dp0"
if defined CAMWISE_BUN (
  "%CAMWISE_BUN%" "%HERE%camwise.ts" %*
) else (
  bun "%HERE%camwise.ts" %*
)
