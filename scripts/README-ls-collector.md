# ls-collector — Root LaunchDaemon (self-contained)

The **ls-collector** turns Little Snitch's `log-traffic` output into per-minute
traffic buckets in a dedicated SQLite database. The better-v2rayN server opens
that DB **read-only** and merges it with the Clash data to produce the
"全部流量 / all traffic" view (see the design spec,
`docs/superpowers/specs/2026-05-30-littlesnitch-all-traffic-design.md`, §4.1–§4.4).

## Why it runs as root — and why it lives outside the project dir

`log-traffic` returns data **only when invoked as root**, so the collector must
run as root. The robust way to keep a root process alive on macOS is a
**system-domain LaunchDaemon** (`/Library/LaunchDaemons/`, `root:wheel`,
`launchctl bootstrap system`).

**Critical TCC constraint:** the project lives in `~/Documents`, which is a
**TCC-protected** folder. A LaunchDaemon has **no Full Disk Access**, so it
cannot read code or write a log/DB under `~/Documents` — launchd kills the job
with `EX_CONFIG` (78) and an empty log. Therefore the installer makes the daemon
**fully self-contained under a non-protected location**, copying in everything
it needs so it never touches `~/Documents`:

```
/Library/Application Support/bv-ls-collector/
├── node                 # copied node binary (upgrade-proof; not from ~/.nvm at runtime)
├── ls-collector.cjs     # esbuild bundle of @bv/ls-collector + @bv/core (one file)
├── node_modules/
│   ├── better-sqlite3/  # native module (externalized from the bundle)
│   ├── bindings/
│   └── file-uri-to-path/
├── ls_traffic.db        # written by the daemon (chmod 644 → server reads it)
└── ls-collector.log     # stdout + stderr
```

This also means it survives `nvm` node upgrades (its own node is copied in).

The Clash collector and the web server keep running as your normal user. The
server reads the relocated DB via `LS_DB_PATH=/Library/Application Support/bv-ls-collector/ls_traffic.db`,
which is exported in `scripts/svc.sh`.

## Files

| Thing            | Path                                                              |
|------------------|-------------------------------------------------------------------|
| Daemon label     | `com.bv.ls-collector`                                             |
| Installed plist  | `/Library/LaunchDaemons/com.bv.ls-collector.plist`               |
| Plist source     | `scripts/com.bv.ls-collector.plist` (static; no templating)      |
| Install dir      | `/Library/Application Support/bv-ls-collector/`                  |
| Database         | `/Library/Application Support/bv-ls-collector/ls_traffic.db`     |
| Logs (out + err) | `/Library/Application Support/bv-ls-collector/ls-collector.log`  |

## Install

```sh
sudo bash /Users/zhb/better-v2rayN/scripts/install-ls-collector.sh
```

The installer (run via `sudo` from Terminal, which has the access to read the
project): resolves a `node` to copy; builds the self-contained bundle with the
project's `esbuild` (native `better-sqlite3` left external); copies the bundle +
`node` + native module(s) into the install dir; installs the static plist
(`plutil -lint`-validated) as `root:wheel 0644`; `launchctl bootstrap system`s
it (`RunAtLoad` + `KeepAlive`); waits for `ls_traffic.db` and `chmod 0644`s it so
the user-run server can read it.

Then reload the server so it opens the now-existing DB:

```sh
launchctl kickstart -k gui/$(id -u)/com.better-v2rayn.server
```

## Uninstall

```sh
sudo bash /Users/zhb/better-v2rayN/scripts/uninstall-ls-collector.sh
```

`launchctl bootout`s the daemon, removes the plist, and removes the install dir
(including the collected `ls_traffic.db`). The server then degrades to
Clash-only until reinstalled.

## Status & logs

```sh
sudo launchctl print system/com.bv.ls-collector | grep -E 'state|pid|last exit'
tail -f "/Library/Application Support/bv-ls-collector/ls-collector.log"
```

## Manual rebuild of just the bundle (no install)

```sh
npm --prefix packages/ls-collector run build:bundle   # -> packages/ls-collector/dist/ls-collector.cjs
```

## Manual test of the data source (sudo, no daemon)

```sh
sudo "/Applications/Little Snitch.app/Contents/Components/littlesnitch" \
  log-traffic -b "$(date -v-1M '+%Y-%m-%d %H:%M:%S')" -e "$(date '+%Y-%m-%d %H:%M:%S')" | head -n 20
```

CSV columns:

```
date,direction,uid,ipAddress,remoteHostname,protocol,port,connectCount,denyCount,byteCountIn,byteCountOut,connectingExecutable,parentAppExecutable
```

> The committed fixture `test-fixtures/ls_sample.csv` (3929 rows) lets the unit
> tests exercise parsing/classification **without** root or the real CLI.
