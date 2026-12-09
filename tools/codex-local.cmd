@echo off
rem Launch Codex CLI against the local NewType gateway (127.0.0.1:18900), no official account needed.
rem Override the key by setting OPENAI_API_KEY before running; the default is only a placeholder.
setlocal
set "OPENAI_BASE_URL=http://127.0.0.1:18900/v1"
if not defined OPENAI_API_KEY set "OPENAI_API_KEY=cage-local"
npx -y @openai/codex %*
exit /b %ERRORLEVEL%
