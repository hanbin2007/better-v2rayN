#!/bin/bash
#
# uninstall-ls-collector.sh — remove the better-v2rayN Little Snitch collector
# LaunchDaemon and its self-contained install dir.
#
# Usage:   sudo bash scripts/uninstall-ls-collector.sh
#
set -euo pipefail

LABEL="com.bv.ls-collector"
PLIST_DEST="/Library/LaunchDaemons/${LABEL}.plist"
INSTALL_DIR="/Library/Application Support/bv-ls-collector"

if [[ "$(id -u)" -ne 0 ]]; then
  echo "ERROR: run with sudo:  sudo bash scripts/uninstall-ls-collector.sh" >&2
  exit 1
fi

# Boot the daemon out of the system domain (no-op if not loaded).
if launchctl print "system/${LABEL}" >/dev/null 2>&1; then
  launchctl bootout "system/${LABEL}" 2>/dev/null || true
  echo "Booted out ${LABEL}."
fi
rm -f "$PLIST_DEST" && echo "Removed ${PLIST_DEST}."

# Remove the self-contained install dir (bundle, node, native module, DB, log).
if [[ -d "$INSTALL_DIR" ]]; then
  rm -rf "$INSTALL_DIR"
  echo "Removed ${INSTALL_DIR} (including the collected ls_traffic.db history)."
fi

echo "Done. (scripts/svc.sh keeps LS_DB_PATH; the server just degrades to"
echo " Clash-only until the collector is reinstalled.)"
