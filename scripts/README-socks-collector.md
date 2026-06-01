# socks-collector — User LaunchAgent (no root)

The **socks-collector** attributes proxied traffic to the **app that
originated it**, writing per-minute buckets into a dedicated SQLite database
that the better-v2rayN server merges into its views.

Its data source is **`nettop`**, which reports per-process socket byte counts
for the **current user with no root required**. So — unlike the Little Snitch
collector (`README-ls-collector.md`), which needs root + a self-contained
bundle outside the TCC-protected project dir — this one runs straight from the
project via the same `scripts/svc.sh` + `tsx` path the Clash collector and the
web server already use. It is a plain `gui/<uid>` **LaunchAgent**, just like
them: **no root, no bundle, no Full Disk Access.**

## Two-source design

Proxied traffic reaches the wire by two different paths, so the collector reads
two sources and reconciles them:

1. **nettop (direct SOCKS):** apps configured to use the SOCKS proxy (e.g.
   `xray` on `:10808`) open sockets directly. `nettop` names the originating
   process, giving true **per-app** attribution for the direct-SOCKS path.
2. **Clash (TUN / UDP):** traffic captured by the TUN interface (and UDP that
   bypasses per-process socket accounting) is attributed via the Clash
   connections API instead, the same source the Clash collector uses.

Combining the two avoids the double-count / unattributable gap that either
source alone produces (see the Little Snitch design notes for the topology).

## Files

| Thing            | Path                                                            |
|------------------|-----------------------------------------------------------------|
| Agent label      | `com.better-v2rayn.socks-collector`                            |
| Installed plist  | `~/Library/LaunchAgents/com.better-v2rayn.socks-collector.plist`|
| Plist source     | `scripts/com.better-v2rayn.socks-collector.plist`              |
| Entry point      | `packages/socks-collector/src/index.ts` (via `scripts/svc.sh`) |
| Database         | `data/socks_traffic.db`  (`SOCKS_DB_PATH` in `scripts/svc.sh`) |
| Logs (out / err) | `data/logs/socks-collector.out.log` / `.err.log`              |

Environment is exported by `scripts/svc.sh`: `SOCKS_ENABLED=true` and
`SOCKS_DB_PATH="$PROJECT/data/socks_traffic.db"`.

## Install

```sh
bash /Users/zhb/better-v2rayN/scripts/install-socks-collector.sh
```

The installer (run as your **normal user**, not root): `plutil -lint`s the
plist, copies it to `~/Library/LaunchAgents/`, `launchctl bootout`s any old
instance, `launchctl bootstrap gui/$(id -u)`s the fresh copy (`RunAtLoad` +
`KeepAlive`), `enable`s it, and `kickstart -k`s it.

Then restart the server so it opens the now-present DB:

```sh
launchctl kickstart -k gui/$(id -u)/com.better-v2rayn.server
```

## Uninstall

```sh
bash /Users/zhb/better-v2rayN/scripts/uninstall-socks-collector.sh
```

`launchctl bootout`s the agent and removes the plist. It **leaves**
`data/socks_traffic.db` in place (your collected history); the server then
degrades to Clash-only attribution until the collector is reinstalled.

## Status & logs

```sh
launchctl print gui/$(id -u)/com.better-v2rayn.socks-collector
tail -f /Users/zhb/better-v2rayN/data/logs/socks-collector.out.log
```
