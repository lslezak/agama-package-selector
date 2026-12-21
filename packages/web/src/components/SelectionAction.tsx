// The selection button of the details panel (§8.5, §8.6) and the reasons a package is installed
// anyway (§11.1: software.packages can only add packages).

import { Button, Content, Flex } from "@patternfly/react-core";
import type { EstimateSource } from "@aps/shared";
import { _, format } from "../i18n.ts";
import { RowState } from "../model/rows.ts";

interface Props {
  name: string;
  /** Row state bits; for a name that is not in the index only the selection bits matter. */
  state: number;
  /** Patterns (selected ones) that require or recommend the package. */
  patterns: string[];
  onToggle: (name: string) => void;
  disabled?: boolean | undefined;
  /** Source of the installation set, for the "dependency" reason. */
  installSource?: EstimateSource | undefined;
}

export function SelectionAction({ name, state, patterns, onToggle, disabled, installSource }: Props) {
  const applied = (state & RowState.SelectedByUser) !== 0;
  const pendingAdd = (state & RowState.PendingAdd) !== 0;
  const pendingRemove = (state & RowState.PendingRemove) !== 0;
  const product = (state & (RowState.ProductMandatory | RowState.ProductOptional)) !== 0;

  let button;
  if (pendingAdd || pendingRemove) {
    button = (
      <Button variant="secondary" onClick={() => onToggle(name)} isDisabled={disabled}>
        {pendingAdd ? _("Undo the addition") : _("Undo the removal")}
      </Button>
    );
  } else if (applied) {
    button = (
      <Button variant="secondary" onClick={() => onToggle(name)} isDisabled={disabled}>
        {_("Remove from my selection")}
      </Button>
    );
  } else {
    button = (
      <Button variant="primary" onClick={() => onToggle(name)} isDisabled={disabled}>
        {_("Select for installation")}
      </Button>
    );
  }

  const reasons: string[] = [];
  if (product) reasons.push(_("the product"));
  for (const p of patterns) reasons.push(format(_("the pattern %s"), p));
  const effective = pendingAdd || (applied && !pendingRemove);
  let note: string | undefined;
  const inSet = (state & RowState.WillInstall) !== 0;
  if (reasons.length && !effective) {
    note = format(_("Installed anyway because of %s; it cannot be deselected here."), reasons.join(", "));
  } else if (inSet && !effective && !applied) {
    // §11.1: a dependency cannot be deselected.
    note =
      installSource === "agama-testcase"
        ? _("Will be installed as a dependency; it cannot be deselected here.")
        : _("Estimated to be installed as a dependency; it cannot be deselected here.");
  } else if (reasons.length) {
    note = format(
      _("Also installed because of %s: removing it from your selection does not remove it."),
      reasons.join(", "),
    );
  }
  if (pendingAdd || pendingRemove) {
    const pending = _("The change is pending; apply it to send it to the installer.");
    note = note ? `${note} ${pending}` : pending;
  }

  return (
    <Flex direction={{ default: "column" }} gap={{ default: "gapSm" }} className="pf-v6-u-mb-md">
      <div>{button}</div>
      {note && <Content component="small">{note}</Content>}
    </Flex>
  );
}
