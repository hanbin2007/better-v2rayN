/**
 * Live active-connections table for the cockpit.
 *
 * Renders the `/api/live` connection list (core processes already excluded by
 * the backend), refreshed every second by the page. Columns: app (friendly name
 * + a domain/IP-aware glyph), destination (host or IP + country flag), chain
 * chip (proxy/direct), instantaneous ↓/↑ speed, and a self-updating relative
 * age. The table is client-side sortable by speed (combined ↓+↑) or age.
 *
 * Rows are keyed by connection id so React reconciles updates in place rather
 * than remounting — this is what makes the per-second refresh feel smooth (the
 * numbers tick, the rows don't flash). Clicking a row opens the shared detail
 * drawer scoped to that destination. An explicit empty state covers the idle
 * case (no active connections).
 */
import {
  Box,
  Chip,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
  useTheme,
} from "@mui/material";
import type { SxProps, Theme } from "@mui/material";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { NoWrapTableCell, StyledTableContainerPaper } from "../../component/Common/StyledComponents.tsx";
import BranchForkLink from "../../component/Icons/BranchForkLink.tsx";
import GlobeFilled from "../../component/Icons/GlobeFilled.tsx";
import Pulse from "../../component/Icons/Pulse.tsx";
import ServerFilled from "../../component/Icons/ServerFilled.tsx";
import Shield from "../../component/Icons/Shield.tsx";
import { LiveConnection } from "../api/types.ts";
import { useDetailDrawer } from "./DetailDrawer.tsx";
import Flag from "./Flag.tsx";
import RelativeTimeBadge from "./RelativeTimeBadge.tsx";
import SortableTableCell, { SortState } from "./SortableTableCell.tsx";
import { EmptyState } from "./StateViews.tsx";
import { formatBytesPerSecond } from "../util/format.ts";

export type LiveSortKey = "speed" | "age";

export interface LiveConnectionsTableProps {
  connections: LiveConnection[];
  sort: SortState<LiveSortKey>;
  onSort: (key: LiveSortKey) => void;
  /** True before the first snapshot; renders skeleton rows. */
  loading?: boolean;
  /** Reference time (epoch ms) for computing absolute first-seen for ages. */
  now: number;
}

const speedOf = (c: LiveConnection): number => (c.down ?? 0) + (c.up ?? 0);

/** Per-column responsive visibility (header + body share these). 应用 + 目标 + 速率 always shown. */
const COL: Record<"chain" | "age", SxProps<Theme>> = {
  chain: { display: { xs: "none", sm: "table-cell" } },
  age: { display: { xs: "none", md: "table-cell" } },
};

const ChainChip = ({ chain }: { chain: LiveConnection["chain"] }) => {
  const theme = useTheme();
  const { t } = useTranslation("dashboard");
  const isProxy = chain === "proxy";
  const color = isProxy ? theme.palette.primary.main : theme.palette.text.secondary;
  return (
    <Chip
      size="small"
      variant="outlined"
      icon={
        isProxy ? (
          <Shield sx={{ fontSize: 14, color: `${color} !important` }} />
        ) : (
          <BranchForkLink sx={{ fontSize: 14, color: `${color} !important` }} />
        )
      }
      label={isProxy ? t("local.chain.proxy") : t("local.chain.direct")}
      sx={{
        height: 22,
        borderColor: isProxy ? `${color}66` : theme.palette.divider,
        color,
        "& .MuiChip-label": { px: 0.75, fontWeight: 500 },
      }}
    />
  );
};

const LiveConnectionsTable = ({ connections, sort, onSort, loading, now }: LiveConnectionsTableProps) => {
  const { t } = useTranslation("dashboard");
  const { openDest } = useDetailDrawer();

  const sortedRows = useMemo(() => {
    const rows = [...connections];
    rows.sort((a, b) => {
      let cmp: number;
      if (sort.key === "speed") {
        cmp = speedOf(a) - speedOf(b);
      } else {
        // Age: older connection (larger ageMs) ranks higher when descending.
        cmp = (a.ageMs ?? 0) - (b.ageMs ?? 0);
      }
      return sort.direction === "asc" ? cmp : -cmp;
    });
    return rows;
  }, [connections, sort]);

  if (!loading && connections.length === 0) {
    return (
      <EmptyState
        icon={<Pulse sx={{ fontSize: 48 }} />}
        title={t("local.live.emptyTitle")}
        description={t("local.live.emptyDes")}
      />
    );
  }

  return (
    <TableContainer component={StyledTableContainerPaper}>
      <Table size="small" sx={{ minWidth: { xs: 0, md: 720 } }}>
        <TableHead>
          <TableRow>
            <NoWrapTableCell>{t("local.live.colApp")}</NoWrapTableCell>
            <NoWrapTableCell>{t("local.live.colDest")}</NoWrapTableCell>
            <NoWrapTableCell sx={[{ width: 110 }, COL.chain]}>{t("local.live.colChain")}</NoWrapTableCell>
            <SortableTableCell columnKey="speed" sort={sort} onSort={onSort} align="right" width={150}>
              {t("local.live.colSpeed")}
            </SortableTableCell>
            <SortableTableCell columnKey="age" sort={sort} onSort={onSort} align="right" width={110} sx={COL.age}>
              {t("local.live.colAge")}
            </SortableTableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {loading && connections.length === 0
            ? Array.from({ length: 6 }).map((_, i) => (
                <TableRow key={i} sx={{ height: 49 }}>
                  {Array.from({ length: 5 }).map((__, j) => (
                    <TableCell key={j}>
                      <Skeleton variant="text" />
                    </TableCell>
                  ))}
                </TableRow>
              ))
            : sortedRows.map((c) => (
                <TableRow
                  key={c.id}
                  hover
                  onClick={() => openDest(c.dest)}
                  sx={{ cursor: "pointer", "&:last-child td": { border: 0 } }}
                >
                  {/* App */}
                  <NoWrapTableCell>
                    <Box sx={{ display: "flex", alignItems: "center", gap: 1, minWidth: 0 }}>
                      <Typography
                        variant="body2"
                        fontWeight={500}
                        noWrap
                        title={c.app}
                        sx={{ maxWidth: { xs: 110, sm: 200 } }}
                      >
                        {c.displayName || c.app || t("local.live.unknownApp")}
                      </Typography>
                    </Box>
                  </NoWrapTableCell>

                  {/* Destination */}
                  <NoWrapTableCell>
                    <Box sx={{ display: "flex", alignItems: "center", gap: 1, minWidth: 0 }}>
                      {c.isDomain ? (
                        <GlobeFilled sx={{ fontSize: 15, color: "text.secondary", flexShrink: 0 }} />
                      ) : (
                        <ServerFilled sx={{ fontSize: 15, color: "text.secondary", flexShrink: 0 }} />
                      )}
                      <Typography variant="body2" noWrap title={c.dest} sx={{ maxWidth: { xs: 120, sm: 260 } }}>
                        {c.dest}
                      </Typography>
                      {c.country && (
                        <Flag country={c.country} countryName={c.countryName} showName={false} size={15} />
                      )}
                    </Box>
                  </NoWrapTableCell>

                  {/* Chain */}
                  <NoWrapTableCell sx={[{ width: 110 }, COL.chain]}>
                    <ChainChip chain={c.chain} />
                  </NoWrapTableCell>

                  {/* Speed (down / up) */}
                  <NoWrapTableCell align="right" sx={{ width: 150 }}>
                    <Box sx={{ display: "flex", flexDirection: "column", alignItems: "flex-end", lineHeight: 1.3 }}>
                      <Typography
                        variant="caption"
                        fontWeight={600}
                        color="success.main"
                        sx={{ fontVariantNumeric: "tabular-nums" }}
                      >
                        {"↓ "}
                        {formatBytesPerSecond(c.down ?? 0)}
                      </Typography>
                      <Typography
                        variant="caption"
                        fontWeight={600}
                        color="warning.main"
                        sx={{ fontVariantNumeric: "tabular-nums" }}
                      >
                        {"↑ "}
                        {formatBytesPerSecond(c.up ?? 0)}
                      </Typography>
                    </Box>
                  </NoWrapTableCell>

                  {/* Age */}
                  <NoWrapTableCell align="right" sx={[{ width: 110 }, COL.age]}>
                    <RelativeTimeBadge
                      ts={now - (c.ageMs ?? 0)}
                      variant="caption"
                      color="text.secondary"
                      tickMs={1000}
                    />
                  </NoWrapTableCell>
                </TableRow>
              ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
};

export default LiveConnectionsTable;
