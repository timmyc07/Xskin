#!/bin/bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd -P)"
. "$ROOT/scripts/autostart-dream-skin-macos.sh"
TEMPORARY="$(/usr/bin/mktemp -d /tmp/xskin-shortcut-test.XXXXXX)"
trap '/bin/rm -rf "$TEMPORARY"' EXIT
STATE_ROOT="$TEMPORARY/state 中文 🌙"
START_ERROR_LOG="$STATE_ROOT/start-error.log"
INSTALL_ROOT="$TEMPORARY/runtime"
PROJECT_ROOT="$INSTALL_ROOT"
SCRIPT_DIR="$INSTALL_ROOT/scripts"
AUTOSTART_AGENT_PATH="$TEMPORARY/legacy.plist"
mkdir -p "$STATE_ROOT" "$SCRIPT_DIR"
function /bin/launchctl() {
  case "$1" in
    bootout) rm -f "$TEMPORARY/loaded" ;;
    bootstrap) [ ! -f "$TEMPORARY/fail-bootstrap" ] && touch "$TEMPORARY/loaded" ;;
    print) [ -f "$TEMPORARY/loaded" ] ;;
  esac
}
cat > "$AUTOSTART_AGENT_PATH" <<PLIST
<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>
<key>Label</key><string>$AUTOSTART_JOB_LABEL</string>
<key>ProgramArguments</key><array><string>/bin/bash</string><string>$INSTALL_ROOT/scripts/autostart-dream-skin-macos.sh</string><string>watch</string></array>
</dict></plist>
PLIST
check_autostart_agent
/usr/bin/plutil -insert ProgramArguments.3 -string foreign "$AUTOSTART_AGENT_PATH"
if (check_autostart_agent >/dev/null 2>&1); then exit 1; fi
/usr/bin/plutil -remove ProgramArguments.3 "$AUTOSTART_AGENT_PATH"
touch "$TEMPORARY/loaded" "$STATE_ROOT/shortcut-enabled"
retire_legacy_autostart
[ ! -e "$AUTOSTART_AGENT_PATH" ] && [ ! -e "$TEMPORARY/loaded" ]
[ -f "$STATE_ROOT/shortcut-enabled" ]
cat > "$AUTOSTART_AGENT_PATH" <<PLIST
<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>Label</key><string>$AUTOSTART_JOB_LABEL</string><key>ProgramArguments</key><array><string>/unrelated</string></array></dict></plist>
PLIST
if (retire_legacy_autostart >/dev/null 2>&1); then exit 1; fi
[ -f "$AUTOSTART_AGENT_PATH" ]
rm "$AUTOSTART_AGENT_PATH"

# Exercise enable, status and disable using isolated Dock and LaunchAgent substitutes.
cp "$ROOT/scripts/autostart-dream-skin-macos.sh" "$SCRIPT_DIR/"
mkdir -p "$PROJECT_ROOT/bin"
cat > "$SCRIPT_DIR/common-macos.sh" <<'STUB'
STATE_ROOT="$FIXTURE_ROOT/state 中文 🌙"
PROJECT_ROOT="$FIXTURE_ROOT/runtime"
SCRIPT_DIR="$PROJECT_ROOT/scripts"
AUTOSTART_AGENT_PATH="$FIXTURE_ROOT/legacy.plist"
AUTOSTART_JOB_LABEL=fixture
ensure_state_root() { :; }
fail() { printf '%s\n' "$*" >&2; exit 1; }
STUB
cat > "$SCRIPT_DIR/setup-direct-launch.sh" <<'SETUP'
#!/bin/bash
set -euo pipefail
state="$FIXTURE_ROOT/state 中文 🌙"
case "$1" in
  --link-dock)
    [ ! -f "$FIXTURE_ROOT/fail-link" ]
    touch "$state/direct-launch-dock.plist"
    ;;
  --unlink-dock) rm "$state/direct-launch-dock.plist" ;;
  *) exit 1 ;;
esac
SETUP
cat > "$PROJECT_ROOT/bin/CodexLauncher" <<'LAUNCHER'
#!/bin/bash
[ "$1" = --dock-linked ] && [ -f "$FIXTURE_ROOT/state 中文 🌙/direct-launch-dock.plist" ]
LAUNCHER
chmod +x "$SCRIPT_DIR/setup-direct-launch.sh" "$PROJECT_ROOT/bin/CodexLauncher"
export FIXTURE_ROOT="$TEMPORARY"
shortcut() { /bin/bash "$SCRIPT_DIR/autostart-dream-skin-macos.sh" "$@"; }
[ "$(shortcut status)" = $'enabled=false\nloaded=false' ]
shortcut enable >/dev/null
[ "$(shortcut status)" = $'enabled=true\nloaded=true' ]
[ ! -e "$AUTOSTART_AGENT_PATH" ]
shortcut disable >/dev/null
[ ! -f "$STATE_ROOT/shortcut-enabled" ] && [ ! -f "$STATE_ROOT/direct-launch-dock.plist" ]
[ "$(shortcut status)" = $'enabled=false\nloaded=false' ]
touch "$TEMPORARY/fail-link"
if shortcut enable >/dev/null 2>&1; then exit 1; fi
[ ! -f "$STATE_ROOT/shortcut-enabled" ]
printf 'PASS: Dock setup is explicit and reversible; migration removes only the old Xskin observer.\n'
