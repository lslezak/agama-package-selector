// The selection in the summary bar (§8.5): "7 packages manually selected, 1,009 packages selected in
// total / 6.24 GiB", where the total is the installation set. Conflicts and failures have their details
// in a popover, and a spinner is shown while the daemon computes a new set. The size is always the one
// Agama reports; without a set it is shown alone.

import { Button, Label, Popover, Spinner } from "@patternfly/react-core";
import { OutlinedQuestionCircleIcon } from "@patternfly/react-icons";
import type { DaemonStatus, InstallEstimate } from "@aps/shared";
import { formatNumber, formatUsedSpace } from "../format.ts";
import { _, format, n_ } from "../i18n.ts";

interface Props {
  /** Number of the manually selected packages. */
  manualCount: number;
  /** Shows them in the table. */
  onShowManual: () => void;
  status: DaemonStatus | undefined;
  estimate: InstallEstimate | undefined;
  /** proposal.software.usedSpace (KiB). */
  usedSpaceKiB: number | undefined;
  /** Shows the set in the table (the manually and the automatically selected packages). */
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

export function InstallSetSummary({ manualCount, onShowManual, status, estimate, usedSpaceKiB, onShow }: Props) {
  const manual = manualCount > 0 && (
    <Button variant="link" isInline onClick={onShowManual} className="aps-selected-link">
      {format(
        n_("%s package manually selected", "%s packages manually selected", manualCount),
        formatNumber(manualCount),
      )}
    </Button>
  );
  const size = usedSpaceKiB === undefined ? undefined : formatUsedSpace(usedSpaceKiB);
  const sizeOnly = size !== undefined && <span>{format(_("Agama used space %s"), size)}</span>;
  if (!status || status.estimateState === "disabled") {
    return (
      <>
        {manual}
        {sizeOnly}
      </>
    );
  }
  const pending = status.state === "estimating" || status.estimateState === "pending";
  const spinner = pending && <Spinner size="sm" aria-label={_("Updating the installation set")} />;
  if (!estimate) {
    return (
      <>
        {manual}
        {sizeOnly}
        {pending && (
          <span className="aps-install-set">
            {spinner} {_("Computing the installation set…")}
          </span>
        )}
      </>
    );
  }

  const exact = estimate.source === "agama-testcase";
  if (estimate.result === "failed") {
    return (
      <>
        {manual}
        {sizeOnly}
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
      </>
    );
  }

  const n = estimate.packages.length;
  const count = format(
    exact
      ? n_("%s package selected in total", "%s packages selected in total", n)
      : n_("%s package selected in total (estimate)", "%s packages selected in total (estimate)", n),
    formatNumber(n),
  );

  return (
    <span className="aps-install-set" data-estimate={estimate.id}>
      <span>
        {manual}
        {
          // TRANSLATORS: between "3 packages manually selected" and "873 packages selected in total / 2.65 GiB"
          manual && _(", ")
        }
        <Button variant="link" isInline onClick={onShow} className="aps-install-set-link">
          {size === undefined ? count : `${count} / ${size}`}
        </Button>
      </span>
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
