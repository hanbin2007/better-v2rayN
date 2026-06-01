# better-v2rayN

A per-app network-traffic dashboard for a macOS proxy setup (xray SOCKS +
sing-box TUN, driven by v2rayN). It attributes **every app's traffic** — direct,
proxied, and LAN — at the socket layer, in a single self-consistent view.

## Architecture

npm-workspaces monorepo:

- **`@bv/core`** — pure parsing / aggregation + SQLite stores (Clash
  `traffic.db`, Little Snitch `ls_traffic.db`, nettop `socks_traffic.db`).
- **`@bv/collector`** — polls the Clash / sing-box API (per-app TUN traffic).
- **`@bv/ls-collector`** — Little Snitch `log-traffic` stream (root daemon;
  LAN / inbound + proxy egress).
- **`@bv/socks-collector`** — `nettop` poller (user agent; per-app
  socket-layer accounting — the single source behind the Apps / Overview口径).
- **`@bv/server`** — Fastify API (`:8787`) that also serves the web UI.
- **`web/`** — React dashboard (forked from Cloudreve, MUI).

The **Apps / Overview** figures come from one source (`nettop`, socket layer),
classified by destination into 代理 / 直连 / 局域网, so per-app totals reconcile
(出公网 + 局域网 = Σ 各 app 合计). Destinations / Geo / Live are a complementary
Clash "代理目标视角".

## Develop / run

```bash
npm install
cd web && npm run build && cd ..   # build the dashboard (served by the server)
npm run test --workspaces          # tests
npm run typecheck --workspaces
```

The collectors + server run as macOS LaunchAgents — see `scripts/`
(`svc.sh`, `install-*.sh`, the `com.better-v2rayn.*.plist` files). Configuration
is via environment variables; see `.env.example`. The dashboard is served at
`http://127.0.0.1:8787` (set `SERVER_HOST=0.0.0.0` for LAN — no auth).

## License

GPL-3.0-or-later. The frontend is forked from
[Cloudreve](https://github.com/cloudreve/frontend) (GPLv3); see `NOTICE` and
`LICENSE`.
