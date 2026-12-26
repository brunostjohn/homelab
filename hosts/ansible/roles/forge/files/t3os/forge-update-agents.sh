#!/usr/bin/env bash
# Non-interactive agent CLI updater for forge (runs hourly via forge-update-agents.timer)
set -uo pipefail
export PATH="$HOME/.capy/bin:$HOME/.local/bin:$HOME/.cargo/bin:$HOME/.bun/bin:/usr/local/bin:/usr/bin:/bin"
export CODEX_NON_INTERACTIVE=1

[ -x "$HOME/.local/bin/claude" ] && "$HOME/.local/bin/claude" update || true
[ -x "$HOME/.local/bin/agy" ] && "$HOME/.local/bin/agy" update || true
if [ -x "$HOME/.bun/bin/bun" ] && [ -x "$HOME/.bun/bin/codex" ]; then
  "$HOME/.bun/bin/bun" add -g @openai/codex@latest >/dev/null 2>&1 || true
elif [ -x "$HOME/.local/bin/codex" ]; then
  "$HOME/.local/bin/codex" update || true
fi
[ -x "$HOME/.bun/bin/bun" ] && "$HOME/.bun/bin/bun" upgrade || true
[ -x "$HOME/.local/bin/uv" ] && "$HOME/.local/bin/uv" self update || true
exit 0
