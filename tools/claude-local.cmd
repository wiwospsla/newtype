@echo off
rem Launch Claude Code against the local NewType gateway (127.0.0.1:18900), no official account needed.
rem Override the token by setting ANTHROPIC_AUTH_TOKEN before running; the default is only a placeholder.
setlocal
set "ANTHROPIC_BASE_URL=http://127.0.0.1:18900"
if not defined ANTHROPIC_AUTH_TOKEN set "ANTHROPIC_AUTH_TOKEN=cage-local"
set "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1"
npx -y @anthropic-ai/claude-code %*
exit /b %ERRORLEVEL%
