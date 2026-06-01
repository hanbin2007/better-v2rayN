#!/bin/bash
#
# uninstall-socks-collector.sh — remove the better-v2rayN SOCKS collector
# USER LaunchAgent.
#
# Usage:   bash scripts/uninstall-socks-collector.sh
#
set -euo pipefail

PROJECT="/Users/zhb/better-v2rayN"
LABEL="com.better-v2rayn.socks-collector"
PLIST_DEST="${HOME}/Library/LaunchAgents/${LABEL}.plist"
UID_NUM="$(id -u)"
DOMAIN="gui/${UID_NUM}"

if [[ "$UID_NUM" -eq 0 ]]; then
  echo "ERROR: run as your normal user, NOT root." >&2
  exit 1
fi

# Boot the agent out of the user GUI domain (no-op if not loaded).
if launchctl print "${DOMAIN}/${LABEL}" >/dev/null 2>&1; then
  launchctl bootout "${DOMAIN}/${LABEL}" 2>/dev/null || true
  echo "Booted out ${LABEL}."
fi

rm -f "$PLIST_DEST" && echo "Removed ${PLIST_DEST}."

echo "Done. Left ${PROJECT}/data/socks_traffic.db in place (collected history)."
echo " (scripts/svc.sh keeps SOCKS_DB_PATH; the server just degrades to"
echo "  Clash-only attribution until the collector is reinstalled.)"
