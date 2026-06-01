# Mobile / iPad responsive adaptation — design

Date: 2026-06-01
Status: approved (design)

## Problem (evidence-based, observed in Playwright, not assumed)

The dashboard was only ever verified at desktop width. Driving every page at
phone (390px) and iPad (768 / 1024px) widths surfaced two distinct bug classes:

1. **Summary-card text truncates to ellipsis at the `md` ⅓-column width.**
   At `md` (900–1199px, i.e. iPad Pro portrait / landscape) the Apps and
   Destinations summary cards are `md:4` (~⅓ width ≈ 280px). Their values use
   MUI `noWrap`, so longer strings get cut:
   - Apps: the `↑ 出 546.9 MB · ↓ 入 3.8 GB` sub-line (added with the 公网合计
     up/down split) — truncated by ~41px → shows `↑ 出 546.9 MB · ↓ …`.
   - Destinations: the `N 个国家/地区` value — truncated by ~14px.
   Detector confirmed: leaf nodes with `text-overflow:ellipsis` and
   `scrollWidth > clientWidth`. Overview / Geo / Live / Settings cards are clean.

2. **Wide data tables clip their most important columns.**
   The tables have `minWidth` 760–980px and live in a horizontal-scroll
   container. On a phone only the first 1–2 columns show; the important ones
   (代理 / 公网合计 / 合计) are off-screen. This also bites **iPad**: the 256px
   permanent sidebar leaves only ~736px of content, so a 980px table clips
   代理/公网合计/合计 off the right while the mostly-empty 直连 columns occupy the
   visible space. Column ORDER makes it worse (low-value 直连 columns come first).

Separately, the user asked for a **collapsible sidebar** to reclaim width.

Pages: Overview, Live, Geo, Apps, Destinations, Settings. The app already uses
MUI `Grid2` with `xs:12` breakpoints, so summary/chart grids already stack;
the nav is already a temporary hamburger drawer below `md`. So the work is
targeted, not a rewrite.

## Goals

- No ellipsis truncation of card values/labels at any width.
- No horizontal **page** overflow at any width (tables may scroll inside their
  own container, but the important columns must be visible without scrolling).
- Phone (<sm) and iPad (md) both usable: important columns visible; secondary
  columns reachable.
- A collapsible sidebar (icon rail) on desktop/iPad.

Non-goals (YAGNI): no card-layout table rewrite (user chose trimmed columns),
no new design-system/breakpoint abstraction, no changes to already-stacking grids
beyond the fixes the audit found.

## Design

Breakpoints (MUI defaults): `xs<600`, `sm 600–899`, `md 900–1199`, `lg≥1200`.
"phone" = `<sm`; "iPad" spans `sm`–`md` (and `lg` for Pro landscape ≥1366).

### A. Card text fixes
- `SummaryStat` (Apps + Destinations local components): remove `noWrap` from the
  value and the optional `sub`, allowing them to wrap to a second line instead of
  truncating. Keep `noWrap` on the short label only.
- Shorten the Apps ↑/↓ sub-line: `↑ 546.9 MB · ↓ 3.8 GB` (drop the 出/入 words;
  the ↑/↓ arrows already convey direction).
- Audit `noWrap` on `KpiCard` (Overview) and the Destinations `SummaryStat`; the
  KPI values (e.g. `43.5 MB`) are short and fine — leave unless the detector flags.

### B. Responsive + reordered table columns
- **Column priority / order:** put the high-value columns first so they are never
  the ones clipped:
  - Apps: 应用 · **公网合计(↑↓)** · **合计** · 代理 · 局域网 · 直连·出↑ · 直连·入↓
  - Destinations: 目标地址 · 合计 · 类别 · 来源 · 国家 · 应用数
  - Geo: 国家 · 流量 · 占比 · 拆分条 · 下行 · 上行 · 目标数
  - Live: 应用 · 目标 · 速率 · 链路 · 存活时长
- **Progressive disclosure** via pure CSS on matching header+body cells
  (`sx={{ display: { xs:'none', sm:'table-cell' } }}` etc.), so it reacts to
  resize with no JS. Explicit Apps mapping (each column hidden below its breakpoint):
  - always: 应用, **公网合计(↑↓)**, **合计**
  - `≥sm` (600): + 代理
  - `≥md` (900): + 局域网/本地
  - `≥lg` (1200): + 直连·出↑, 直连·入↓  (full table)
  Analogous trim for the others (keep the first 2–3 high-value columns always,
  reveal the rest by `lg`):
  - Dests: always 目标地址 + 合计; `≥sm` 类别; `≥md` 来源; `≥lg` 国家 + 应用数.
  - Geo: always 国家 + 流量 + 占比; `≥md` 拆分条; `≥lg` 下行 + 上行 + 目标数.
  - Live: always 应用 + 目标 + 速率; `≥sm` 链路; `≥md` 存活时长.
- Keep each table's `TableContainer` horizontal-scroll as the final fallback, but
  with the reorder the visible columns are the useful ones.
- **App detail drawer**: add a compact nettop口径 breakdown block at the top of the
  *app* drawer — 公网合计(↑/↓) · 直连(↑/↓) · 代理 · 局域网 · 合计 — sourced from
  `/api/total/apps` (window-scoped, find the app row), matching the table exactly.
  This makes "hidden columns → tap to see all" true. The existing Clash
  donut/trend/related-dests stay as the complementary 目标视角 context. Degrades
  gracefully when the row/socks data is absent.

### C. Collapsible sidebar (icon rail)
- In `AdminShell`, for the permanent (`≥md`) drawer add a collapse toggle:
  expanded `256px` ↔ collapsed `64px` **icon rail** (icons only; full label shown
  as a hover `Tooltip`). The toggle is a button (e.g. in the app bar next to the
  title, or pinned at the drawer top). Selected-item highlight preserved.
- Persist the collapsed boolean in `localStorage` (e.g. `bv.sidebarCollapsed`),
  restored on load.
- The `<main>` margin/flex follows the drawer width so content reflows; with the
  rail the iPad content area grows ~190px → the table fits without clipping.
- Mobile (`<md`) is unchanged: hamburger temporary drawer.

### D. Verification (automated, not eyeballing)
- A Playwright detector run across **all 6 pages** at **390 / 768 / 1024 / 1180 /
  1366px**, asserting per page:
  - `documentElement.scrollWidth === clientWidth` (no page overflow),
  - zero leaf nodes with `text-overflow:ellipsis && scrollWidth>clientWidth`
    (no truncated card text),
  - the Apps/Dests/Geo/Live key columns (合计 etc.) are within the viewport.
- Plus screenshots per page/width for visual confirmation, and a check that the
  sidebar collapse toggle works + persists.
- Existing gates stay green: workspace typecheck, web `vite build`. (No server/core
  changes expected — this is front-end only; if the drawer block needs an
  app-filtered field, prefer reusing `/api/total/apps`.)

## Files (anticipated)
- `web/src/local/pages/Apps.tsx` — SummaryStat wrap fix, sub-line text, column
  reorder + responsive `display` per cell.
- `web/src/local/pages/Destinations.tsx` — SummaryStat wrap fix, column trim.
- `web/src/local/pages/Geo.tsx` — column trim.
- `web/src/local/pages/Live.tsx` (+ `components/LiveConnectionsTable.tsx`) — column trim.
- `web/src/local/components/DetailDrawer.tsx` — app nettop breakdown block.
- `web/src/local/AdminShell.tsx` — collapsible icon-rail sidebar + persistence.

## Risks
- Hiding cells must hide BOTH the `<th>` and every matching `<td>` or columns
  misalign — keep header/body `display` rules in lockstep (a shared per-column
  responsive descriptor avoids drift).
- Icon-rail tooltips must not appear on touch-only (use MUI default hover/focus).
- `localStorage` may be unavailable (private mode) — guard with try/catch, default
  expanded.
- The drawer's existing Clash trend/dest stays a different口径 than the new nettop
  block; label the block clearly (本时段 · nettop) to avoid confusion.
