// The package list (§8.2–§8.5, §8.7): data loading, search, table and details.

import {
  Alert,
  AlertActionCloseButton,
  AlertActionLink,
  AlertGroup,
  Button,
  Drawer,
  DrawerContent,
  DrawerContentBody,
  DrawerPanelContent,
  ExpandableSection,
  Spinner,
} from "@patternfly/react-core";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { selectedPatterns as patternsOf, type AgamaPattern } from "../api/agama.ts";
import { DataNotFoundError, FormatVersionError } from "../data/loader.ts";
import { formatNumber } from "../format.ts";
import type { AgamaState } from "../hooks/useAgama.ts";
import { usePackageData } from "../hooks/usePackageData.ts";
import { useSelection, type Selection } from "../hooks/useSelection.ts";
import { useSearch } from "../hooks/useSearch.ts";
import { useViewState } from "../hooks/useViewState.ts";
import { _, format, n_ } from "../i18n.ts";
import { changeCount, isEmpty } from "../model/draft.ts";
import { buildRowState, RowState, type RowModel } from "../model/rows.ts";
import { softwareJob } from "../model/software-job.ts";
import { serializeViewState } from "../model/view-state.ts";
import type { SortOrder } from "../search/engine.ts";
import { DetailsPanel } from "./DetailsPanel.tsx";
import { FilterToolbar } from "./FilterToolbar.tsx";
import { PackageTable } from "./PackageTable.tsx";
import { InstallSetSummary } from "./InstallSetSummary.tsx";
import { ReviewModal, SelectedModal } from "./SelectionModals.tsx";
import { DataStatusBanner, ErrorView, Loading, NoDaemon, NoRepositories, ReloadBanner } from "./StateViews.tsx";

const NO_NAMES: string[] = [];
const EMPTY_ROWS = new Uint32Array(0);
const NO_STATE = new Uint8Array(0);

/** Agama's software issues (§8.5); `selectResolvable` is covered by the unavailable warning. */
function SoftwareIssues({ agama, hideResolvable }: { agama: AgamaState; hideResolvable: boolean }) {
  const [open, setOpen] = useState(false);
  const issues = (agama.issues.data ?? []).filter(
    (i) => i.scope === "software" && !(hideResolvable && i.class === "selectResolvable"),
  );
  if (issues.length === 0) return null;
  return (
    <Alert
      variant="warning"
      isInline
      isPlain
      title={format(
        n_("The installer reports %d software issue", "The installer reports %d software issues", issues.length),
        issues.length,
      )}
      className="aps-issues"
    >
      <ExpandableSection
        toggleText={open ? _("Hide the issues") : _("Show the issues")}
        isExpanded={open}
        onToggle={(_e, v) => setOpen(v)}
      >
        <ul className="aps-dep-list">
          {issues.map((i, n) => (
            <li key={n}>
              {i.description}
              {i.details && <div className="aps-muted">{i.details}</div>}
            </li>
          ))}
        </ul>
      </ExpandableSection>
    </Alert>
  );
}

/** What the installer is doing with the software, with Agama's (translated) step when known. */
const proposalText = (step: string | undefined) =>
  step
    ? format(_("The installer is updating the software proposal: %s"), step)
    : _("The installer is updating the software proposal…");

/**
 * "+5 −1 changes" [Review] [Discard] [Apply], the apply progress and its errors (§8.5, §8.6).
 * `locked`: an apply or another software job of the installer is running.
 */
function ActionBar({ selection, locked, onReview }: { selection: Selection; locked: boolean; onReview: () => void }) {
  const { draft, apply } = selection;
  const busy = apply.phase !== "idle";
  if (isEmpty(draft) && !busy && !apply.error) return null;
  return (
    <div className="aps-actionbar" role="region" aria-label={_("Pending changes")}>
      {apply.error && (
        <Alert
          variant="danger"
          isInline
          title={
            apply.error.kind === "stage"
              ? _("The installation has started; the changes were not applied.")
              : apply.error.kind === "network"
                ? _("The installer could not be reached; the changes were not applied.")
                : format(_("The installer rejected the changes: %s"), apply.error.title ?? apply.error.message)
          }
          actionClose={<AlertActionCloseButton onClose={selection.dismiss} />}
          actionLinks={
            apply.error.kind !== "stage" && (
              <AlertActionLink onClick={() => void selection.run()} isDisabled={locked}>
                {_("Retry")}
              </AlertActionLink>
            )
          }
        >
          {apply.error.detail && apply.error.detail !== apply.error.title && <p>{apply.error.detail}</p>}
        </Alert>
      )}
      <div className="aps-actionbar-row">
        <span className="aps-actionbar-text">
          {busy
            ? apply.phase === "saving"
              ? _("Sending the selection to the installer…")
              : proposalText(apply.step)
            : format(
                n_("%d change (+%d −%d)", "%d changes (+%d −%d)", changeCount(draft)),
                changeCount(draft),
                draft.add.length,
                draft.remove.length,
              )}
        </span>
        <Button variant="secondary" onClick={onReview} isDisabled={locked || isEmpty(draft)}>
          {_("Review")}
        </Button>
        <Button variant="link" onClick={selection.discard} isDisabled={locked || isEmpty(draft)}>
          {_("Discard")}
        </Button>
        <Button variant="primary" onClick={() => void selection.run()} isDisabled={locked || isEmpty(draft)}>
          {_("Apply")}
        </Button>
      </div>
    </div>
  );
}

export function PackagesPage({ agama }: { agama: AgamaState }) {
  const data = usePackageData();
  const [view, update] = useViewState();
  const selection = useSelection(agama);
  const { draft, apply } = selection;
  const latest = data.model.data;
  const selected = agama.config.data?.software?.packages ?? NO_NAMES;
  const product = data.product.data;
  const proposal = agama.proposal.data;

  const estimate = data.estimate.data;
  const installSource = estimate?.result === "failed" ? undefined : estimate?.source;
  // Patterns of the proposal plus those of the installation set (also the ones nobody selected,
  // for example minimal_base), for the "In pattern: x" labels and the reasons (M4).
  const selectedPatterns = useMemo(
    () => [...new Set([...patternsOf(proposal), ...(estimate?.patterns ?? [])])],
    [proposal, estimate],
  );
  const installedPatterns = useMemo(() => new Set(estimate?.patterns ?? []), [estimate]);
  const installSet = useMemo(
    () => (estimate && estimate.result !== "failed" ? estimate.packages.map((p) => p.name) : undefined),
    [estimate],
  );
  const selectedPatternSet = useMemo(() => new Set(selectedPatterns), [selectedPatterns]);
  const systemPatterns = useMemo(
    () => new Map<string, AgamaPattern>((agama.system.data?.software?.patterns ?? []).map((p) => [p.name, p])),
    [agama.system.data],
  );
  const stateInputs = useMemo(
    () => ({ selected, product, selectedPatterns, draft, installSet }),
    [selected, product, selectedPatterns, draft, installSet],
  );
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
  const [toasts, setToasts] = useState<{ key: number; title: string; variant: "info" | "success" | "warning" }[]>([]);
  const shownGeneration = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!model) return;
    if (shownGeneration.current && shownGeneration.current !== model.generation) {
      setToasts((t) => [...t, { key: Date.now(), title: _("Package list updated"), variant: "info" }]);
    }
    shownGeneration.current = model.generation;
  }, [model]);

  // Toasts for a finished apply.
  const lastResult = useRef(apply.result);
  useEffect(() => {
    const result = apply.result;
    if (!result || result === lastResult.current) return;
    lastResult.current = result;
    const title = result.timedOut
      ? _("The selection was sent; the installer is still updating the proposal.")
      : _("Selection applied");
    setToasts((t) => [...t, { key: Date.now(), title, variant: result.timedOut ? "warning" : "success" }]);
  }, [apply.result]);

  // Stable callbacks for the memoized rows; no changes while an apply or another software job of
  // the installer runs (§8.5, §8.6).
  const applying = apply.phase !== "idle";
  const job = softwareJob(agama.status.data);
  const busy = applying || !!job;
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const toggleName = selection.toggleName;
  const onToggle = useCallback(
    (name: string) => {
      if (!busyRef.current) toggleName(name);
    },
    [toggleName],
  );
  const pkgRef = useRef(view.pkg);
  pkgRef.current = view.pkg;
  const onToggleDetails = useCallback(
    (name: string) => update({ pkg: pkgRef.current === name ? undefined : name }),
    [update],
  );
  // The whole pattern: with the label filter "Pattern", for example, only its own package would be left.
  const onPattern = useCallback(
    (pattern: string) => update({ text: "", status: [], repos: [], labels: [], pattern }),
    [update],
  );
  const onSort = useCallback((sort: SortOrder) => update({ sort }), [update]);
  const [modal, setModal] = useState<"review" | "selected">();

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

  const daemonVersion = status?.daemonVersion;
  const unavailable = shownState?.unavailable ?? NO_NAMES;
  const pendingCount = changeCount(draft);
  // Selection bits of an open package that is not in the index (selected or pending).
  const unavailableState =
    pkg && !model.rowOfName.has(pkg) && (selection.appliedSet.has(pkg) || draft.add.includes(pkg))
      ? (selection.appliedSet.has(pkg) ? RowState.SelectedByUser : 0) |
        (draft.add.includes(pkg) ? RowState.PendingAdd : 0) |
        (draft.remove.includes(pkg) ? RowState.PendingRemove : 0)
      : undefined;

  return (
    <>
      <div className="aps-top">
        {daemonVersion && daemonVersion !== __APP_VERSION__ && (
          <ReloadBanner
            text={format(_("The package data service was updated (%s). Reload to update this page."), daemonVersion)}
          />
        )}
        {status && <DataStatusBanner status={status} hasData />}
        <SoftwareIssues agama={agama} hideResolvable={unavailable.length > 0} />
        {unavailable.length > 0 && (
          <Alert
            variant="warning"
            isInline
            isPlain
            title={format(
              n_(
                "%d selected package is not available: %s",
                "%d selected packages are not available: %s",
                unavailable.length,
              ),
              unavailable.length,
              unavailable.join(", "),
            )}
            actionLinks={
              <AlertActionLink onClick={() => setModal("selected")}>{_("Manage my selection")}</AlertActionLink>
            }
          />
        )}
        <div className="aps-summary" aria-label={_("Summary")}>
          <InstallSetSummary
            manualCount={selected.length}
            onShowManual={() => update({ status: ["selected"] })}
            status={status}
            estimate={estimate}
            usedSpaceKiB={proposal?.software?.usedSpace}
            onShow={() => update({ status: ["selected", "auto"] })}
          />
          {pendingCount > 0 && (
            <span>
              {format(n_("%s pending change", "%s pending changes", pendingCount), formatNumber(pendingCount))}
            </span>
          )}
        </div>
        <FilterToolbar
          view={view}
          update={update}
          model={model}
          systemPatterns={systemPatterns}
          installedPatterns={installedPatterns}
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
                    state={shownState?.state ?? NO_STATE}
                    selectedPatterns={selectedPatternSet}
                    systemPatterns={systemPatterns}
                    onClose={() => update({ pkg: undefined })}
                    onToggle={onToggle}
                    onPattern={onPattern}
                    unavailableState={unavailableState}
                    selectionDisabled={busy}
                    installSource={installSource}
                  />
                )}
              </DrawerPanelContent>
            }
          >
            <DrawerContentBody className="aps-drawer-body">
              <PackageTable
                model={model}
                rows={rows}
                state={shownState?.state ?? NO_STATE}
                selectedPatterns={selectedPatternSet}
                openName={pkg}
                onToggleDetails={onToggleDetails}
                onToggle={onToggle}
                onPattern={onPattern}
                sort={view.sort}
                text={view.text}
                onSort={onSort}
                resetKey={resetKey}
              />
              {!search.busy && shown?.total === 0 && (
                <p className="aps-empty">{_("No packages match the search and filters.")}</p>
              )}
              {busy && (
                <div className="aps-overlay" role="status">
                  <div className="aps-overlay-message">
                    <Spinner size="lg" aria-hidden />
                    {applying ? _("Applying the changes…") : proposalText(job?.step)}
                  </div>
                </div>
              )}
            </DrawerContentBody>
          </DrawerContent>
        </Drawer>
      </div>
      <ActionBar selection={selection} locked={busy} onReview={() => setModal("review")} />
      {modal === "review" && (
        <ReviewModal
          model={model}
          draft={draft}
          onUndo={selection.undoName}
          busy={busy}
          onClose={() => setModal(undefined)}
          onApply={() => {
            setModal(undefined);
            void selection.run();
          }}
        />
      )}
      {modal === "selected" && (
        <SelectedModal
          model={model}
          applied={selected}
          draft={draft}
          onToggle={onToggle}
          busy={busy}
          onClose={() => setModal(undefined)}
        />
      )}
      <AlertGroup isToast isLiveRegion>
        {toasts.map((t) => (
          <Alert
            key={t.key}
            variant={t.variant}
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
