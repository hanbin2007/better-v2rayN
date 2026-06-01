#!/bin/bash
#
# install-ls-collector.sh — install the better-v2rayN Little Snitch traffic
# collector as a ROOT LaunchDaemon, SELF-CONTAINED under
#   /Library/Application Support/bv-ls-collector
#
# WHY NOT run it from the project dir: the project lives in ~/Documents, a
# TCC-protected folder. A LaunchDaemon has no Full Disk Access, so it cannot
# read the code or write a log/DB under ~/Documents — launchd kills it with
# EX_CONFIG (78) and an empty log. So we copy a self-contained bundle + its own
# node binary + the native better-sqlite3 module into a non-protected dir. The
# daemon then needs no special permissions and survives node upgrades.
#
# `littlesnitch log-traffic` (the data source) also requires root, which is why
# the collector runs as root in the first place.
#
# Usage:   sudo bash scripts/install-ls-collector.sh
#
set -euo pipefail

PROJECT_DIR="/Users/zhb/better-v2rayN"
LABEL="com.bv.ls-collector"
PLIST_SRC="${PROJECT_DIR}/scripts/${LABEL}.plist"
PLIST_DEST="/Library/LaunchDaemons/${LABEL}.plist"
INSTALL_DIR="/Library/Application Support/bv-ls-collector"
DB_FILE="${INSTALL_DIR}/ls_traffic.db"
LOG_FILE="${INSTALL_DIR}/ls-collector.log"

# ---------------------------------------------------------------------------
# 1. Must be root.
# ---------------------------------------------------------------------------
if [[ "$(id -u)" -ne 0 ]]; then
  echo "ERROR: run with sudo:  sudo bash scripts/install-ls-collector.sh" >&2
  exit 1
fi
RUN_USER="${SUDO_USER:-$(stat -f '%Su' "$PROJECT_DIR")}"

[[ -d "$PROJECT_DIR" ]] || { echo "ERROR: project not found: $PROJECT_DIR" >&2; exit 1; }
[[ -f "$PLIST_SRC"   ]] || { echo "ERROR: plist not found: $PLIST_SRC" >&2; exit 1; }

ESBUILD="${PROJECT_DIR}/node_modules/.bin/esbuild"
ENTRY="${PROJECT_DIR}/packages/ls-collector/src/index.ts"
BSQLITE="${PROJECT_DIR}/node_modules/better-sqlite3"
[[ -f "$ESBUILD" ]]  || { echo "ERROR: esbuild missing — run 'npm install' in $PROJECT_DIR first." >&2; exit 1; }
[[ -f "$ENTRY"   ]]  || { echo "ERROR: collector entry missing: $ENTRY" >&2; exit 1; }
[[ -d "$BSQLITE" ]]  || { echo "ERROR: better-sqlite3 missing — run 'npm install' first." >&2; exit 1; }

# ---------------------------------------------------------------------------
# 2. Resolve a node binary to COPY (so the daemon is upgrade-proof and lives
#    outside ~/Documents). Prefer the invoking user's node, then the pinned nvm.
# ---------------------------------------------------------------------------
NODE_BIN="$(sudo -u "$RUN_USER" -i bash -lc 'command -v node' 2>/dev/null || true)"
[[ -x "$NODE_BIN" ]] || NODE_BIN="/Users/zhb/.nvm/versions/node/v22.21.0/bin/node"
[[ -x "$NODE_BIN" ]] || { echo "ERROR: no node binary found to copy." >&2; exit 1; }
echo "Using node: ${NODE_BIN} ($("$NODE_BIN" -v))"

# ---------------------------------------------------------------------------
# 3. Prepare the install dir.
# ---------------------------------------------------------------------------
mkdir -p "${INSTALL_DIR}/node_modules"

# ---------------------------------------------------------------------------
# 4. Build the self-contained bundle (esbuild, run via the copied node), with
#    the native better-sqlite3 left external (it cannot be bundled).
# ---------------------------------------------------------------------------
echo "Building self-contained bundle..."
# esbuild's launcher runs via its own `#!/usr/bin/env node` shebang, so put the
# resolved node on PATH and invoke it directly (running `node <esbuild>` fails).
PATH="$(dirname "$NODE_BIN"):${PATH}" "$ESBUILD" "$ENTRY" \
  --bundle --platform=node --format=cjs --target=node22 \
  --external:better-sqlite3 \
  --outfile="${INSTALL_DIR}/ls-collector.cjs"

# ---------------------------------------------------------------------------
# 5. Copy the externalized native module(s) the bundle requires at runtime.
# ---------------------------------------------------------------------------
for d in better-sqlite3 bindings file-uri-to-path; do
  if [[ -d "${PROJECT_DIR}/node_modules/$d" ]]; then
    rm -rf "${INSTALL_DIR}/node_modules/$d"
    cp -R "${PROJECT_DIR}/node_modules/$d" "${INSTALL_DIR}/node_modules/"
  fi
done

# ---------------------------------------------------------------------------
# 6. Copy the node binary into the install dir.
# ---------------------------------------------------------------------------
cp "$NODE_BIN" "${INSTALL_DIR}/node"

# Ownership + perms: root-owned, world-readable/traversable so the user-run
# server can open the DB read-only.
chown -R root:wheel "$INSTALL_DIR"
chmod -R go-w "$INSTALL_DIR"
chmod 755 "$INSTALL_DIR" "${INSTALL_DIR}/node"
touch "$LOG_FILE"; chmod 644 "$LOG_FILE"

# ---------------------------------------------------------------------------
# 7. Install + (re)load the daemon.
# ---------------------------------------------------------------------------
plutil -lint "$PLIST_SRC" >/dev/null
if launchctl print "system/${LABEL}" >/dev/null 2>&1; then
  echo "Booting out existing daemon before reinstall..."
  launchctl bootout "system/${LABEL}" 2>/dev/null || true
fi
install -m 0644 -o root -g wheel "$PLIST_SRC" "$PLIST_DEST"
launchctl bootstrap system "$PLIST_DEST"
launchctl enable "system/${LABEL}" 2>/dev/null || true
echo "Bootstrapped ${LABEL} (RunAtLoad, KeepAlive)."

# ---------------------------------------------------------------------------
# 8. Wait for the DB (backfill creates it within seconds), then make it
#    server-readable.
# ---------------------------------------------------------------------------
echo -n "Waiting for ${DB_FILE}"
for _ in $(seq 1 30); do [[ -f "$DB_FILE" ]] && break; echo -n "."; sleep 1; done; echo
if [[ -f "$DB_FILE" ]]; then
  chmod 644 "$DB_FILE" "${DB_FILE}-wal" "${DB_FILE}-shm" 2>/dev/null || true
  echo "ls_traffic.db ready and readable."
else
  echo "NOTE: DB not created yet — check the log: ${LOG_FILE}" >&2
fi

cat <<EOF

==========================================================================
 ls-collector installed (self-contained, no Full Disk Access needed).

   Install dir : ${INSTALL_DIR}
   DB          : ${DB_FILE}
   Log         : ${LOG_FILE}
   Plist       : ${PLIST_DEST}

 Status:    sudo launchctl print system/${LABEL} | grep -E 'state|pid|last exit'
 Logs:      tail -f '${LOG_FILE}'
 Uninstall: sudo bash ${PROJECT_DIR}/scripts/uninstall-ls-collector.sh

 The server reads LS_DB_PATH=${DB_FILE} (wired in scripts/svc.sh). Reload the
 server agent so it opens the now-existing DB:
   launchctl kickstart -k gui/\$(id -u)/com.better-v2rayn.server
==========================================================================
EOF
