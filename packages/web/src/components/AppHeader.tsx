// Page header (§8.5): title · product · connection state · back to the installer.

import { Button, Flex, FlexItem, Label, Title } from "@patternfly/react-core";
import { ExternalLinkAltIcon } from "@patternfly/react-icons";
import type { ConnectionState } from "../api/ws.ts";
import { _ } from "../i18n.ts";
import { INSTALLER_URL } from "./StateViews.tsx";

export function AppHeader({ product, connection }: { product?: string | undefined; connection: ConnectionState }) {
  return (
    <header className="aps-header">
      <Flex alignItems={{ default: "alignItemsCenter" }} gap={{ default: "gapMd" }} flexWrap={{ default: "wrap" }}>
        <FlexItem>
          <Title headingLevel="h1" size="xl">
            {_("Package selection")}
          </Title>
        </FlexItem>
        {product && (
          <FlexItem>
            <Label color="blue" variant="outline">
              {product}
            </Label>
          </FlexItem>
        )}
        {connection !== "open" && (
          <FlexItem>
            <Label color="orange">{connection === "connecting" ? _("Connecting…") : _("Connection lost")}</Label>
          </FlexItem>
        )}
        <FlexItem align={{ default: "alignRight" }}>
          <Button component="a" href={INSTALLER_URL} variant="link" icon={<ExternalLinkAltIcon />} iconPosition="end">
            {_("Back to installer")}
          </Button>
        </FlexItem>
      </Flex>
    </header>
  );
}
