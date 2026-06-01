#!/bin/bash
#
# install-socks-collector.sh — install the better-v2rayN SOCKS traffic collector
# as a USER LaunchAgent (NO root, NO bundle).
#
# Unlike the Little Snitch collector, this one needs no special privileges: its
# data source is `nettop`, which reports per-process socket byte counts for the
# CURRENT USER with no root required. So it can run straight from the project
# dir via the same `scripts/svc.sh` + `tsx` path the Clash collector + server
# already use — a plain `gui/<uid>` LaunchAgent, just like them.
#
# Usage:   bash scripts/install-socks-collector.sh
#
set -euo pipefail

PROJECT="/Users/zhb/better-v2rayN"
LABEL="com.better-v2rayn.socks-collector"
PLIST_SRC="${PROJECT}/scripts/${LABEL}.plist"
PLIST_DEST="${HOME}/Library/LaunchAgents/${LABEL}.plist"
UID_NUM="$(id -u)"
DOMAIN="gui/${UID_NUM}"

# ---------------------------------------------------------------------------
# 0. Sanity: this is a USER agent — do NOT run as root.
# ---------------------------------------------------------------------------
if [[ "$UID_NUM" -eq 0 ]]; then
  echo "ERROR: run as your normal user, NOT root. nettop needs no sudo." >&2
  echo "       Just:  bash scripts/install-socks-collector.sh" >&2
  exit 1
fi

[[ -d "$PROJECT"   ]] || { echo "ERROR: project not found: $PROJECT" >&2; exit 1; }
[[ -f "$PLIST_SRC" ]] || { echo "ERROR: plist not found: $PLIST_SRC" >&2; exit 1; }

# ---------------------------------------------------------------------------
# 1. Validate the plist.
# ---------------------------------------------------------------------------
plutil -lint "$PLIST_SRC" >/dev/null

# ---------------------------------------------------------------------------
# 2. Copy the plist into the per-user LaunchAgents dir.
# ---------------------------------------------------------------------------
mkdir -p "${HOME}/Library/LaunchAgents"
cp "$PLIST_SRC" "$PLIST_DEST"
echo "Installed plist -> ${PLIST_DEST}"

# ---------------------------------------------------------------------------
# 3. (Re)bootstrap the agent into the user GUI domain. Idempotent: bootout the
#    old instance first (no-op if not loaded), then bootstrap the fresh copy.
# ---------------------------------------------------------------------------
launchctl bootout "${DOMAIN}/${LABEL}" 2>/dev/null || true
launchctl bootstrap "$DOMAIN" "$PLIST_DEST"
launchctl enable "${DOMAIN}/${LABEL}" 2>/dev/null || true
launchctl kickstart -k "${DOMAIN}/${LABEL}"
echo "Bootstrapped ${LABEL} (RunAtLoad, KeepAlive)."

# ---------------------------------------------------------------------------
# 4. Closing banner.
# ---------------------------------------------------------------------------
cat <<EOF

==========================================================================
 socks-collector installed as a USER LaunchAgent (no root, no bundle).

   Label : ${LABEL}
   Plist : ${PLIST_DEST}
   DB    : ${PROJECT}/data/socks_traffic.db   (SOCKS_DB_PATH in svc.sh)
   Logs  : ${PROJECT}/data/logs/socks-collector.out.log
           ${PROJECT}/data/logs/socks-collector.err.log

 nettop reports per-process bytes for YOUR user — no sudo needed.

 (a) Verify it loaded and is running:
       launchctl print ${DOMAIN}/${LABEL}

 (b) Restart the server so it reopens the now-present DB:
       launchctl kickstart -k ${DOMAIN}/com.better-v2rayn.server
==========================================================================
EOF
