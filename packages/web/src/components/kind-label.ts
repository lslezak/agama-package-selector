// The texts and colors of the package kind labels (§8.5), for the table and the label filter.

import type { LabelProps } from "@patternfly/react-core";
import { _, format } from "../i18n.ts";
import type { PackageKind } from "../model/rows.ts";

/** One color per kind; the labels about the selection are outlined instead. */
export const KIND_COLOR: Record<PackageKind, NonNullable<LabelProps["color"]>> = {
  product: "blue",
  pattern: "purple",
  application: "green",
  hardware: "orangered",
  localization: "teal",
  development: "yellow",
  debug: "red",
  documentation: "grey",
  multilib: "orange",
};

// A function, not a constant: the texts are translated when they are rendered (§12a).
/** With `name`, the name of the product or the pattern: "Pattern: kde". */
export function kindLabel(kind: PackageKind, name?: string): string {
  switch (kind) {
    case "product":
      return name === undefined ? _("Product") : format(_("Product: %s"), name);
    case "pattern":
      return name === undefined ? _("Pattern") : format(_("Pattern: %s"), name);
    case "application":
      return _("Application");
    case "hardware":
      return _("Hardware");
    case "localization":
      return _("Localization");
    case "development":
      return _("Development");
    case "debug":
      return _("Debug");
    case "documentation":
      return _("Documentation");
    case "multilib":
      return _("Multi-lib");
  }
}
