// The selection button of the details panel (§8.5, §8.6) and the reasons a package is installed
// anyway (§11.1: software.packages can only add packages).

import { Button, Content, Flex } from "@patternfly/react-core";
import { _, format } from "../i18n.ts";
import { RowState } from "../model/rows.ts";

interface Props {
  name: string;
  /** Row state bits; for a name that is not in the index only the selection bits matter. */
  state: number;
  /** Patterns (selected ones) that require or recommend the package. */
  patterns: string[];
  onToggle: (name: string) => void;
  disabled?: boolean;
}

export function SelectionAction({ name, state, patterns, onToggle, disabled }: Props) {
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
  if (reasons.length && !effective) {
    note = format(_("Installed anyway because of %s; it cannot be deselected here."), reasons.join(", "));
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
