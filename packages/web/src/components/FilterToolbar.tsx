// Search input and filters (§8.4, §8.5). The state lives in location.hash.

import {
  Badge,
  Label,
  MenuToggle,
  SearchInput,
  Select,
  SelectList,
  SelectOption,
  Toolbar,
  ToolbarContent,
  ToolbarFilter,
  ToolbarGroup,
  ToolbarItem,
  ToolbarToggleGroup,
  type LabelProps,
} from "@patternfly/react-core";
import { FilterIcon } from "@patternfly/react-icons";
import { useMemo, useState } from "react";
import type { AgamaPattern } from "../api/agama.ts";
import { formatNumber, repoLabel } from "../format.ts";
import { _, format } from "../i18n.ts";
import { PACKAGE_KINDS, type PackageKind, type RowModel } from "../model/rows.ts";
import type { ViewState } from "../model/view-state.ts";
import type { StatusFilter } from "../search/engine.ts";
import { KIND_COLOR, kindLabel } from "./kind-label.ts";

interface Option<T extends string> {
  value: T;
  label: string;
  description?: string | undefined;
  /** Shown as a label of this color, like in the table. */
  color?: LabelProps["color"];
}

// Functions, not constants: the texts are translated when they are rendered (§12a).
const statusOptions = (): Option<StatusFilter>[] => [
  { value: "selected", label: _("Manually selected") },
  { value: "pending", label: _("Pending changes") },
  { value: "install", label: _("In the installation set") },
  { value: "product", label: _("Default packages") },
  { value: "pattern", label: _("In a selected pattern") },
  { value: "not-selected", label: _("Not manually selected") },
];

const labelOptions = (): Option<PackageKind>[] => {
  const descriptions: Record<PackageKind, string> = {
    product: _("Release packages of products"),
    pattern: _("Packages that define a pattern"),
    application: _("Desktop applications"),
    hardware: _("Drivers and firmware for certain hardware"),
    localization: _("Translations and language support"),
    development: "-devel",
    debug: "-debuginfo, -debugsource",
    documentation: "-doc, -docs, -doc-html, -doc-pdf",
    multilib: "-32bit, -64bit",
  };
  return PACKAGE_KINDS.map((kind) => ({
    value: kind,
    label: kindLabel(kind),
    description: descriptions[kind],
    color: KIND_COLOR[kind],
  }));
};

function MultiSelect<T extends string>({
  label,
  options,
  selected,
  onChange,
  scrollable,
}: {
  label: string;
  options: Option<T>[];
  selected: T[];
  onChange: (values: T[]) => void;
  scrollable?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Select
      role="menu"
      isOpen={open}
      selected={selected}
      onOpenChange={setOpen}
      isScrollable={scrollable}
      onSelect={(_e, value) => {
        const v = value as T;
        onChange(selected.includes(v) ? selected.filter((s) => s !== v) : [...selected, v]);
      }}
      toggle={(ref) => (
        <MenuToggle
          ref={ref}
          onClick={() => setOpen(!open)}
          isExpanded={open}
          badge={selected.length > 0 ? <Badge isRead>{selected.length}</Badge> : undefined}
        >
          {label}
        </MenuToggle>
      )}
    >
      <SelectList>
        {options.map((o) => (
          <SelectOption
            key={o.value}
            value={o.value}
            hasCheckbox
            isSelected={selected.includes(o.value)}
            description={o.description}
          >
            {o.color ? (
              <Label color={o.color} isCompact>
                {o.label}
              </Label>
            ) : (
              o.label
            )}
          </SelectOption>
        ))}
      </SelectList>
    </Select>
  );
}

function SingleSelect<T extends string>({
  label,
  options,
  value,
  onChange,
  scrollable,
  placeholder,
}: {
  label: string;
  options: Option<T>[];
  value: T | undefined;
  onChange: (value: T | undefined) => void;
  scrollable?: boolean;
  placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const current = options.find((o) => o.value === value);
  return (
    <Select
      isOpen={open}
      selected={value}
      onOpenChange={setOpen}
      isScrollable={scrollable}
      onSelect={(_e, v) => {
        onChange(v as T);
        setOpen(false);
      }}
      toggle={(ref) => (
        <MenuToggle ref={ref} onClick={() => setOpen(!open)} isExpanded={open} aria-label={label}>
          {current ? `${label}: ${current.label}` : (placeholder ?? label)}
        </MenuToggle>
      )}
    >
      <SelectList>
        {options.map((o) => (
          <SelectOption key={o.value} value={o.value} isSelected={o.value === value} description={o.description}>
            {o.label}
          </SelectOption>
        ))}
      </SelectList>
    </Select>
  );
}

interface Props {
  view: ViewState;
  update: (u: Partial<ViewState>) => void;
  model: RowModel;
  systemPatterns: Map<string, AgamaPattern>;
  /** Patterns of the installation set (§5.7), marked in the pattern filter. */
  installedPatterns: ReadonlySet<string>;
  shown: number;
  busy: boolean;
  /** Query text of the shown result (for tests: data-query). */
  resultText: string;
}

export function FilterToolbar({
  view,
  update,
  model,
  systemPatterns,
  installedPatterns,
  shown,
  busy,
  resultText,
}: Props) {
  const repoOptions = useMemo<Option<string>[]>(
    () =>
      model.repos
        .filter((r) => r.packageCount > 0)
        .map((r) => ({
          value: r.alias,
          label: repoLabel(r),
          description: format(_("%s · %s packages"), r.alias, formatNumber(r.packageCount)),
        })),
    [model.repos],
  );
  const patternOptions = useMemo<Option<string>[]>(() => {
    // Internal patterns are not offered, like in zypper and YaST.
    const names = [...model.patternRows.keys()].filter((p) => model.patterns[p]?.visible !== false);
    const order = (p: string) => Number(systemPatterns.get(p)?.order ?? 99999);
    return names
      .sort((a, b) => order(a) - order(b) || a.localeCompare(b))
      .map((p) => ({
        value: p,
        label: systemPatterns.get(p)?.summary ?? p,
        description: installedPatterns.has(p) ? format(_("%s · will be installed"), p) : p,
      }));
  }, [model.patternRows, model.patterns, systemPatterns, installedPatterns]);

  const labelOf = <T extends string>(options: Option<T>[], v: string) => options.find((o) => o.value === v)?.label ?? v;

  const clearAll = () => update({ status: [], repos: [], pattern: undefined, labels: [] });

  return (
    <Toolbar clearAllFilters={clearAll} collapseListedFiltersBreakpoint="xl" className="aps-toolbar">
      <ToolbarContent>
        <ToolbarItem className="aps-search">
          <SearchInput
            aria-label={_("Search packages")}
            placeholder={_("Search by name or summary")}
            value={view.text}
            onChange={(_e, text) => update({ text })}
            onClear={() => update({ text: "" })}
            autoFocus
          />
        </ToolbarItem>
        <ToolbarToggleGroup toggleIcon={<FilterIcon />} breakpoint="xl">
          <ToolbarGroup variant="filter-group">
            <ToolbarFilter
              categoryName={_("Status")}
              labels={view.status.map((s) => ({ key: s, node: labelOf(statusOptions(), s) }))}
              deleteLabel={(_c, l) =>
                update({ status: view.status.filter((s) => s !== (typeof l === "string" ? l : l.key)) })
              }
              deleteLabelGroup={() => update({ status: [] })}
            >
              <MultiSelect
                label={_("Status")}
                options={statusOptions()}
                selected={view.status}
                onChange={(status) => update({ status })}
              />
            </ToolbarFilter>
            <ToolbarFilter
              categoryName={_("Repository")}
              labels={view.repos.map((r) => ({ key: r, node: labelOf(repoOptions, r) }))}
              deleteLabel={(_c, l) =>
                update({ repos: view.repos.filter((r) => r !== (typeof l === "string" ? l : l.key)) })
              }
              deleteLabelGroup={() => update({ repos: [] })}
            >
              <MultiSelect
                label={_("Repository")}
                options={repoOptions}
                selected={view.repos}
                onChange={(repos) => update({ repos })}
              />
            </ToolbarFilter>
            <ToolbarFilter
              categoryName={_("Pattern")}
              labels={view.pattern ? [{ key: view.pattern, node: labelOf(patternOptions, view.pattern) }] : []}
              deleteLabel={() => update({ pattern: undefined })}
            >
              <SingleSelect
                label={_("Pattern")}
                options={patternOptions}
                value={view.pattern}
                onChange={(pattern) => update({ pattern })}
                scrollable
              />
            </ToolbarFilter>
            <ToolbarFilter
              categoryName={_("Label")}
              labels={view.labels.map((k) => ({ key: k, node: kindLabel(k) }))}
              deleteLabel={(_c, l) =>
                update({ labels: view.labels.filter((k) => k !== (typeof l === "string" ? l : l.key)) })
              }
              deleteLabelGroup={() => update({ labels: [] })}
            >
              <MultiSelect
                label={_("Label")}
                options={labelOptions()}
                selected={view.labels}
                onChange={(labels) => update({ labels })}
              />
            </ToolbarFilter>
          </ToolbarGroup>
        </ToolbarToggleGroup>
        <ToolbarItem
          align={{ default: "alignEnd" }}
          className="aps-count"
          aria-live="polite"
          data-query={resultText}
          data-busy={busy}
        >
          <span className={busy ? "aps-muted" : undefined}>
            {format(_("Showing %s of %s packages"), formatNumber(shown), formatNumber(model.rowCount))}
          </span>
        </ToolbarItem>
      </ToolbarContent>
    </Toolbar>
  );
}
