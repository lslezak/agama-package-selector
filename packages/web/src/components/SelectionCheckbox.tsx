// The selection control of a package row (§8.5): a real checkbox, for the keyboard and screen
// readers, shown as a package status icon.

import packageAvailableDark from "../icons/package-available-dark.svg";
import packageAvailable from "../icons/package-available.svg";
import packageInstallAutoDark from "../icons/package-install-auto-dark.svg";
import packageInstallAuto from "../icons/package-install-auto.svg";
import packageInstallDark from "../icons/package-install-dark.svg";
import packageInstall from "../icons/package-install.svg";
import { _, format } from "../i18n.ts";
import { isEffectivelySelected, SelectionStatus, selectionStatus } from "../model/rows.ts";

interface Props {
  name: string;
  /** Row state bits. */
  state: number;
  /** The dark theme is applied. */
  dark: boolean;
  onToggle: () => void;
}

export function SelectionCheckbox({ name, state, dark, onToggle }: Props) {
  const status = selectionStatus(state);
  const [icon, title] =
    status === SelectionStatus.User
      ? [dark ? packageInstallDark : packageInstall, _("Manually selected")]
      : status === SelectionStatus.Auto
        ? [dark ? packageInstallAutoDark : packageInstallAuto, _("Installed automatically")]
        : [dark ? packageAvailableDark : packageAvailable, _("Not selected")];
  return (
    <span className="aps-check">
      <input
        type="checkbox"
        aria-label={format(_("Select %s"), name)}
        title={title}
        checked={isEffectivelySelected(state)}
        onChange={onToggle}
      />
      <img src={icon} alt="" width={16} height={16} />
    </span>
  );
}
