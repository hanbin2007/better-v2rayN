import { TableSortLabel } from "@mui/material";
import type { SxProps, Theme } from "@mui/material";
import { ReactNode } from "react";
import { NoWrapTableCell } from "../../component/Common/StyledComponents.tsx";

export type SortDirection = "asc" | "desc";

export interface SortState<K extends string> {
  key: K;
  direction: SortDirection;
}

export interface SortableTableCellProps<K extends string> {
  columnKey: K;
  sort: SortState<K>;
  onSort: (key: K) => void;
  align?: "left" | "right" | "center";
  children: ReactNode;
  /** Disable sorting for purely presentational columns. */
  sortable?: boolean;
  width?: number | string;
  /** Extra sx merged onto the header cell (e.g. responsive `display`). */
  sx?: SxProps<Theme>;
}

/**
 * A header cell that integrates MUI `TableSortLabel` with a controlled sort
 * state. Clicking toggles direction; clicking a different column switches the
 * active sort key (defaulting to descending for traffic columns).
 */
export function SortableTableCell<K extends string>({
  columnKey,
  sort,
  onSort,
  align = "left",
  children,
  sortable = true,
  width,
  sx,
}: SortableTableCellProps<K>) {
  const active = sort.key === columnKey;
  const extraSx = Array.isArray(sx) ? sx : sx ? [sx] : [];
  return (
    <NoWrapTableCell align={align} sortDirection={active ? sort.direction : false} sx={[{ width }, ...extraSx]}>
      {sortable ? (
        <TableSortLabel active={active} direction={active ? sort.direction : "desc"} onClick={() => onSort(columnKey)}>
          {children}
        </TableSortLabel>
      ) : (
        children
      )}
    </NoWrapTableCell>
  );
}

export default SortableTableCell;
