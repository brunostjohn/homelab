# shellcheck shell=bash
# Codex uses BASH_ENV. Bash skips it when stdin is a socket, and Claude passes
# one for commands with a heredoc, so its SessionStart hook also sources this
# file before each command. Use only builtins, even on repeats.
# A nested agent inherits both session IDs; T3OS_AGENT comes from the inner agent's
# own settings, so use it to pick the inner session ID.
case ${T3OS_AGENT:-} in
  claude) _t3os_key=${CLAUDE_CODE_SESSION_ID:-} ;;
  codex) _t3os_key=${CODEX_THREAD_ID:-} ;;
  *) _t3os_key=${CLAUDE_CODE_SESSION_ID:-${CODEX_THREAD_ID:-}} ;;
esac
if [[ $_t3os_key =~ ^[a-zA-Z0-9-]{1,64}$ ]]; then
  # Older T3 servers can still pass the shared viewer's DISPLAY to agents.
  # Keep explicit displays such as SSH forwarding and xvfb-run.
  if [[ -n ${T3OS_DISPLAY:-} ]]; then
    export DISPLAY="$T3OS_DISPLAY"
  elif [[ ${DISPLAY:-} == :99 ]]; then
    unset DISPLAY
  elif [[ -n ${T3OS_SCREEN:-} && ${DISPLAY:-} == "${T3OS_SCREEN#* }" &&
    ${T3OS_SCREEN% *} != "$_t3os_key" ]]; then
    unset DISPLAY # inherited from the outer agent, not set explicitly
  fi
  # Every account can write to /tmp. Trust a screen only in this user's own folder.
  if [[ -z ${DISPLAY:-} && -O /tmp/t3os-spaces && ! -L /tmp/t3os-spaces &&
    -r /tmp/t3os-spaces/by-key/$_t3os_key ]] &&
    read -r _t3os_display <"/tmp/t3os-spaces/by-key/$_t3os_key" &&
    [[ ${T3OS_SCREEN:-} != "$_t3os_key $_t3os_display" ]] && # removed on purpose, such as env -u DISPLAY
    [[ $_t3os_display =~ ^:1[0-9][0-9]$ && -S /tmp/.X11-unix/X${_t3os_display#:} ]]; then
    export DISPLAY="$_t3os_display" T3OS_SCREEN="$_t3os_key $_t3os_display"
  fi
fi
unset _t3os_key _t3os_display
