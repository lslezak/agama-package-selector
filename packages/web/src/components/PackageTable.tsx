// Virtualized package table (SPECIFICATION.md §8.5): fixed 36 px rows, overscan 10, about 40 DOM
// rows for 53k packages, aria-rowcount/aria-rowindex. Keyboard: arrows move, Space toggles the
// selection, Enter opens the details. The rows are not tab stops; the list itself is.

import { Label, LabelGroup } from "@patternfly/react-core";
import { Table, Tbody, Td, Th, Thead, Tr } from "@patternfly/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import { memo, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { formatSize } from "../format.ts";
import { _, format } from "../i18n.ts";
import type { EstimateSource } from "@aps/shared";
import { isEffectivelySelected, RowState, type RowModel } from "../model/rows.ts";
import { useDarkTheme } from "../theme.ts";
import { SelectionCheckbox } from "./SelectionCheckbox.tsx";
import { nextSort, shownSort } from "../model/view-state.ts";
import { SORT_COLUMNS, type SortColumn, type SortOrder } from "../search/engine.ts";

export const ROW_HEIGHT = 36;
export const OVERSCAN = 10;

export interface PackageTableProps {
  model: RowModel;
  /** Rows to show, in order (from the search worker). */
  rows: Uint32Array;
  state: Uint8Array;
  /** Selected patterns (proposal state "user"/"auto"), for the "Pattern: x" label. */
  selectedPatterns: ReadonlySet<string>;
  /** Source of the installation set; it decides the install label (§8.5). */
  installSource?: EstimateSource | undefined;
  /** Package shown in the details panel. */
  openName?: string | undefined;
  onOpen: (name: string) => void;
  /** Flips the selection of a package in the draft. */
  onToggle: (name: string) => void;
  sort: SortOrder;
  /** Query text: it decides what the default order is. */
  text: string;
  onSort: (sort: SortOrder) => void;
  /** Changes when the query or filters change: scroll back to the top. */
  resetKey: string;
}

/** Keep labelRank() in model/rows.ts, the order of this column, in step with it. */
export function rowLabels(
  model: RowModel,
  row: number,
  state: number,
  selectedPatterns: ReadonlySet<string>,
  installSource?: EstimateSource,
) {
  const labels: { text: string; color: "blue" | "grey" | "orange" | "green" | "red"; variant?: "outline" }[] = [];
  if (state & RowState.PendingAdd) labels.push({ text: _("Pending add"), color: "orange", variant: "outline" });
  else if (state & RowState.PendingRemove)
    labels.push({ text: _("Pending remove"), color: "orange", variant: "outline" });
  else if (state & RowState.SelectedByUser) labels.push({ text: _("Selected"), color: "blue" });
  if (state & (RowState.ProductMandatory | RowState.ProductOptional))
    labels.push({ text: _("Product"), color: "grey" });
  if (state & RowState.InSelectedPattern) {
    const pattern = model.patternsOfRow.get(row)?.find((p) => selectedPatterns.has(p));
    if (pattern) labels.push({ text: format(_("Pattern: %s"), pattern), color: "grey" });
  }
  // Packages the user selected already say so; the install label marks the others (§8.5).
  if (state & RowState.WillInstall && !(state & (RowState.SelectedByUser | RowState.PendingAdd))) {
    labels.push(
      installSource === "agama-testcase"
        ? { text: _("Will be installed"), color: "green" }
        : { text: _("Estimated install"), color: "green", variant: "outline" },
    );
  }
  return labels;
}

interface RowProps {
  model: RowModel;
  row: number;
  pos: number;
  state: number;
  selectedPatterns: ReadonlySet<string>;
  installSource: EstimateSource | undefined;
  isOpen: boolean;
  isFocused: boolean;
  dark: boolean;
  onOpen: (name: string) => void;
  onToggle: (name: string) => void;
  onFocusPos: (pos: number) => void;
}

const PackageRow = memo(function PackageRow({
  model,
  row,
  pos,
  state,
  selectedPatterns,
  installSource,
  isOpen,
  isFocused,
  dark,
  onOpen,
  onToggle,
  onFocusPos,
}: RowProps) {
  const { index } = model;
  const v = model.rowBest[row]!;
  const name = index.name[v]!;
  const variants = model.rowVariantCount[row]!;
  const labels = rowLabels(model, row, state, selectedPatterns, installSource);
  return (
    <Tr
      isRowSelected={isOpen}
      className={isFocused ? "aps-row aps-row--focused" : "aps-row"}
      aria-rowindex={pos + 2}
      aria-selected={isEffectivelySelected(state)}
      data-name={name}
      onClick={() => {
        onFocusPos(pos);
        onOpen(name);
      }}
    >
      <Td className="aps-col-check" onClick={(e) => e.stopPropagation()}>
        <SelectionCheckbox
          name={name}
          state={state}
          dark={dark}
          onToggle={() => {
            onFocusPos(pos);
            onToggle(name);
          }}
        />
      </Td>
      <Td dataLabel={_("Name")} className="aps-col-name" modifier="truncate">
        {name}
      </Td>
      <Td dataLabel={_("Summary")} className="aps-col-summary" modifier="truncate">
        {index.summary[v]}
      </Td>
      <Td dataLabel={_("Version")} className="aps-col-version" modifier="truncate">
        {index.edition[v]}
        {variants > 1 && <span className="aps-muted"> {format(_("+%d"), variants - 1)}</span>}
      </Td>
      <Td dataLabel={_("Size")} className="aps-col-size" modifier="nowrap">
        {formatSize(index.installSize[v]!)}
      </Td>
      <Td dataLabel={_("Labels")} className="aps-col-labels" modifier="truncate">
        {labels.length > 0 && (
          <LabelGroup numLabels={2} isCompact>
            {labels.map((l) => (
              <Label key={l.text} color={l.color} variant={l.variant} isCompact>
                {l.text}
              </Label>
            ))}
          </LabelGroup>
        )}
      </Td>
    </Tr>
  );
});

export function PackageTable({
  model,
  rows,
  state,
  selectedPatterns,
  installSource,
  openName,
  onOpen,
  onToggle,
  sort,
  text,
  onSort,
  resetKey,
}: PackageTableProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [focusPos, setFocusPos] = useState(0);
  const dark = useDarkTheme();
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: OVERSCAN,
  });

  // New query or filters: back to the top.
  useEffect(() => {
    setFocusPos(0);
    virtualizer.scrollToOffset(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetKey]);

  // New generation with the same query: keep the scroll anchor by package name (§8.7).
  const anchor = useRef<{ generation: string; name?: string | undefined }>({ generation: model.generation });
  useLayoutEffect(() => {
    if (anchor.current.generation !== model.generation) {
      const name = anchor.current.name;
      const row = name !== undefined ? model.rowOfName.get(name) : undefined;
      const pos = row !== undefined ? rows.indexOf(row) : -1;
      if (pos >= 0) virtualizer.scrollToIndex(pos, { align: "start" });
      anchor.current = { generation: model.generation };
    }
  }, [model, rows, virtualizer]);

  const items = virtualizer.getVirtualItems();
  const first = items[0];
  if (first && rows.length) {
    anchor.current.name = model.index.name[model.rowBest[rows[Math.min(first.index + OVERSCAN, rows.length - 1)]!]!];
  }
  const paddingTop = first?.start ?? 0;
  const paddingBottom = virtualizer.getTotalSize() - (items.at(-1)?.end ?? 0);

  const moveFocus = (pos: number) => {
    const p = Math.max(0, Math.min(rows.length - 1, pos));
    setFocusPos(p);
    virtualizer.scrollToIndex(p, { align: "auto" });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const page = Math.max(1, Math.floor((scrollRef.current?.clientHeight ?? 400) / ROW_HEIGHT) - 1);
    const keys: Record<string, () => void> = {
      ArrowDown: () => moveFocus(focusPos + 1),
      ArrowUp: () => moveFocus(focusPos - 1),
      PageDown: () => moveFocus(focusPos + page),
      PageUp: () => moveFocus(focusPos - page),
      Home: () => moveFocus(0),
      End: () => moveFocus(rows.length - 1),
      Enter: () => {
        const row = rows[focusPos];
        if (row !== undefined) onOpen(model.index.name[model.rowFirst[row]!]!);
      },
      " ": () => {
        const row = rows[focusPos];
        if (row !== undefined) onToggle(model.index.name[model.rowFirst[row]!]!);
      },
    };
    // Enter and Space press the sort buttons in the header.
    if ((e.key === "Enter" || e.key === " ") && (e.target as Element).closest("thead")) return;
    const action = keys[e.key];
    if (action && rows.length) {
      e.preventDefault();
      action();
    }
  };

  const sorted = shownSort(sort, text);
  const sortProps = (column: SortColumn) => ({
    sort: {
      columnIndex: SORT_COLUMNS.indexOf(column),
      sortBy: sorted ? { index: SORT_COLUMNS.indexOf(sorted.column), direction: sorted.direction } : {},
      onSort: () => onSort(nextSort(sort, text, column)),
    },
  });

  return (
    <div
      ref={scrollRef}
      className="aps-table-scroll"
      tabIndex={0}
      onKeyDown={onKeyDown}
      aria-label={_("Package list; use the arrow keys to move, Space to select and Enter to show details")}
    >
      <Table
        aria-label={_("Packages")}
        variant="compact"
        // No stacked layout in narrow windows: the rows have a fixed height, and it hides the headers.
        gridBreakPoint=""
        isStickyHeader
        aria-rowcount={rows.length + 1}
        className="aps-table"
      >
        <Thead>
          <Tr aria-rowindex={1}>
            <Th className="aps-col-check" {...sortProps("selected")}>
              <span className="pf-v6-u-screen-reader">{_("Selected")}</span>
            </Th>
            <Th className="aps-col-name" {...sortProps("name")}>
              {_("Name")}
            </Th>
            <Th className="aps-col-summary">{_("Summary")}</Th>
            <Th className="aps-col-version">{_("Version")}</Th>
            <Th className="aps-col-size" {...sortProps("size")}>
              {_("Size")}
            </Th>
            <Th className="aps-col-labels" {...sortProps("labels")}>
              {_("Labels")}
            </Th>
          </Tr>
        </Thead>
        <Tbody>
          {paddingTop > 0 && <tr aria-hidden="true" style={{ height: paddingTop }} />}
          {items.map((item) => {
            const row = rows[item.index]!;
            const name = model.index.name[model.rowFirst[row]!]!;
            return (
              <PackageRow
                key={row}
                model={model}
                row={row}
                pos={item.index}
                state={state[row] ?? 0}
                selectedPatterns={selectedPatterns}
                installSource={installSource}
                isOpen={name === openName}
                isFocused={item.index === focusPos}
                dark={dark}
                onOpen={onOpen}
                onToggle={onToggle}
                onFocusPos={setFocusPos}
              />
            );
          })}
          {paddingBottom > 0 && <tr aria-hidden="true" style={{ height: paddingBottom }} />}
        </Tbody>
      </Table>
    </div>
  );
}
