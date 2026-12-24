// Virtualized package table (SPECIFICATION.md §8.5): fixed 36 px rows, overscan 10, about 40 DOM
// rows for 53k packages, aria-rowcount/aria-rowindex. Keyboard: arrows move, Space toggles the
// selection, Enter shows or hides the details. The rows are not tab stops; the list itself is.

import { Label, LabelGroup, Tooltip, type LabelProps } from "@patternfly/react-core";
import { Table, Tbody, Td, Th, Thead, Tr } from "@patternfly/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type SyntheticEvent,
} from "react";
import { formatSize } from "../format.ts";
import { _, format } from "../i18n.ts";
import {
  isEffectivelySelected,
  KIND_FLAG,
  PACKAGE_KINDS,
  RowState,
  type PackageKind,
  type RowModel,
} from "../model/rows.ts";
import { useDarkTheme } from "../theme.ts";
import { KIND_COLOR, kindLabel } from "./kind-label.ts";
import { SelectionCheckbox } from "./SelectionCheckbox.tsx";
import { nextSort, shownSort } from "../model/view-state.ts";
import { SORT_COLUMNS, type SortColumn, type SortOrder } from "../search/engine.ts";

export const ROW_HEIGHT = 36;
export const OVERSCAN = 10;
/** A scroll this soon (ms) after the focus came to a cell is the browser bringing it into view. */
const FOCUS_SCROLL = 100;

export interface PackageTableProps {
  model: RowModel;
  /** Rows to show, in order (from the search worker). */
  rows: Uint32Array;
  state: Uint8Array;
  /** Selected patterns (proposal state "user"/"auto"), for the "In pattern: x" label. */
  selectedPatterns: ReadonlySet<string>;
  /** Package shown in the details panel. */
  openName?: string | undefined;
  /** Shows the details of a package, or hides them when they are shown already. */
  onToggleDetails: (name: string) => void;
  /** Flips the selection of a package in the draft. */
  onToggle: (name: string) => void;
  /** Filters by a pattern, after a click on its label. */
  onPattern: (pattern: string) => void;
  sort: SortOrder;
  /** Query text: it decides what the default order is. */
  text: string;
  onSort: (sort: SortOrder) => void;
  /** Changes when the query or filters change: scroll back to the top. */
  resetKey: string;
}

/**
 * The labels of a package. Whether it is selected or installed automatically is shown by the icon.
 * Keep labelRank() in model/rows.ts, the order of this column, in step with it.
 */
export function rowLabels(model: RowModel, row: number, state: number, selectedPatterns: ReadonlySet<string>) {
  const labels: {
    text: string;
    color: NonNullable<LabelProps["color"]>;
    variant?: "outline";
    /** The pattern the label names: a click filters by it. */
    pattern?: string;
  }[] = [];
  if (state & RowState.PendingAdd) labels.push({ text: _("Pending add"), color: "orange", variant: "outline" });
  else if (state & RowState.PendingRemove)
    labels.push({ text: _("Pending remove"), color: "orange", variant: "outline" });
  if (state & (RowState.ProductMandatory | RowState.ProductOptional))
    labels.push({ text: _("Default"), color: "grey", variant: "outline" });
  if (state & RowState.InSelectedPattern) {
    const pattern = model.patternsOfRow.get(row)?.find((p) => selectedPatterns.has(p));
    if (pattern)
      labels.push({ text: format(_("In pattern: %s"), pattern), color: "grey", variant: "outline", pattern });
  }
  // What kind of package it is, whatever is selected.
  const { index } = model;
  const best = model.rowBest[row]!;
  const flags = index.flags[best]!;
  const name = index.name[best]!;
  const names: Partial<Record<PackageKind, string | undefined>> = {
    product: index.productNames?.[name],
    pattern: index.patternNames?.[name],
  };
  for (const kind of PACKAGE_KINDS) {
    if (!(flags & KIND_FLAG[kind])) continue;
    const label = { text: kindLabel(kind, names[kind]), color: KIND_COLOR[kind] };
    labels.push(kind === "pattern" && names.pattern !== undefined ? { ...label, pattern: names.pattern } : label);
  }
  return labels;
}

/** Makes the label of a pattern clickable. */
export const patternClick = (pattern: string | undefined, onPattern: (pattern: string) => void) =>
  pattern === undefined ? {} : { onClick: () => onPattern(pattern) };

interface RowProps {
  model: RowModel;
  row: number;
  pos: number;
  state: number;
  selectedPatterns: ReadonlySet<string>;
  isOpen: boolean;
  isFocused: boolean;
  dark: boolean;
  onToggleDetails: (name: string) => void;
  onToggle: (name: string) => void;
  onPattern: (pattern: string) => void;
  onFocusPos: (pos: number) => void;
  /** The pointer or the focus came to a cell with a text that may be cut off. */
  onCellEnter: (e: SyntheticEvent<HTMLElement>) => void;
}

const PackageRow = memo(function PackageRow({
  model,
  row,
  pos,
  state,
  selectedPatterns,
  isOpen,
  isFocused,
  dark,
  onToggleDetails,
  onToggle,
  onPattern,
  onFocusPos,
  onCellEnter,
}: RowProps) {
  const { index } = model;
  const v = model.rowBest[row]!;
  const name = index.name[v]!;
  const variants = model.rowVariantCount[row]!;
  const labels = rowLabels(model, row, state, selectedPatterns);
  return (
    <Tr
      isRowSelected={isOpen}
      className={isFocused ? "aps-row aps-row--focused" : "aps-row"}
      aria-rowindex={pos + 2}
      aria-selected={isEffectivelySelected(state)}
      data-name={name}
      onClick={() => {
        onFocusPos(pos);
        onToggleDetails(name);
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
      <Td dataLabel={_("Name")} className="aps-col-name" modifier="truncate" tooltip={null} onMouseEnter={onCellEnter}>
        {name}
      </Td>
      <Td
        dataLabel={_("Summary")}
        className="aps-col-summary"
        modifier="truncate"
        tooltip={null}
        onMouseEnter={onCellEnter}
      >
        {index.summary[v]}
      </Td>
      <Td dataLabel={_("Version")} className="aps-col-version" modifier="truncate">
        {index.edition[v]}
        {variants > 1 && <span className="aps-muted"> {format(_("+%d"), variants - 1)}</span>}
      </Td>
      <Td dataLabel={_("Size")} className="aps-col-size" modifier="nowrap">
        {formatSize(index.installSize[v]!)}
      </Td>
      <Td
        dataLabel={_("Labels")}
        className="aps-col-labels"
        modifier="truncate"
        // The buttons (pattern labels, "1 more") do not show or hide the details.
        onClick={(e) => {
          if ((e.target as Element).closest("button")) e.stopPropagation();
        }}
      >
        {labels.length > 0 && (
          <LabelGroup numLabels={2} isCompact>
            {labels.map((l) => (
              <Label key={l.text} color={l.color} variant={l.variant} isCompact {...patternClick(l.pattern, onPattern)}>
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
  openName,
  onToggleDetails,
  onToggle,
  onPattern,
  sort,
  text,
  onSort,
  resetKey,
}: PackageTableProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [focusPos, setFocusPos] = useState(0);
  const dark = useDarkTheme();
  // The full text of a cut-off cell. The tooltip of Td cannot be closed from here: it followed its
  // cell over the sticky header when the list was scrolled.
  const [tip, setTip] = useState<{ current: HTMLElement; text: string; time: number }>();
  const onCellEnter = useCallback((e: SyntheticEvent<HTMLElement>) => {
    const cell = e.currentTarget;
    if (cell.offsetWidth >= cell.scrollWidth) setTip(undefined);
    else {
      const time = performance.now();
      setTip((old) => (old?.current === cell ? old : { current: cell, text: cell.textContent ?? "", time }));
    }
  }, []);
  // Other rows: the cell may be gone or have another text.
  useEffect(() => setTip(undefined), [model, rows]);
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
        if (row !== undefined) onToggleDetails(model.index.name[model.rowFirst[row]!]!);
      },
      " ": () => {
        const row = rows[focusPos];
        if (row !== undefined) onToggle(model.index.name[model.rowFirst[row]!]!);
      },
    };
    // Enter and Space press the buttons: the sort buttons in the header and the pattern labels.
    if ((e.key === "Enter" || e.key === " ") && (e.target as Element).closest("thead, button")) return;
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
      onScroll={() => {
        const now = performance.now();
        setTip((old) => (old && now - old.time < FOCUS_SCROLL ? old : undefined));
      }}
      aria-label={_("Package list; use the arrow keys to move, Space to select and Enter to show or hide the details")}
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
                isOpen={name === openName}
                isFocused={item.index === focusPos}
                dark={dark}
                onToggleDetails={onToggleDetails}
                onToggle={onToggle}
                onPattern={onPattern}
                onFocusPos={setFocusPos}
                onCellEnter={onCellEnter}
              />
            );
          })}
          {paddingBottom > 0 && <tr aria-hidden="true" style={{ height: paddingBottom }} />}
        </Tbody>
      </Table>
      {tip && <Tooltip key={tip.time} triggerRef={tip} content={tip.text} isVisible />}
    </div>
  );
}
