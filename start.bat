@echo off
REM start.bat — double-click launcher for the CAMwise web UI (V4).
REM Starts `camwise serve` (the Bun local server on port 3000) and
REM opens the browser. The server is localhost-only, single user.
REM Usage: double-click, or `start.bat [--port N]`.
setlocal
set "HERE=%~dp0"
if defined CAMWISE_BUN (
  "%CAMWISE_BUN%" "%HERE%camwise.ts" serve %*
) else (
  bun "%HERE%camwise.ts" serve %*
)
