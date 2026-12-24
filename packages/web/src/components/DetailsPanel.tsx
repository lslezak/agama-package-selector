// Details of one package in the drawer panel (§8.5); the detail shard is loaded on demand (§5.4).

import {
  Alert,
  DescriptionList,
  DescriptionListDescription,
  DescriptionListGroup,
  DescriptionListTerm,
  DrawerActions,
  DrawerCloseButton,
  DrawerHead,
  DrawerPanelBody,
  ExpandableSection,
  Label,
  LabelGroup,
  Spinner,
  Title,
} from "@patternfly/react-core";
import { Table, Tbody, Td, Th, Thead, Tr } from "@patternfly/react-table";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { EstimateSource, PackageDetail } from "@aps/shared";
import type { AgamaPattern } from "../api/agama.ts";
import type { DetailCache } from "../data/loader.ts";
import { formatDate, formatSize, paragraphs, repoLabel, safeHttpUrl } from "../format.ts";
import { _, format } from "../i18n.ts";
import type { RowModel } from "../model/rows.ts";
import { patternClick, rowLabels } from "./PackageTable.tsx";
import { SelectionAction } from "./SelectionAction.tsx";

interface Props {
  model: RowModel;
  name: string;
  details: DetailCache | undefined;
  state: Uint8Array;
  selectedPatterns: ReadonlySet<string>;
  /** Pattern metadata from GET /api/system, for summaries. */
  systemPatterns: Map<string, AgamaPattern>;
  onClose: () => void;
  onToggle: (name: string) => void;
  /** Filters by a pattern, after a click on its label. */
  onPattern: (pattern: string) => void;
  /** Selection state of a name that is not in the index (selected or pending, §8.5). */
  unavailableState?: number | undefined;
  /** No selection changes while an apply runs. */
  selectionDisabled?: boolean | undefined;
  installSource?: EstimateSource | undefined;
}

function DependencyList({ title, items }: { title: string; items: string[] | undefined }) {
  const [open, setOpen] = useState(false);
  if (!items?.length) return null;
  return (
    <ExpandableSection
      toggleText={format(_("%s (%d)"), title, items.length)}
      isExpanded={open}
      onToggle={(_e, v) => setOpen(v)}
    >
      <ul className="aps-dep-list">
        {items.map((d) => (
          <li key={d}>{d}</li>
        ))}
      </ul>
    </ExpandableSection>
  );
}

export function DetailsPanel({
  model,
  name,
  details,
  state,
  selectedPatterns,
  systemPatterns,
  onClose,
  onToggle,
  onPattern,
  unavailableState,
  selectionDisabled,
  installSource,
}: Props) {
  const row = model.rowOfName.get(name);
  const detailQuery = useQuery({
    queryKey: ["data", "details", details?.generation, name],
    queryFn: () => details!.details(name),
    enabled: !!details && row !== undefined,
    staleTime: Infinity,
  });

  const head = (
    <DrawerHead>
      <Title headingLevel="h2" size="xl" className="aps-break">
        {name}
      </Title>
      <DrawerActions>
        <DrawerCloseButton onClick={onClose} aria-label={_("Close details")} />
      </DrawerActions>
    </DrawerHead>
  );

  if (row === undefined) {
    return (
      <>
        {head}
        <DrawerPanelBody>
          <Alert
            variant="warning"
            isInline
            isPlain
            title={_("This package is not available in the configured repositories.")}
          />
          {unavailableState !== undefined && (
            <div className="pf-v6-u-mt-md">
              <SelectionAction
                name={name}
                state={unavailableState}
                patterns={[]}
                onToggle={onToggle}
                disabled={selectionDisabled}
              />
            </div>
          )}
        </DrawerPanelBody>
      </>
    );
  }

  const { index, repoById } = model;
  const best = model.rowBest[row]!;
  const first = model.rowFirst[row]!;
  const count = model.rowVariantCount[row]!;
  const variants = Array.from({ length: count }, (_v, i) => first + i);
  const labels = rowLabels(model, row, state[row] ?? 0, selectedPatterns);
  const detailList: PackageDetail[] = detailQuery.data ?? [];
  const bestDetail = detailList[best - first];
  const url = safeHttpUrl(bestDetail?.url);
  const patterns = model.patternsOfRow.get(row) ?? [];

  return (
    <>
      {head}
      <DrawerPanelBody className="aps-details">
        <p className="pf-v6-u-mb-md">{index.summary[best]}</p>
        {labels.length > 0 && (
          <LabelGroup className="pf-v6-u-mb-md">
            {labels.map((l) => (
              <Label key={l.text} color={l.color} variant={l.variant} {...patternClick(l.pattern, onPattern)}>
                {l.text}
              </Label>
            ))}
          </LabelGroup>
        )}

        <SelectionAction
          name={name}
          state={state[row] ?? 0}
          patterns={patterns.filter((p) => selectedPatterns.has(p))}
          onToggle={onToggle}
          disabled={selectionDisabled}
          installSource={installSource}
        />

        <Title headingLevel="h3" size="md">
          {count > 1 ? format(_("%d versions"), count) : _("Version")}
        </Title>
        <Table variant="compact" aria-label={_("Versions")} className="pf-v6-u-mb-md aps-versions">
          <Thead>
            <Tr>
              <Th modifier="nowrap">{_("Version")}</Th>
              <Th modifier="nowrap">{_("Arch")}</Th>
              <Th modifier="nowrap">{_("Repository")}</Th>
              <Th modifier="nowrap">{_("Size")}</Th>
            </Tr>
          </Thead>
          <Tbody>
            {variants.map((v) => (
              <Tr key={v} isRowSelected={v === best}>
                <Td dataLabel={_("Version")}>{index.edition[v]}</Td>
                <Td dataLabel={_("Arch")} modifier="nowrap">
                  {index.archs[index.arch[v]!]}
                </Td>
                <Td dataLabel={_("Repository")} className="aps-break">
                  {(() => {
                    const r = repoById.get(index.repo[v]!);
                    return r ? repoLabel(r) : index.repo[v];
                  })()}
                </Td>
                <Td dataLabel={_("Size")} modifier="nowrap">
                  {formatSize(index.installSize[v]!)}
                </Td>
              </Tr>
            ))}
          </Tbody>
        </Table>

        {detailQuery.isPending && details && <Spinner size="md" aria-label={_("Loading details")} />}
        {detailQuery.isError && (
          <Alert variant="warning" isInline isPlain title={_("The details could not be loaded.")} />
        )}
        {bestDetail?.description && (
          <div className="aps-description pf-v6-u-mb-md">
            {paragraphs(bestDetail.description).map((p, i) => (
              <p key={i}>{p}</p>
            ))}
          </div>
        )}

        <DescriptionList isCompact isHorizontal className="pf-v6-u-mb-md">
          {url && (
            <DescriptionListGroup>
              <DescriptionListTerm>{_("Homepage")}</DescriptionListTerm>
              <DescriptionListDescription>
                <a href={url} target="_blank" rel="noopener noreferrer" className="aps-break">
                  {url}
                </a>
              </DescriptionListDescription>
            </DescriptionListGroup>
          )}
          <DescriptionListGroup>
            <DescriptionListTerm>{_("License")}</DescriptionListTerm>
            <DescriptionListDescription>{index.licenses[index.license[best]!] || "–"}</DescriptionListDescription>
          </DescriptionListGroup>
          <DescriptionListGroup>
            <DescriptionListTerm>{_("Download size")}</DescriptionListTerm>
            <DescriptionListDescription>{formatSize(index.downloadSize[best]!)}</DescriptionListDescription>
          </DescriptionListGroup>
          {bestDetail?.sourceRpm && (
            <DescriptionListGroup>
              <DescriptionListTerm>{_("Source package")}</DescriptionListTerm>
              <DescriptionListDescription className="aps-break">{bestDetail.sourceRpm}</DescriptionListDescription>
            </DescriptionListGroup>
          )}
          {bestDetail?.buildTime !== undefined && (
            <DescriptionListGroup>
              <DescriptionListTerm>{_("Built")}</DescriptionListTerm>
              <DescriptionListDescription>{formatDate(bestDetail.buildTime)}</DescriptionListDescription>
            </DescriptionListGroup>
          )}
        </DescriptionList>

        {patterns.length > 0 && (
          <>
            <Title headingLevel="h3" size="md">
              {_("Patterns that include it")}
            </Title>
            <ul className="aps-dep-list pf-v6-u-mb-md">
              {patterns.map((p) => (
                <li key={p}>
                  {systemPatterns.get(p)?.summary ?? p}
                  {selectedPatterns.has(p) && <span className="aps-muted"> {_("(selected)")}</span>}
                </li>
              ))}
            </ul>
          </>
        )}

        <DependencyList title={_("Requires")} items={bestDetail?.requires} />
        <DependencyList title={_("Recommends")} items={bestDetail?.recommends} />
        <DependencyList title={_("Supplements")} items={bestDetail?.supplements} />
        <DependencyList title={_("Provides")} items={bestDetail?.provides} />
        {count > 1 && (
          <p className="aps-muted pf-v6-u-mt-md">
            {format(_("Details are shown for version %s."), index.edition[best]!)}
          </p>
        )}
      </DrawerPanelBody>
    </>
  );
}
