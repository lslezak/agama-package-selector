// The installation set in the summary bar (§8.5): "Will be installed 877 packages / 2.65 GiB"
// (exact) or "Estimated 836 packages / 2.65 GiB" (zypper), conflicts and failures with details in a
// popover, and a spinner while the daemon computes a new set. The size is always the one Agama
// reports; without a set it is shown alone.

import { Button, Label, Popover, Spinner } from "@patternfly/react-core";
import { OutlinedQuestionCircleIcon } from "@patternfly/react-icons";
import type { DaemonStatus, InstallEstimate } from "@aps/shared";
import { formatNumber, formatUsedSpace } from "../format.ts";
import { _, format, n_ } from "../i18n.ts";

interface Props {
  status: DaemonStatus | undefined;
  estimate: InstallEstimate | undefined;
  /** proposal.software.usedSpace (KiB). */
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

export function InstallSetSummary({ status, estimate, usedSpaceKiB, onShow }: Props) {
  const size = usedSpaceKiB === undefined ? undefined : formatUsedSpace(usedSpaceKiB);
  const sizeOnly = size !== undefined && <span>{format(_("Agama used space %s"), size)}</span>;
  if (!status || status.estimateState === "disabled") return sizeOnly || null;
  const pending = status.state === "estimating" || status.estimateState === "pending";
  const spinner = pending && <Spinner size="sm" aria-label={_("Updating the installation set")} />;
  if (!estimate) {
    return (
      <>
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
      ? n_("Will be installed %s package", "Will be installed %s packages", n)
      : n_("Estimated %s package", "Estimated %s packages", n),
    formatNumber(n),
  );

  return (
    <span className="aps-install-set" data-estimate={estimate.id}>
      <Button variant="link" isInline onClick={onShow} className="aps-install-set-link">
        {size === undefined ? count : `${count} / ${size}`}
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
