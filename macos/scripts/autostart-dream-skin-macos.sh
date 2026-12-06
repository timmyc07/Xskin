#!/bin/bash

set -euo pipefail
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/common-macos.sh"

AUTOSTART_TARGET="gui/$(/usr/bin/id -u)/$AUTOSTART_JOB_LABEL"

check_autostart_agent() {
  [ ! -L "$AUTOSTART_AGENT_PATH" ] || fail "Automatic startup plist must not be a symbolic link."
  [ ! -e "$AUTOSTART_AGENT_PATH" ] || {
    [ "$(/usr/bin/plutil -extract Label raw -o - "$AUTOSTART_AGENT_PATH" 2>/dev/null)" = "$AUTOSTART_JOB_LABEL" ] \
      || fail "Refusing to change an unrelated LaunchAgent."
    [ "$(/usr/bin/plutil -extract ProgramArguments.0 raw -o - "$AUTOSTART_AGENT_PATH" 2>/dev/null)" = /bin/bash ] &&
      [ "$(/usr/bin/plutil -extract ProgramArguments.1 raw -o - "$AUTOSTART_AGENT_PATH" 2>/dev/null)" = "$INSTALL_ROOT/scripts/autostart-dream-skin-macos.sh" ] &&
      [ "$(/usr/bin/plutil -extract ProgramArguments.2 raw -o - "$AUTOSTART_AGENT_PATH" 2>/dev/null)" = watch ] \
      || fail "Refusing to change an unrelated LaunchAgent command."
    [ "$(/usr/bin/plutil -type ProgramArguments "$AUTOSTART_AGENT_PATH" 2>/dev/null)" = array ] &&
      ! /usr/bin/plutil -extract ProgramArguments.3 raw -o - "$AUTOSTART_AGENT_PATH" >/dev/null 2>&1 \
      || fail "Refusing to change an unrelated LaunchAgent argument list."
  }
}

retire_legacy_autostart() {
  check_autostart_agent
  if [ -f "$AUTOSTART_AGENT_PATH" ]; then
    if ! /bin/launchctl bootout "$AUTOSTART_TARGET" 2>/dev/null; then
      ! /bin/launchctl print "$AUTOSTART_TARGET" >/dev/null 2>&1 \
        || fail "Could not stop automatic startup; its plist was preserved."
    fi
    local deadline=$((SECONDS + 15))
    while /bin/launchctl print "$AUTOSTART_TARGET" >/dev/null 2>&1; do
      [ "$SECONDS" -lt "$deadline" ] || fail "Automatic startup is still stopping; its plist was preserved."
      /bin/sleep 0.2
    done
    /bin/rm -f "$AUTOSTART_AGENT_PATH"
  fi
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  [ "$#" -eq 1 ] || fail "Use autostart enable, disable, or status."
  case "$1" in
    enable)
      retire_legacy_autostart
      ensure_state_root
      "$SCRIPT_DIR/setup-direct-launch.sh" --link-dock >/dev/null
      /usr/bin/touch "$STATE_ROOT/shortcut-enabled"
      /bin/chmod 600 "$STATE_ROOT/shortcut-enabled"
      printf 'Open Codex from the Dock to apply the saved background in one launch.\n'
      ;;
    disable)
      retire_legacy_autostart
      if [ -f "$STATE_ROOT/direct-launch-dock.plist" ]; then
        "$SCRIPT_DIR/setup-direct-launch.sh" --unlink-dock
      fi
      /bin/rm -f "$STATE_ROOT/shortcut-enabled"
      printf 'Automatic backgrounds are off.\n'
      ;;
    status)
      if [ -f "$STATE_ROOT/shortcut-enabled" ] &&
        "$PROJECT_ROOT/bin/CodexLauncher" --dock-linked >/dev/null 2>&1; then
        printf 'enabled=true\nloaded=true\n'
      else
        printf 'enabled=false\nloaded=false\n'
      fi
      ;;
    *) fail "Unknown shortcut action: $1" ;;
  esac
fi
