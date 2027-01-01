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
disable_autostart
[ ! -e "$AUTOSTART_AGENT_PATH" ]
cat > "$AUTOSTART_AGENT_PATH" <<PLIST
<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>Label</key><string>$AUTOSTART_JOB_LABEL</string><key>ProgramArguments</key><array><string>/unrelated</string></array></dict></plist>
PLIST
if (check_autostart_agent >/dev/null 2>&1); then exit 1; fi
[ -f "$AUTOSTART_AGENT_PATH" ]
rm "$AUTOSTART_AGENT_PATH"
discover_codex_app() { :; }
require_macos_runtime() { :; }
ensure_state_root() { :; }
codex_main_pids() { printf '101\n'; }
process_started_at() { [ "$1" = 101 ] && printf FixtureStart; }
NODE="${NODE:-/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node}"
INJECTOR="$ROOT/scripts/injector.mjs"
THEME_DIR="$ROOT/assets"
cat > "$SCRIPT_DIR/setup-direct-launch.sh" <<'SETUP'
#!/bin/bash
[ "$1" = --install ]
SETUP
chmod +x "$SCRIPT_DIR/setup-direct-launch.sh"
printf 'language=zh-Hant\nmask=0.42\n' > "$STATE_ROOT/preferences"
enable_autostart >/dev/null
[ -f "$STATE_ROOT/shortcut-enabled" ]
[ "$(cat "$STATE_ROOT/preferences")" = $'language=zh-Hant\nmask=0.42' ]
[ -f "$AUTOSTART_AGENT_PATH" ] && [ -f "$TEMPORARY/loaded" ]
check_autostart_agent
[ "$(/usr/bin/plutil -extract WorkingDirectory raw -o - "$AUTOSTART_AGENT_PATH")" = "$STATE_ROOT" ]
existing_process="$(/usr/bin/plutil -extract EnvironmentVariables.XSKIN_AUTOSTART_EXISTING_PROCESS raw -o - "$AUTOSTART_AGENT_PATH")"
[ "$existing_process" = '101 FixtureStart' ]
disable_autostart
[ ! -f "$AUTOSTART_AGENT_PATH" ] && [ ! -f "$TEMPORARY/loaded" ]
[ -f "$STATE_ROOT/shortcut-enabled" ]
touch "$TEMPORARY/fail-bootstrap"
if (enable_autostart >/dev/null 2>&1); then exit 1; fi
[ -f "$AUTOSTART_AGENT_PATH" ] && [ -f "$STATE_ROOT/shortcut-enabled" ]
rm "$TEMPORARY/fail-bootstrap"

(
  . "$ROOT/scripts/common-macos.sh"
  CODEX_EXE=/fixture/Official
  FIXTURE_EXE="$CODEX_EXE"
  FIXTURE_PID=321
  FIXTURE_AGE=00:02
  process_started_at() { printf FixtureStart; }
  codex_main_pids() { printf '%s' "$FIXTURE_PID"; }
  function /bin/ps() { case "$4" in comm=) printf '%s' "$FIXTURE_EXE" ;; etime=) printf '%s' "$FIXTURE_AGE" ;; esac; }
  new_codex_launch_matches 321 FixtureStart
  if new_codex_launch_matches 321 WrongStart; then exit 1; fi
  if new_codex_launch_matches invalid FixtureStart; then exit 1; fi
  FIXTURE_AGE=00:15
  if new_codex_launch_matches 321 FixtureStart; then exit 1; fi
  FIXTURE_AGE=00:02
  FIXTURE_EXE=/foreign/Official
  if new_codex_launch_matches 321 FixtureStart; then exit 1; fi
  FIXTURE_EXE="$CODEX_EXE"
  FIXTURE_PID=$'321\n322'
  if new_codex_launch_matches 321 FixtureStart; then exit 1; fi
)

# The observer reads launch events serially. A competing regular launch must
# be handled while its queued notification is still fresh (under 15 seconds).
(
  . "$ROOT/scripts/common-macos.sh"
  CODEX_EXE="/fixture/Official App"
  function /bin/ps() {
    case "$1" in
      -axo)
        printf '  44 %s Helper\n' "$CODEX_EXE"
        [ "$SECONDS" -ge 1 ] || return 0
        printf '  45 %s\n' "$CODEX_EXE"
        if [ "$SECONDS" -eq 1 ]; then printf '  46 %s\n' "$CODEX_EXE"; fi ;;
      -p) printf '%s%s\n' "$CODEX_EXE" "$flags" ;;
    esac
  }
  function /bin/sleep() { SECONDS=$((SECONDS + 1)); }
  verified_cdp_endpoint() { [ -n "$flags" ] && [ "$SECONDS" -ge 4 ]; }
  flags=""
  SECONDS=0
  status=0
  wait_for_cdp 19341 2>/dev/null || status=$?
  if [ "$status" -ne 69 ] || [ "$SECONDS" -lt 2 ] || [ "$SECONDS" -ge 15 ]; then
    printf 'Competing launch returned %s after %ss, expected 69 before 15s.\n' "$status" "$SECONDS" >&2
    exit 1
  fi
  printf 'PASS: competing launch released the observer after %ss of simulated time (status %s).\n' "$SECONDS" "$status"
  flags=" --remote-debugging-port=19341"
  SECONDS=0
  wait_for_cdp 19341
)

# Only launch events for fresh, ordinary processes may trigger a handoff.
CURRENT_PID=101
CURRENT_START=FixtureStart
AUTOSTART_PREVIOUS_PID=101
STATE_PATH="$STATE_ROOT/state.json"
process_started_at() { printf '%s' "$CURRENT_START"; }
new_codex_launch_matches() { [ "$1" = "$CURRENT_PID" ] && [ "$2" = "$CURRENT_START" ] && [ ! -f "$TEMPORARY/stale" ]; }
codex_main_pids() { printf '%s' "$CURRENT_PID"; }
function /bin/ps() { if [ -f "$TEMPORARY/debug" ]; then printf 'fixture --remote-debugging-port=9341\n'; else printf 'fixture\n'; fi; }
service_field() { case "$1" in session) cat "$STATE_PATH" ;; codexPid) printf 999 ;; esac; }
stop_recorded_injector() { printf 'stop-injector\n' >> "$TEMPORARY/events"; }
apply_new_launch() {
  printf 'handoff:%s\n' "$1" >> "$TEMPORARY/events"
  CURRENT_PID=$((CURRENT_PID + 1))
  [ ! -f "$TEMPORARY/fail-apply" ]
}
autostart_step launch 101
autostart_step launch 999
[ ! -e "$TEMPORARY/events" ]
CURRENT_PID=102
touch "$TEMPORARY/stale"
autostart_step launch 102
rm "$TEMPORARY/stale"
CURRENT_PID=103
touch "$TEMPORARY/debug"
autostart_step launch 103
rm "$TEMPORARY/debug"
CURRENT_PID=104
printf paused > "$STATE_PATH"
autostart_step launch 104
rm "$STATE_PATH"
[ ! -e "$TEMPORARY/events" ]
for pid in 110 120 130; do
  CURRENT_PID="$pid"
  autostart_step launch "$pid"
  autostart_step launch "$pid"
  touch "$TEMPORARY/debug"
  autostart_step launch "$CURRENT_PID"
  rm "$TEMPORARY/debug"
done
[ "$(cat "$TEMPORARY/events")" = $'handoff:110\nhandoff:120\nhandoff:130' ]
CURRENT_PID=140
touch "$TEMPORARY/fail-apply"
autostart_step launch 140 2>/dev/null
touch "$TEMPORARY/debug"
autostart_step launch "$CURRENT_PID"
rm "$TEMPORARY/debug"
rm "$TEMPORARY/fail-apply"
[ "$(tail -n 1 "$TEMPORARY/events")" = handoff:140 ]
# A user can reopen ordinary Codex while the previous handoff is finishing.
CURRENT_PID=145
autostart_step launch 145
autostart_step launch 146
[ "$(tail -n 2 "$TEMPORARY/events")" = $'handoff:145\nhandoff:146' ]
printf active > "$STATE_PATH"
autostart_step terminate 998
[ "$(tail -n 1 "$TEMPORARY/events")" = handoff:146 ]
autostart_step terminate 999
[ "$(tail -n 1 "$TEMPORARY/events")" = stop-injector ]
rm "$STATE_ROOT/shortcut-enabled"
CURRENT_PID=150
autostart_step launch 150
[ "$(tail -n 1 "$TEMPORARY/events")" = stop-injector ]

# The observer reports a launch it finds on startup, possibly followed by a queued notification.
mkdir -p "$PROJECT_ROOT/bin"
cat > "$PROJECT_ROOT/bin/CodexLauncher" <<'LAUNCHER'
#!/bin/bash
[ "$1" = --watch-launches ] || exit 1
printf 'launch %s\nlaunch %s\n' "$FIXTURE_PID" "$FIXTURE_PID"
LAUNCHER
chmod +x "$PROJECT_ROOT/bin/CodexLauncher"
touch "$STATE_ROOT/shortcut-enabled"
CODEX_BUNDLE=/fixture/Official.app
CURRENT_PID=101
export FIXTURE_PID="$CURRENT_PID"
if (XSKIN_AUTOSTART_EXISTING_PROCESS="$existing_process" watch_normal_launches) 2>/dev/null; then exit 1; fi
[ "$(tail -n 1 "$TEMPORARY/events")" = stop-injector ]
CURRENT_START=NextBoot
if (XSKIN_AUTOSTART_EXISTING_PROCESS="$existing_process" watch_normal_launches) 2>/dev/null; then exit 1; fi
[ "$(tail -n 2 "$TEMPORARY/events")" = $'stop-injector\nhandoff:101' ]
printf 'PASS: native launch service catches fresh launches at login, preserves preferences, rejects foreign agents, skips existing/paused/debug/stale sessions, and hands off each launch at most once.\n'

# A wake or an update with managed launch flags may only reconnect to a verified live app.
(
  . "$ROOT/scripts/autostart-dream-skin-macos.sh"
  STATE_ROOT="$TEMPORARY/復原"
  STATE_PATH="$STATE_ROOT/state.json"
  THEME_DIR="$STATE_ROOT/theme"
  AUTOSTART_AGENT_PATH="$STATE_ROOT/agent.plist"
  AUTOSTART_PREVIOUS_PID=""
  mkdir -p "$THEME_DIR"
  touch "$STATE_ROOT/shortcut-enabled" "$AUTOSTART_AGENT_PATH"
  check_autostart_agent() { :; }
  CODEX_APP_BUNDLE="$TEMPORARY/新版 ChatGPT.app"
  mkdir -p "$CODEX_APP_BUNDLE/Contents/MacOS"
  printf '{"CFBundleIdentifier":"com.openai.codex","CFBundleExecutable":"ChatGPT","CFBundleShortVersionString":"27.0"}' > "$CODEX_APP_BUNDLE/Contents/Info.plist"
  touch "$CODEX_APP_BUNDLE/Contents/MacOS/ChatGPT"
  chmod +x "$CODEX_APP_BUNDLE/Contents/MacOS/ChatGPT"
  CODEX_BUNDLE=/old/Codex.app
  CODEX_EXE=/old/Codex.app/Contents/MacOS/Codex
  function /bin/ps() { printf 'ChatGPT %s\n' "$flags"; }
  codex_main_pids() { printf 202; }
  process_started_at() { printf NewStart; }
  require_macos_runtime() {
    [ "$CODEX_BUNDLE" = "$CODEX_APP_BUNDLE" ] && [ "$CODEX_VERSION" = 27.0 ] || exit 1
    NODE=/usr/bin/true
  }
  verified_cdp_endpoint() { [ "$1" = 9341 ] && [ "$online" = yes ]; }
  current_injector_is_running() { [ "$alive" = yes ]; }
  launch_injector_daemon() { echo started >> "$STATE_ROOT/events"; printf 303; }
  stop_recorded_injector() { echo stopped >> "$STATE_ROOT/events"; }
  write_state() {
    [ "$*" = '9341 303 NewStart 202' ] || exit 1
    printf '{"port":9341,"codexPid":202,"injectorPid":303}' > "$STATE_PATH"
    alive=yes
  }
  with_launch_locks() { [ "$2" = reconnect ] || exit 1; recover_connection "$3"; }
  flags="--remote-debugging-address=127.0.0.1 --remote-debugging-port=9341"
  online=yes
  alive=no
  printf '{"port":9341,"codexPid":201,"session":"paused"}' > "$STATE_PATH"
  autostart_step wake 202
  printf '{"port":9341,"codexPid":201,"injectorPid":302}' > "$STATE_PATH"
  autostart_step repair 404
  flags="$flags"0 autostart_step wake 202
  online=no autostart_step wake 202 2>/dev/null
  [ ! -e "$STATE_ROOT/events" ]
  autostart_step launch 202
  [ "$(cat "$STATE_ROOT/events")" = $'stopped\nstarted' ]
  autostart_step wake 202
  [ -f "$THEME_DIR/.xskin-wake" ]
  [ "$(wc -l < "$STATE_ROOT/events")" -eq 2 ]
  alive=no
  autostart_step repair 202
  [ "$(wc -l < "$STATE_ROOT/events")" -eq 4 ]
  rm "$STATE_ROOT/shortcut-enabled"
  alive=no
  autostart_step repair 202
  [ "$(wc -l < "$STATE_ROOT/events")" -eq 4 ]
  printf 'PASS: signed-runtime boundary, updater process change, wake, dead watcher, repeated events and disabled recovery.\n'
)
