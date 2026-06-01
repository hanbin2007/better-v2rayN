#!/bin/zsh
#
# launchd wrapper for better-v2rayN background services.
#
#   Usage: svc.sh <entry.ts relative to project root>
#
# launchd starts processes with a minimal PATH and no shell profile, so we set
# everything the daemons need explicitly here and then exec tsx on the given
# entry point. Node is pinned to the nvm install used during development.
#
PROJECT="/Users/zhb/better-v2rayN"
cd "$PROJECT" || exit 1

export PATH="/Users/zhb/.nvm/versions/node/v22.21.0/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export DB_PATH="$PROJECT/data/traffic.db"
export CLASH_ENDPOINT="http://127.0.0.1:10814"
export GEOIP_DB_PATH="/Users/zhb/Library/Application Support/v2rayN/bin/Country.mmdb"
export POLL_INTERVAL_MS="1000"
# Expose the dashboard on the LAN (bind 0.0.0.0). NOTE: there is NO auth — only
# enable this on a trusted network. Set back to 127.0.0.1 for loopback-only.
export SERVER_HOST="0.0.0.0"
# Little Snitch collector writes its DB to a non-TCC-protected location (see
# scripts/install-ls-collector.sh); the server opens it read-only for /api/total/*.
export LS_DB_PATH="/Library/Application Support/bv-ls-collector/ls_traffic.db"
# SOCKS collector: per-app proxied attribution via nettop (no root, same user).
# Writes to the project data dir; the server opens it read-only when present.
export SOCKS_ENABLED=true
export SOCKS_DB_PATH="$PROJECT/data/socks_traffic.db"

exec "$PROJECT/node_modules/.bin/tsx" "$1"
