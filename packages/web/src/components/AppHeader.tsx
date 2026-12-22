// Page header (§8.5), modelled on Agama's: product logo, product name above the breadcrumbs ·
// connection state.

import { Flex, FlexItem, Label } from "@patternfly/react-core";
import { AngleRightIcon } from "@patternfly/react-icons";
import type { ConnectionState } from "../api/ws.ts";
import { _ } from "../i18n.ts";
import { ProductLogo } from "./ProductLogo.tsx";
import { INSTALLER_URL, SOFTWARE_URL } from "./StateViews.tsx";

export interface HeaderProduct {
  name: string;
  icon?: string | undefined;
}

function Breadcrumbs({ withLinks }: { withLinks: boolean }) {
  const parents = withLinks
    ? [
        // TRANSLATORS: First breadcrumb item, the link to the installer's main page
        { label: _("Installation"), href: INSTALLER_URL },
        // TRANSLATORS: Breadcrumb item, the link to the installer's Software page
        { label: _("Software"), href: SOFTWARE_URL },
      ]
    : [];
  return (
    <nav aria-label={_("Breadcrumbs")} className="aps-breadcrumbs">
      <ol role="list">
        {parents.map(({ label, href }) => (
          <li key={href}>
            <a href={href}>{label}</a>
            <AngleRightIcon aria-hidden />
          </li>
        ))}
        <li>
          <h1 aria-current="page">{_("Extension: Package selection")}</h1>
        </li>
      </ol>
    </nav>
  );
}

export function AppHeader({
  product,
  connection,
}: {
  product?: HeaderProduct | undefined;
  connection: ConnectionState;
}) {
  return (
    <header className="aps-header">
      <Flex alignItems={{ default: "alignItemsCenter" }} gap={{ default: "gapMd" }} flexWrap={{ default: "wrap" }}>
        <FlexItem>
          <div className="aps-heading">
            {product?.icon && <ProductLogo icon={product.icon} />}
            <div>
              {product && <div className="aps-product-name">{product.name}</div>}
              {/* Without a product Agama has no pages to go back to, only the product selection. */}
              <Breadcrumbs withLinks={product !== undefined} />
            </div>
          </div>
        </FlexItem>
        {connection !== "open" && (
          <FlexItem>
            <Label color="orange">{connection === "connecting" ? _("Connecting…") : _("Connection lost")}</Label>
          </FlexItem>
        )}
      </Flex>
    </header>
  );
}
