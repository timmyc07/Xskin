#!/bin/bash

set -euo pipefail
. "$(cd "$(dirname "$0")" && pwd -P)/common-macos.sh"
EMBEDDED="false"
if [ "${1:-}" = --embedded ]; then EMBEDDED="true"; shift; fi
discover_codex_app
require_macos_runtime
ensure_state_root
runtime_matches() {
  [ -s "$INSTALL_ROOT/scripts/background-studio.mjs" ] || return 1
  # Use one Node process for version and byte comparisons of the runtime payloads.
  "$NODE" -e '
    const fs = require("node:fs");
    const [installed, source, ...files] = process.argv.slice(1);
    const isFile = file => fs.statSync(file, { throwIfNoEntry: false })?.isFile();
    const versionFiles = [installed + "/VERSION", source + "/VERSION"];
    if (versionFiles.every(isFile)) {
      const versions = versionFiles.map(file => fs.readFileSync(file, "utf8").trim());
      if (versions.every(version => /^\d+\.\d+\.\d+$/.test(version))) {
        const [current, candidate] = versions.map(version => version.split(".").map(BigInt));
        const difference = current.findIndex((part, i) => part !== candidate[i]);
        if (difference >= 0 && current[difference] > candidate[difference]) process.exit(0);
      }
    }
    const separator = files.indexOf("--");
    const relativeFiles = (root, paths) => new Set(paths.filter(isFile).map(file => file.slice(root.length + 1)));
    const sourceFiles = relativeFiles(source, files.slice(0, separator));
    const installedFiles = relativeFiles(installed, files.slice(separator + 1));
    if (installedFiles.size !== sourceFiles.size) process.exit(1);
    for (const file of sourceFiles) {
      if (!installedFiles.has(file)) process.exit(1);
      if (!fs.readFileSync(source + "/" + file).equals(fs.readFileSync(installed + "/" + file))) process.exit(1);
    }
  ' "$INSTALL_ROOT" "$PROJECT_ROOT" \
    "$PROJECT_ROOT/VERSION" "$PROJECT_ROOT"/scripts/* "$PROJECT_ROOT"/assets/*.css "$PROJECT_ROOT"/assets/*.js "$PROJECT_ROOT"/bin/* -- \
    "$INSTALL_ROOT/VERSION" "$INSTALL_ROOT"/scripts/* "$INSTALL_ROOT"/assets/*.css "$INSTALL_ROOT"/assets/*.js "$INSTALL_ROOT"/bin/*
}
if [ "$PROJECT_ROOT" != "$INSTALL_ROOT" ] && ! runtime_matches; then
  install_args=(--no-launchers --no-launch)
  [ "$EMBEDDED" != "true" ] || install_args+=(--prepare-only)
  "$SCRIPT_DIR/install-dream-skin-macos.sh" "${install_args[@]}" >&2
fi
if [ "${1:-}" = status ] && { [ -e "$THEME_DIR/.studio-transaction.json" ] || [ -L "$THEME_DIR/.studio-transaction.json" ]; }; then
  if recovery_output="$("$NODE" "$INSTALL_ROOT/scripts/background-studio.mjs" recover)"; then :
  else
    recovery_code=$?
    if [ "$recovery_code" -ne 75 ]; then printf '%s\n' "$recovery_output"; exit "$recovery_code"; fi
  fi
fi
if [ "$EMBEDDED" = "true" ]; then
  exec "$NODE" "$INSTALL_ROOT/scripts/background-studio.mjs" --embedded "$@"
fi
exec "$NODE" "$INSTALL_ROOT/scripts/background-studio.mjs" "$@"
