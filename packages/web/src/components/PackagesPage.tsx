// The package list (§8.2–§8.5, §8.7): data loading, search, table and details.

import {
  Alert,
  AlertActionCloseButton,
  AlertGroup,
  Drawer,
  DrawerContent,
  DrawerContentBody,
  DrawerPanelContent,
} from "@patternfly/react-core";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { selectedPatterns as patternsOf, type AgamaPattern } from "../api/agama.ts";
import { DataNotFoundError, FormatVersionError } from "../data/loader.ts";
import { formatNumber, formatSize } from "../format.ts";
import type { AgamaState } from "../hooks/useAgama.ts";
import { usePackageData } from "../hooks/usePackageData.ts";
import { useSearch } from "../hooks/useSearch.ts";
import { useViewState } from "../hooks/useViewState.ts";
import { _, format, n_ } from "../i18n.ts";
import { buildRowState, type RowModel } from "../model/rows.ts";
import { serializeViewState } from "../model/view-state.ts";
import { DetailsPanel } from "./DetailsPanel.tsx";
import { FilterToolbar } from "./FilterToolbar.tsx";
import { PackageTable } from "./PackageTable.tsx";
import { DataStatusBanner, ErrorView, Loading, NoDaemon, NoRepositories, ReloadBanner } from "./StateViews.tsx";

const NO_NAMES: string[] = [];
const EMPTY_ROWS = new Uint32Array(0);

export function PackagesPage({ agama }: { agama: AgamaState }) {
  const data = usePackageData();
  const [view, update] = useViewState();
  const latest = data.model.data;
  const selected = agama.config.data?.software?.packages ?? NO_NAMES;
  const product = data.product.data;
  const proposal = agama.proposal.data;

  const selectedPatterns = useMemo(() => patternsOf(proposal), [proposal]);
  const selectedPatternSet = useMemo(() => new Set(selectedPatterns), [selectedPatterns]);
  const systemPatterns = useMemo(
    () => new Map<string, AgamaPattern>((agama.system.data?.software?.patterns ?? []).map((p) => [p.name, p])),
    [agama.system.data],
  );
  const stateInputs = useMemo(() => ({ selected, product, selectedPatterns }), [selected, product, selectedPatterns]);
  // State for the newest model: the worker searches with it.
  const rowState = useMemo(() => (latest ? buildRowState(latest, stateInputs) : undefined), [latest, stateInputs]);
  const search = useSearch(latest, rowState?.state, view);

  // The model on screen follows the search results: after a generation change the previous model
  // and rows stay until the worker has answered for the new one, so the table never flashes empty
  // and keeps its scroll anchor (§8.7). Row state and rows always belong to the shown model.
  const [shown, setShown] = useState<{ model: RowModel; rows: Uint32Array; total: number; text: string }>();
  // A layout effect: the new snapshot replaces the old one before the browser paints.
  useLayoutEffect(() => {
    if (latest && search.generation === latest.generation) {
      setShown({ model: latest, rows: search.rows, total: search.total, text: search.text });
    }
  }, [latest, search.generation, search.rows, search.total, search.text]);
  const model = shown?.model;
  const rows = shown?.rows ?? EMPTY_ROWS;
  const shownState = useMemo(
    () => (model === latest ? rowState : model ? buildRowState(model, stateInputs) : undefined),
    [model, latest, rowState, stateInputs],
  );
  // Details of the shown generation only (variant indexes differ between generations).
  const details = data.details?.generation === model?.generation ? data.details : undefined;

  // "Package list updated" when the generation changes under an open page (§8.7).
  const [toasts, setToasts] = useState<{ key: number; title: string }[]>([]);
  const shownGeneration = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!model) return;
    if (shownGeneration.current && shownGeneration.current !== model.generation) {
      setToasts((t) => [...t, { key: Date.now(), title: _("Package list updated") }]);
    }
    shownGeneration.current = model.generation;
  }, [model]);

  const { pkg, ...queryView } = view;
  const resetKey = serializeViewState({ ...queryView, pkg: undefined });

  const status = data.status.data;
  const statusError = data.status.error;
  if (statusError instanceof DataNotFoundError) return <NoDaemon />;
  if (
    statusError instanceof FormatVersionError ||
    data.manifest.error instanceof FormatVersionError ||
    data.model.error instanceof FormatVersionError
  ) {
    const e = (statusError ?? data.manifest.error ?? data.model.error) as FormatVersionError;
    return <ReloadBanner text={e.message} />;
  }
  if (!model) {
    if (status?.state === "waiting-for-repos") return <NoRepositories status={status} />;
    if (data.model.error && !(data.model.error instanceof DataNotFoundError)) {
      return <ErrorView error={data.model.error} onRetry={() => void data.model.refetch()} />;
    }
    if (statusError) return <ErrorView error={statusError} onRetry={() => void data.status.refetch()} />;
    return (
      <>
        {status && <DataStatusBanner status={status} hasData={false} />}
        <Loading text={_("Loading the package list…")} />
      </>
    );
  }

  const usedSpace = proposal?.software?.usedSpace;
  const daemonVersion = status?.daemonVersion;

  return (
    <>
      <div className="aps-top">
        {daemonVersion && daemonVersion !== __APP_VERSION__ && (
          <ReloadBanner
            text={format(_("The package data service was updated (%s). Reload to update this page."), daemonVersion)}
          />
        )}
        {status && <DataStatusBanner status={status} hasData />}
        {shownState && shownState.unavailable.length > 0 && (
          <Alert
            variant="warning"
            isInline
            isPlain
            title={format(
              n_(
                "%d selected package is not available: %s",
                "%d selected packages are not available: %s",
                shownState.unavailable.length,
              ),
              shownState.unavailable.length,
              shownState.unavailable.join(", "),
            )}
          />
        )}
        <div className="aps-summary" aria-label={_("Summary")}>
          <span>
            {format(
              n_("%s package selected by you", "%s packages selected by you", selected.length),
              formatNumber(selected.length),
            )}
          </span>
          {usedSpace !== undefined && <span>{format(_("Agama used space %s"), formatSize(usedSpace * 1024))}</span>}
        </div>
        <FilterToolbar
          view={view}
          update={update}
          model={model}
          systemPatterns={systemPatterns}
          shown={shown?.total ?? 0}
          busy={search.busy || shown?.rows !== search.rows}
          resultText={shown?.text ?? ""}
        />
      </div>
      <div className="aps-main">
        <Drawer isExpanded={!!pkg} isInline position="end">
          <DrawerContent
            panelContent={
              <DrawerPanelContent isResizable defaultSize="480px" minSize="360px" className="aps-drawer-panel">
                {pkg && (
                  <DetailsPanel
                    key={pkg}
                    model={model}
                    name={pkg}
                    details={details}
                    state={shownState?.state ?? new Uint8Array(0)}
                    selectedPatterns={selectedPatternSet}
                    systemPatterns={systemPatterns}
                    onClose={() => update({ pkg: undefined })}
                  />
                )}
              </DrawerPanelContent>
            }
          >
            <DrawerContentBody className="aps-drawer-body">
              <PackageTable
                model={model}
                rows={rows}
                state={shownState?.state ?? new Uint8Array(0)}
                selectedPatterns={selectedPatternSet}
                openName={pkg}
                onOpen={(name) => update({ pkg: name })}
                resetKey={resetKey}
              />
              {!search.busy && shown?.total === 0 && (
                <p className="aps-empty">{_("No packages match the search and filters.")}</p>
              )}
            </DrawerContentBody>
          </DrawerContent>
        </Drawer>
      </div>
      <AlertGroup isToast isLiveRegion>
        {toasts.map((t) => (
          <Alert
            key={t.key}
            variant="info"
            title={t.title}
            timeout={4000}
            onTimeout={() => setToasts((all) => all.filter((x) => x.key !== t.key))}
            actionClose={
              <AlertActionCloseButton onClose={() => setToasts((all) => all.filter((x) => x.key !== t.key))} />
            }
          />
        ))}
      </AlertGroup>
    </>
  );
}
