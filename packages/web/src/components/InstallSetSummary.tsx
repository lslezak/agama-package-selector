// The installation set in the summary bar (§8.5): "Will be installed: 877 packages / 2.6 GiB"
// (exact) or "Estimated: … (+2 % vs Agama)" (zypper), conflicts and failures with details in a
// popover, and a spinner while the daemon computes a new set.

import { Button, Label, Popover, Spinner } from "@patternfly/react-core";
import { OutlinedQuestionCircleIcon } from "@patternfly/react-icons";
import { useMemo } from "react";
import type { DaemonStatus, InstallEstimate } from "@aps/shared";
import { formatNumber, formatSize } from "../format.ts";
import { _, format, n_ } from "../i18n.ts";
import { summarizeInstallSet, type RowModel } from "../model/rows.ts";

interface Props {
  model: RowModel;
  status: DaemonStatus | undefined;
  estimate: InstallEstimate | undefined;
  /** proposal.software.usedSpace (KiB), if the estimate has none. */
  usedSpaceKiB: number | undefined;
  /** Shows the set in the table (status filter "install"). */
  onShow: () => void;
}

function ProblemList({ problems }: { problems: string[] }) {
  return (
    <ul className="aps-dep-list">
      {problems.map((p, i) => (
        <li key={i}>{p}</li>
      ))}
    </ul>
  );
}

export function InstallSetSummary({ model, status, estimate, usedSpaceKiB, onShow }: Props) {
  const summary = useMemo(() => (estimate ? summarizeInstallSet(model, estimate) : undefined), [model, estimate]);
  if (!status || status.estimateState === "disabled") return null;
  const pending = status.state === "estimating" || status.estimateState === "pending";
  const spinner = pending && <Spinner size="sm" aria-label={_("Updating the installation set")} />;
  if (!estimate || !summary) {
    return pending ? (
      <span className="aps-install-set">
        {spinner} {_("Computing the installation set…")}
      </span>
    ) : null;
  }

  const exact = estimate.source === "agama-testcase";
  if (estimate.result === "failed") {
    return (
      <span className="aps-install-set">
        <Popover
          headerContent={_("The installation set could not be computed")}
          bodyContent={<pre className="aps-pre">{estimate.message ?? ""}</pre>}
        >
          <Label color="orange" isCompact onClick={() => undefined}>
            {_("No installation set")}
          </Label>
        </Popover>{" "}
        {spinner}
      </span>
    );
  }

  const count = format(n_("%s package", "%s packages", summary.count), formatNumber(summary.count));
  const size = formatSize(summary.installSize);
  const agama = estimate.agamaUsedSpaceKiB ?? usedSpaceKiB;
  const deviation = !exact && agama ? Math.round(((summary.installSize / 1024 - agama) / agama) * 100) : undefined;
  const text = exact
    ? format(_("Will be installed: %s / %s"), count, size)
    : deviation !== undefined
      ? format(_("Estimated: %s / %s (%s%d %% vs Agama)"), count, size, deviation >= 0 ? "+" : "", deviation)
      : format(_("Estimated: %s / %s"), count, size);

  return (
    <span className="aps-install-set">
      <Button variant="link" isInline onClick={onShow} className="aps-install-set-link">
        {text}
      </Button>
      {!exact && (
        <Popover
          headerContent={_("Estimated installation set")}
          bodyContent={
            <>
              <p>
                {_(
                  "Computed with a zypper dry run from the installer's selection, including the packages for this machine's hardware and file systems. The installer also adds packages for the storage setup and the boot loader, which the estimate does not know about, so the real installation is usually somewhat larger.",
                )}
              </p>
              <p className="pf-v6-u-mt-sm">
                {_(
                  "For the exact list, install the package selector with the inst.dud= boot option, or boot with inst.solver_testcase=1.",
                )}
              </p>
            </>
          }
        >
          <Button variant="plain" isInline aria-label={_("About the estimate")} icon={<OutlinedQuestionCircleIcon />} />
        </Popover>
      )}
      {estimate.result === "conflict" && (
        <Popover
          headerContent={exact ? _("Dependency conflicts") : _("Dependency conflicts (estimate)")}
          bodyContent={
            <>
              <ProblemList problems={estimate.problems ?? []} />
              {exact && (
                <p className="pf-v6-u-mt-sm">{_("The set leaves out the requests that cause the conflicts.")}</p>
              )}
            </>
          }
        >
          <Label color="red" isCompact onClick={() => undefined}>
            {exact ? _("Dependency conflicts") : _("Dependency conflicts (estimate)")}
          </Label>
        </Popover>
      )}
      {estimate.inputs?.skippedUnknown.length ? (
        <span className="aps-muted">{format(_("without %s"), estimate.inputs.skippedUnknown.join(", "))}</span>
      ) : null}
      {spinner}
    </span>
  );
}
