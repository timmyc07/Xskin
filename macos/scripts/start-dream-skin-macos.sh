#!/bin/bash

set -Eeuo pipefail
. "$(cd "$(dirname "$0")" && pwd -P)/common-macos.sh"

record_start_error() {
  local code="$1"
  local line="$2"
  ensure_state_root
  printf '%s exit=%s line=%s\n' "$(/bin/date -u '+%Y-%m-%dT%H:%M:%SZ')" "$code" "$line" >> "$START_ERROR_LOG"
  printf 'Codex Dream Skin Studio: start failed at line %s (exit %s). See %s\n' "$line" "$code" "$START_ERROR_LOG" >&2
}
trap 'code=$?; record_start_error "$code" "$LINENO"' ERR

PORT=9341
PORT_EXPLICIT="false"
FOREGROUND_INJECTOR="false"
DIRECT_LAUNCH="false"
EXISTING_ONLY="false"
REUSE_WATCHER="false"
HOT_REUSED_WATCHER="false"
VERIFY_OUTPUT=""
REQUESTED_AT="${XSKIN_STARTUP_REQUESTED_AT_MS:-$(/bin/date +%s)000}"
STARTUP_SIGNAL="false"
exec 3>/dev/null
finish_start() {
  [ -z "$VERIFY_OUTPUT" ] || /bin/rm -f "$VERIFY_OUTPUT"
}
trap finish_start EXIT
while [ "$#" -gt 0 ]; do
  case "$1" in
    --port) PORT="${2:-}"; PORT_EXPLICIT="true"; shift 2 ;;
    --foreground-injector) FOREGROUND_INJECTOR="true"; shift ;;
    --direct-launch) DIRECT_LAUNCH="true"; shift ;;
    --existing-only) EXISTING_ONLY="true"; shift ;;
    --reuse-watcher) REUSE_WATCHER="true"; shift ;;
    *) fail "Unknown start argument: $1" ;;
  esac
done
[ "$REUSE_WATCHER" != "true" ] || [ "$EXISTING_ONLY" = "true" ] || fail "--reuse-watcher requires --existing-only."
case "$PORT" in ''|*[!0-9]*) fail "Invalid port: $PORT" ;; esac
[ "$PORT" -ge 1024 ] && [ "$PORT" -le 65535 ] || fail "Port must be between 1024 and 65535."
show_startup_artwork() {
  if [ "$DIRECT_LAUNCH" = true ] && [ "${XSKIN_SHOW_STARTUP_ART:-}" = 1 ] && [ "$STARTUP_SIGNAL" = false ]; then
    STARTUP_SIGNAL="true"
    exec 3>&1
    printf 'XSKIN_STARTUP_SHOW\n'
  fi
}

discover_codex_app
# Painting cached Xskin artwork needs neither the official app nor its Node runtime.
if [ "$DIRECT_LAUNCH" = true ] && [ "${XSKIN_SHOW_STARTUP_ART:-}" = 1 ] &&
  [ -f "$STATE_ROOT/shortcut-enabled" ] && [ ! -e "$THEME_DIR/.studio-transaction.json" ] &&
  [ ! -L "$THEME_DIR/.studio-transaction.json" ] && [ ! -L "$STATE_PATH" ] && ! codex_is_running; then
  if [ ! -f "$STATE_PATH" ] ||
    [ "$(/usr/bin/plutil -extract session raw -expect string -o - "$STATE_PATH" 2>/dev/null || true)" != paused ]; then
    show_startup_artwork
  fi
fi
require_macos_runtime
ensure_state_root
if [ -e "$THEME_DIR/.studio-transaction.json" ] || [ -L "$THEME_DIR/.studio-transaction.json" ]; then
  if "$NODE" "$SCRIPT_DIR/background-studio.mjs" recover >/dev/null; then :
  else
    recovery_code=$?
    [ "$recovery_code" -eq 75 ] || fail "An interrupted background operation could not be recovered; saved settings were preserved."
  fi
fi

if [ "$DIRECT_LAUNCH" = true ]; then
  if [ ! -f "$STATE_ROOT/shortcut-enabled" ]; then
    if codex_is_running; then activate_codex; else launch_codex_normally; fi
    exit 0
  fi
  if codex_is_running; then
    if [ -f "$STATE_PATH" ] && [ "$(state_field session)" != paused ]; then
      port="$(state_field port)"
      if verified_cdp_endpoint "$port" && ! current_injector_is_running "$port"; then
        hot_reapply_theme "$port" || fail "The Xskin connection could not be repaired. Your app was left running."
      fi
    fi
    activate_codex
    exit 0
  fi
fi

if [ "$PORT_EXPLICIT" = "false" ] && [ -f "$STATE_PATH" ]; then
  saved_port="$(state_field port)" || fail "Could not read the existing state port."
  [ -n "$saved_port" ] && PORT="$saved_port"
fi

# A paused Dock launch opens regular-looking Codex and keeps Resume available.
if [ "$DIRECT_LAUNCH" = true ] && [ -f "$STATE_PATH" ] && [ "$(state_field session)" = paused ]; then
  PORT="$(select_available_port "$PORT")"
  launch_codex_with_cdp "$PORT"
  wait_for_cdp "$PORT" || fail "The paused Codex launch did not establish a verified loopback connection."
  write_paused_state "$PORT"
  exit 0
fi

DEBUG_READY="false"
if verified_cdp_endpoint "$PORT"; then DEBUG_READY="true"; fi
if [ "$EXISTING_ONLY" = "true" ] && [ "$DEBUG_READY" != "true" ]; then
  fail "No existing verified Codex connection is available. Codex was left unopened and unchanged."
fi

if [ "$REUSE_WATCHER" = "true" ] && [ "$DEBUG_READY" = "true" ] && current_injector_is_running "$PORT"; then
  HOT_REUSED_WATCHER="true"
  hot_reapply_theme "$PORT" 8000 || fail "The existing background watcher could not apply the updated theme."
  INJECTOR_PID="$(state_field injectorPid)"
fi

if codex_is_running && [ "$DEBUG_READY" = "false" ]; then
  fail "Codex is already open without a verified Xskin connection. Fully quit Codex, then open Codex (Xskin). Your app was left running."
fi

if [ "$HOT_REUSED_WATCHER" != "true" ] && [ -f "$STATE_PATH" ]; then
  stop_recorded_injector
  /bin/rm -f "$STATE_PATH"
fi

if [ "$HOT_REUSED_WATCHER" != "true" ]; then INJECTOR_PID=""; fi
if [ "$DEBUG_READY" = "false" ]; then
  PORT="$(select_available_port "$PORT")"
  printf 'Launching Codex with skin debug port %s…\n' "$PORT" >&2
  show_startup_artwork
  launch_codex_with_cdp "$PORT"
  wait_for_cdp "$PORT" \
    || fail "Codex did not expose a verified loopback CDP endpoint on port $PORT within 45 seconds. See $APP_LOG and $APP_ERROR_LOG"
fi

CODEX_PID="$(codex_main_pids | /usr/bin/head -n 1)"
[ -n "$CODEX_PID" ] || fail "Codex quit before the background connection was ready."
if [ "$FOREGROUND_INJECTOR" = "true" ]; then
  exec "$NODE" "$INJECTOR" --watch --port "$PORT" --theme-dir "$THEME_DIR" --codex-pid "$CODEX_PID"
fi

if [ -z "$INJECTOR_PID" ]; then
  INJECTOR_PID="$(launch_injector_daemon "$PORT" "$CODEX_PID")"
fi
INJECTOR_STARTED_AT="$(process_started_at "$INJECTOR_PID")"
[ -n "$INJECTOR_STARTED_AT" ] || fail "Could not record the injector process start time."
write_state "$PORT" "$INJECTOR_PID" "$INJECTOR_STARTED_AT" "$CODEX_PID"

# Require real renderer and video playback verification before reporting success.
VERIFY_OUTPUT="$(/usr/bin/mktemp "${TMPDIR:-/tmp}/dream-skin-verify.XXXXXX")"
/bin/chmod 600 "$VERIFY_OUTPUT"
verify_args=(--verify --port "$PORT" --theme-dir "$THEME_DIR" --timeout-ms 20000)
[ "$DIRECT_LAUNCH" != "true" ] || verify_args+=(--prepare-first-frame)
[ "$STARTUP_SIGNAL" != "true" ] || verify_args+=(--startup-signal)
if "$NODE" "$INJECTOR" "${verify_args[@]}" >"$VERIFY_OUTPUT" 2>&3; then
  verify_code=0
else
  verify_code=$?
fi
if [ "$verify_code" -ne 0 ]; then
  # One more force inject before giving up
  "$NODE" "$INJECTOR" --once --port "$PORT" --theme-dir "$THEME_DIR" --timeout-ms 15000 >/dev/null 2>&1 || true
  if "$NODE" "$INJECTOR" "${verify_args[@]}" >"$VERIFY_OUTPUT" 2>&3; then
    verify_code=0
  else
    verify_code=$?
  fi
fi
if [ "$verify_code" -ne 0 ]; then
  if [ "$HOT_REUSED_WATCHER" = "true" ]; then
    fail "Injection verification failed. The existing watcher was kept for transaction recovery. See $INJECTOR_ERROR_LOG"
  fi
  # The watcher is normally launched directly (launchctl is only a fallback),
  # so a successful `launchctl remove` does not prove that the recorded PID
  # stopped.  Verify the PID/path/start-time tuple before deleting state; if
  # it cannot be stopped safely, preserve the state as evidence and fail
  # closed instead of leaving an orphan watcher that can reinject later.
  if ! stop_recorded_injector; then
    fail "Injection verification failed and the recorded injector could not be stopped safely; state was preserved. See $INJECTOR_ERROR_LOG"
  fi
  /bin/rm -f "$STATE_PATH"
  fail "Injection verification failed. The injector was stopped; see $INJECTOR_ERROR_LOG"
fi

if [ "$DIRECT_LAUNCH" = "true" ]; then
  "$NODE" -e '
    const fs = require("node:fs");
    const [verify, output, requestedAt] = process.argv.slice(1);
    const verified = JSON.parse(fs.readFileSync(verify, "utf8")).targets.map(item => item.result).filter(result => result.pass);
    const result = verified.find(result => Number.isFinite(result.startupFrames?.rendererReadyAt))
      ?? verified.find(result => result.surface !== "dot" && result.startupFrames?.documentHidden === false)
      ?? verified[0];
    if (!result) process.exit(1);
    fs.writeFileSync(output, JSON.stringify({ requestedAt: Number(requestedAt), verifiedAt: Date.now(), frames: result.startupFrames, video: result.video, mask: result.wallpaperMask }) + "\n", {mode: 0o600});
  ' "$VERIFY_OUTPUT" "$STATE_ROOT/direct-launch-timing.json" "$REQUESTED_AT"
fi

printf 'Codex Dream Skin Studio %s is active on loopback port %s.\n' "$SKIN_VERSION" "$PORT"
