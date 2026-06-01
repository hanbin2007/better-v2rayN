# Mobile / iPad Responsive Adaptation — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (or subagent-driven-development) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Make every dashboard page usable at phone (390px) and iPad (768/1024px) widths — no truncated card text, no clipped key table columns — and add a collapsible icon-rail sidebar.

**Architecture:** Pure-CSS responsive `display` on table cells (header+body in lockstep) + reordered columns so high-value columns are never the clipped ones; remove `noWrap` where it truncates card values; add a nettop breakdown block to the app detail drawer; collapse the permanent sidebar to a 64px icon rail (state in `localStorage`). Front-end only — no server/core changes.

**Tech Stack:** React 18, MUI v6 (`Grid2`, `Drawer`, `Tooltip`, `sx` responsive objects), Vite, Playwright (verification).

**Codebase adaptations:**
- **No git repo** at `/Users/zhb/better-v2rayN` → no `git commit` steps. The per-task checkpoint is: `cd web && npm run build` (this runs `tsc` + vite) must pass, then the Playwright detector at the target width must report **zero ellipsis / zero page-overflow**.
- **TDD adapted to visual work:** the executable "test" is the Playwright detector (`DETECTOR` below) run at a specific width. For each fix: confirm the detector reports the bug *before*, then zero *after*.

**Shared detector** (run via `browser_evaluate`, returns issues; "pass" = `pageOverflow===0 && ellipsis.length===0` and the named key columns are within the viewport):
```js
() => {
  const W = document.documentElement.clientWidth;
  const ell = [];
  for (const el of document.querySelectorAll('body *')) {
    const cs = getComputedStyle(el);
    if (cs.display==='none'||cs.visibility==='hidden') continue;
    if (el.children.length===0 && cs.textOverflow==='ellipsis' && el.scrollWidth>el.clientWidth+1)
      ell.push({ cut: el.scrollWidth-el.clientWidth, txt:(el.textContent||'').trim().slice(0,60) });
  }
  return { page: location.pathname, vw: W,
    pageOverflow: document.documentElement.scrollWidth - W, ellipsis: ell };
}
```
Server is already running (tsx-from-source on :8787, serves `web/build`); after each `npm run build`, clear the SW+caches in the Playwright page (`getRegistrations().unregister()` + `caches.delete`) and reload before running the detector.

---

## File Structure
- `web/src/local/pages/Apps.tsx` — SummaryStat wrap fix + ↑/↓ text; table column reorder + responsive `display`.
- `web/src/local/pages/Destinations.tsx` — SummaryStat wrap fix; table column responsive `display`.
- `web/src/local/pages/Geo.tsx` — table column responsive `display`.
- `web/src/local/pages/Live.tsx` + `web/src/local/components/LiveConnectionsTable.tsx` — table column responsive `display`.
- `web/src/local/components/DetailDrawer.tsx` — app nettop breakdown block.
- `web/src/local/AdminShell.tsx` — collapsible icon-rail sidebar + persistence.

---

## Task 1: Card text fixes (Apps + Destinations summary cards)

**Files:**
- Modify: `web/src/local/pages/Apps.tsx` (the local `SummaryStat` component + the 出公网 usage)
- Modify: `web/src/local/pages/Destinations.tsx` (the local `SummaryStat` component)

- [ ] **Step 1: Confirm the bug (detector at 1024 on /apps)**

Resize Playwright to 1024×1366, navigate `http://127.0.0.1:8787/apps?range=24h`, run `DETECTOR`.
Expected: `ellipsis` contains `↑ 出 … · ↓ 入 …` (cut > 0). Also run on `/destinations`: `ellipsis` contains `N 个国家/地区`.

- [ ] **Step 2: Apps `SummaryStat` — allow wrap**

In `Apps.tsx` `SummaryStat`, remove `noWrap` from the value Typography and the `sub` Typography:
```tsx
<Typography variant="h6" fontWeight={700} lineHeight={1.2}>
  {value}
</Typography>
...
{sub && !loading && (
  <Typography variant="caption" color="text.secondary" sx={{ display: "block", fontVariantNumeric: "tabular-nums" }}>
    {sub}
  </Typography>
)}
```
(Keep `noWrap` on the short `label` Typography only.)

- [ ] **Step 3: Apps — shorten the ↑/↓ sub-line**

In the 出公网 `SummaryStat` usage, drop the 出/入 words:
```tsx
sub={`↑ ${formatBytes(publicSentTotal)} · ↓ ${formatBytes(publicRecvTotal)}`}
```

- [ ] **Step 4: Destinations `SummaryStat` — allow wrap**

In `Destinations.tsx` `SummaryStat`, remove `noWrap` from the value Typography:
```tsx
<Typography variant="h6" fontWeight={700} lineHeight={1.2}>
  {value}
</Typography>
```

- [ ] **Step 5: Build + verify**

Run: `cd web && npm run build` → expected: builds, no TS errors.
Clear SW+caches, reload `/apps?range=24h` at 1024, run `DETECTOR` → expected `ellipsis: []`. Same for `/destinations`.

---

## Task 2: Apps table — reorder + responsive columns

**Files:**
- Modify: `web/src/local/pages/Apps.tsx` (TableHead + TableBody)

- [ ] **Step 1: Add a per-column responsive display map**

Near the top of the `Apps` component body, add:
```tsx
// Column visibility by breakpoint (header + body cells share these so they stay aligned).
const COL = {
  proxy: { display: { xs: "none", sm: "table-cell" } },
  lan: { display: { xs: "none", md: "table-cell" } },
  directUp: { display: { xs: "none", lg: "table-cell" } },
  directDown: { display: { xs: "none", lg: "table-cell" } },
} as const;
```

- [ ] **Step 2: Reorder + tag the header cells**

Reorder the `<TableHead>` `<TableRow>` cells to: 应用 · 公网合计 · 合计 · 代理 · 局域网/本地 · 直连·出↑ · 直连·入↓. Apply `sx={COL.*}` to the four secondary columns. Example for the moved/tagged cells:
```tsx
<SortableTableCell columnKey="displayName" sort={sort} onSort={setSort}>{t("local.apps.colApp")}</SortableTableCell>
<SortableTableCell columnKey="internetTotal" sort={sort} onSort={setSort} align="right">
  公网合计 …(existing tooltip)…
</SortableTableCell>
<SortableTableCell columnKey="scopeTotal" sort={sort} onSort={setSort} align="right">{t("local.totalApps.colTotal")}</SortableTableCell>
<SortableTableCell columnKey="proxiedBytes" sort={sort} onSort={setSort} align="right" sx={COL.proxy}>代理 …</SortableTableCell>
<SortableTableCell columnKey="lanTotal" sort={sort} onSort={setSort} align="right" sx={COL.lan}>局域网/本地</SortableTableCell>
<SortableTableCell columnKey="internetSent" sort={sort} onSort={setSort} align="right" sx={COL.directUp}>直连 · 出 ↑ …</SortableTableCell>
<SortableTableCell columnKey="internetRecv" sort={sort} onSort={setSort} align="right" sx={COL.directDown}>直连 · 入 ↓</SortableTableCell>
```
(Confirm `SortableTableCell` forwards `sx` to its `TableCell`; if not, wrap the secondary columns in a plain `NoWrapTableCell` with the sort affordance, or add `sx` passthrough to `SortableTableCell` — check `web/src/local/components/SortableTableCell.tsx` first.)

- [ ] **Step 3: Reorder + tag the body cells (same order, same `sx`)**

Reorder each row's `<NoWrapTableCell>`s to match: 应用, 公网合计(with ↑/↓ block), 合计, 代理 (`sx={COL.proxy}`), 局域网 (`sx={COL.lan}`), 直连出↑ (`sx={COL.directUp}`), 直连入↓ (`sx={COL.directDown}`). The 公网合计 and 合计 cells keep their current markup; only their position and the secondary cells' `sx` change.

- [ ] **Step 4: Reduce table `minWidth`**

Change `<Table size="small" sx={{ minWidth: 980 }}>` to `sx={{ minWidth: { xs: 0, lg: 980 } }}` so it doesn't force horizontal scroll on phone (the hidden columns no longer need the width).

- [ ] **Step 5: Build + verify across widths**

`cd web && npm run build`. Clear SW, then at **390 / 768 / 1024 / 1366** on `/apps?range=24h`: run `DETECTOR` (expect `pageOverflow:0`, `ellipsis:[]`) and assert 公网合计 + 合计 header cells are visible (`getBoundingClientRect().right <= clientWidth`). Screenshot 390 + 1024 to confirm 公网合计/合计 are on-screen and the column header/body alignment is correct.

---

## Task 3: Destinations / Geo / Live tables — responsive columns

**Files:**
- Modify: `web/src/local/pages/Destinations.tsx`
- Modify: `web/src/local/pages/Geo.tsx`
- Modify: `web/src/local/components/LiveConnectionsTable.tsx`

- [ ] **Step 1: Destinations**

Add a `COL` map: `category {xs:'none',sm:'table-cell'}`, `source {xs:'none',md:'table-cell'}`, `country {xs:'none',lg:'table-cell'}`, `apps {xs:'none',lg:'table-cell'}`. Reorder header+body to 目标地址 · 合计 · 类别 · 来源 · 国家 · 应用数 and apply `sx` to the four secondary columns (header `NoWrapTableCell`/`SortableTableCell` and the matching body `NoWrapTableCell`). Change `<Table … sx={{ minWidth: 920 }}>` → `sx={{ minWidth: { xs: 0, lg: 920 } }}`.

- [ ] **Step 2: Geo**

`COL`: `split {xs:'none',md:'table-cell'}`, `down {xs:'none',lg:'table-cell'}`, `up {xs:'none',lg:'table-cell'}`, `dests {xs:'none',md:'table-cell'}`. Keep 国家 · 流量(total) · 占比 always. Apply `sx` to 拆分条(`colSplit`)/下行/上行/目标数 header+body cells. Change `minWidth: 760` → `{ xs: 0, md: 760 }`.

- [ ] **Step 3: Live**

In `LiveConnectionsTable.tsx`, add `COL`: `chain {xs:'none',sm:'table-cell'}`, `age {xs:'none',md:'table-cell'}`. Keep 应用 · 目标 · 速率 always; apply `sx` to 链路 + 存活时长 header+body. If the table has a `minWidth`, make it `{ xs: 0, md: <orig> }`.

- [ ] **Step 4: Build + verify**

`cd web && npm run build`. For `/destinations`, `/geo`, `/live` at **390 / 768 / 1024**: `DETECTOR` → `pageOverflow:0`. Screenshot each at 390 to confirm the kept columns render and header/body stay aligned.

---

## Task 4: App detail drawer — nettop breakdown block

**Files:**
- Modify: `web/src/local/components/DetailDrawer.tsx`

- [ ] **Step 1: Fetch the nettop row for an app**

In `DetailDrawer`, add a resource (only for `target.kind === "app"`):
```tsx
const nettop = useApiResource(
  async (signal) => {
    if (!target || target.kind !== "app") return undefined;
    const res = await localApi.getTotalApps({ from: window.from, to: window.to }, signal);
    return res.rows.find((r) => r.app === target.id);
  },
  [target?.kind, target?.id, window.from, window.to],
);
```

- [ ] **Step 2: Render the breakdown block (app only)**

Above the existing proxy/direct donut, when `target?.kind === "app"`, render a compact block labeled `本时段 · nettop`:
```tsx
{target?.kind === "app" && (() => {
  const r = nettop.data;
  const rows: [string, string][] = r ? [
    ["公网合计", `${formatBytes(r.internetSent + r.internetRecv + r.proxiedBytes)}  (↑ ${formatBytes(r.internetSent + r.proxiedSent)} · ↓ ${formatBytes(r.internetRecv + r.proxiedRecv)})`],
    ["直连", `↑ ${formatBytes(r.internetSent)} · ↓ ${formatBytes(r.internetRecv)}`],
    ["代理", formatBytes(r.proxiedBytes)],
    ["局域网/本地", formatBytes(r.lanTotal)],
    ["合计", formatBytes(r.scopeTotal + r.proxiedBytes)],
  ] : [];
  return (
    <Box>
      <Typography variant="subtitle2" fontWeight={600} sx={{ mb: 1 }}>本时段 · nettop</Typography>
      {nettop.loading ? <Skeleton variant="rounded" height={120} /> : !r ? (
        <Typography variant="body2" color="text.secondary">本时段无数据</Typography>
      ) : (
        <Stack spacing={0.75}>
          {rows.map(([k, v]) => (
            <Box key={k} sx={{ display: "flex", justifyContent: "space-between", gap: 2 }}>
              <Typography variant="body2" color="text.secondary">{k}</Typography>
              <Typography variant="body2" sx={{ fontVariantNumeric: "tabular-nums", textAlign: "right" }}>{v}</Typography>
            </Box>
          ))}
        </Stack>
      )}
    </Box>
  );
})()}
```
Add `nettop.loading` to the drawer's `loading` aggregation if desired. Keep the existing donut/trend/related sections (the Clash 目标视角 context).

- [ ] **Step 3: Build + verify**

`cd web && npm run build`. At 390px, open `/apps`, tap a row (e.g. Docker) → drawer is full-width; confirm the `本时段 · nettop` block shows 公网合计/直连/代理/局域网/合计 matching the table row (compare to the table's Docker numbers). Screenshot.

---

## Task 5: Collapsible icon-rail sidebar

**Files:**
- Modify: `web/src/local/AdminShell.tsx`

- [ ] **Step 1: Collapsed state + persistence**

Add constants + state:
```tsx
const RAIL_WIDTH = 64;
const COLLAPSE_KEY = "bv.sidebarCollapsed";
const [collapsed, setCollapsed] = useState<boolean>(() => {
  try { return localStorage.getItem(COLLAPSE_KEY) === "1"; } catch { return false; }
});
const toggleCollapsed = () => setCollapsed((v) => {
  const next = !v;
  try { localStorage.setItem(COLLAPSE_KEY, next ? "1" : "0"); } catch { /* ignore */ }
  return next;
});
const drawerW = collapsed ? RAIL_WIDTH : DRAWER_WIDTH;
```

- [ ] **Step 2: Collapse-aware drawer content**

Make `drawerContent` a function of `collapsed`: when collapsed, hide `ListItemText` and wrap each `ListItemButton` in a `Tooltip title={label} placement="right"`, and center the icon (`ListItemIcon` `minWidth:0`, `justifyContent:center`, button `justifyContent:center`). When expanded, current layout.
```tsx
const renderNav = (isRail: boolean) => (
  <Box sx={{ overflow: "auto", px: isRail ? 0.5 : 1, py: 2 }}>
    <List>
      {navItems.map((item) => {
        const selected = location.pathname.startsWith(item.path);
        const btn = (
          <ListItemButton key={item.path} selected={selected} onClick={() => onNavigate(item.path)}
            sx={{ mb: 0.5, justifyContent: isRail ? "center" : "flex-start", px: isRail ? 1 : 2 }}>
            <ListItemIcon sx={{ minWidth: isRail ? 0 : 40, color: selected ? "primary.main" : "inherit" }}>{item.icon}</ListItemIcon>
            {!isRail && <ListItemText primary={t(item.labelKey)} />}
          </ListItemButton>
        );
        return isRail
          ? <Tooltip key={item.path} title={t(item.labelKey)} placement="right">{btn}</Tooltip>
          : btn;
      })}
    </List>
  </Box>
);
```

- [ ] **Step 3: Toggle button (desktop only) + apply width**

In the permanent `Drawer` branch, set width to `drawerW` (both the `Drawer` `sx.width` and `.MuiDrawer-paper` width), add `transition` on width, and render a collapse toggle (a `ChevronLeft`/`ChevronRight` `IconButton`) — e.g. just under the `<Toolbar />` spacer. On mobile keep the existing temporary drawer (full `DRAWER_WIDTH`, no toggle). Render `renderNav(!isMobile && collapsed)` for permanent, `renderNav(false)` for mobile.
```tsx
<Drawer variant="permanent"
  sx={{ width: drawerW, flexShrink: 0, "& .MuiDrawer-paper": { width: drawerW, boxSizing: "border-box", borderRight: (tm)=>`1px solid ${tm.palette.divider}`, bgcolor: "background.paper", overflowX: "hidden", transition: (tm)=>tm.transitions.create("width", { duration: tm.transitions.duration.shorter }) } }}>
  <Toolbar />
  <Divider />
  <Box sx={{ display: "flex", justifyContent: collapsed ? "center" : "flex-end", px: 1, py: 0.5 }}>
    <IconButton size="small" onClick={toggleCollapsed} aria-label="toggle sidebar">
      {collapsed ? <ChevronRight fontSize="small" /> : <ChevronLeft fontSize="small" />}
    </IconButton>
  </Box>
  {renderNav(collapsed)}
</Drawer>
```
Import `ChevronLeft, ChevronRight` from `@mui/icons-material`.

- [ ] **Step 4: Build + verify**

`cd web && npm run build`. At 1024px on `/apps`: toggle collapse → sidebar shrinks to 64px icon rail, content widens; hover an icon → tooltip with the label; reload → state persists (still collapsed). Re-run the Task 2 `DETECTOR`/column-visibility check while collapsed (more columns should now fit). Screenshot collapsed + expanded.

---

## Task 6: Full-matrix verification

- [ ] **Step 1: Sweep all pages × widths**

For each page (`/overview`, `/live`, `/geo`, `/apps`, `/destinations`, `/settings`) at **390 / 768 / 1024 / 1180 / 1366**: clear SW once, navigate, run `DETECTOR`. PASS = every result has `pageOverflow:0` and `ellipsis:[]`. Record any failures and fix inline (return to the owning task).

- [ ] **Step 2: Interaction checks**

- Mobile (390): hamburger opens the temporary nav drawer; tapping a row opens the full-width detail drawer with the nettop block.
- iPad (1024): sidebar collapse toggle + persistence; tables show the high-value columns without horizontal scroll (collapsed).

- [ ] **Step 3: Final build + screenshots**

`cd web && npm run build` clean. Capture one screenshot per page at 390 and 1024 for the record. Clean up temp screenshots from the cwd.

---

## Self-review notes
- Spec §A → Task 1. §B (reorder+responsive) → Tasks 2–3; (drawer block) → Task 4. §C → Task 5. §D → Task 6.
- Header/body `display` kept in lockstep via the shared `COL` maps (spec risk #1).
- Tooltip hover/focus is MUI default (spec risk #2). `localStorage` guarded with try/catch (risk #3). Drawer block labeled `本时段 · nettop` (risk #4).
- No types/props invented beyond `TotalAppRow` fields already in `web/src/local/api/types.ts` (`internetSent/Recv`, `proxiedSent/Recv`, `proxiedBytes`, `lanTotal`, `scopeTotal`).
