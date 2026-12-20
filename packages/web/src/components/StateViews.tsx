// Full-page states and banners (§8.2, §8.8).

import {
  Alert,
  AlertActionLink,
  Bullseye,
  Button,
  EmptyState,
  EmptyStateActions,
  EmptyStateBody,
  EmptyStateFooter,
  Spinner,
} from "@patternfly/react-core";
import { CubesIcon, ExclamationCircleIcon, LockIcon } from "@patternfly/react-icons";
import type { ReactNode } from "react";
import type { DaemonStatus } from "@aps/shared";
import { _ } from "../i18n.ts";

/** Agama's own UI, relative to /packages/. */
export const INSTALLER_URL = "../";

export function Loading({ text = _("Loading…") }: { text?: string }) {
  return (
    <Bullseye style={{ minHeight: "50vh" }}>
      <EmptyState titleText={text} headingLevel="h2" icon={Spinner} />
    </Bullseye>
  );
}

function FullPage({
  title,
  icon,
  children,
  actions,
}: {
  title: string;
  icon: typeof CubesIcon;
  children?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <Bullseye style={{ minHeight: "50vh" }}>
      <EmptyState titleText={title} headingLevel="h2" icon={icon}>
        {children && <EmptyStateBody>{children}</EmptyStateBody>}
        {actions && (
          <EmptyStateFooter>
            <EmptyStateActions>{actions}</EmptyStateActions>
          </EmptyStateFooter>
        )}
      </EmptyState>
    </Bullseye>
  );
}

const backLink = (
  <Button component="a" href={INSTALLER_URL} variant="primary">
    {_("Back to installer")}
  </Button>
);

export function UnsupportedAgama({ message }: { message: string }) {
  return (
    <FullPage title={_("Unsupported Agama version")} icon={ExclamationCircleIcon} actions={backLink}>
      {message}. {_("This page needs the Agama API version 2.")}
    </FullPage>
  );
}

export function InstallationNotice() {
  return (
    <FullPage title={_("Package selection is not available during installation")} icon={LockIcon} actions={backLink}>
      {_("The installation has started, so the software selection cannot be changed anymore.")}
    </FullPage>
  );
}

export function NoDaemon() {
  return (
    <FullPage title={_("The package data service is not running")} icon={CubesIcon} actions={backLink}>
      <p>
        {_(
          "The package list is provided by the agama-package-selector service on the installer system. Check its state with:",
        )}
      </p>
      <pre className="pf-v6-u-my-md">
        systemctl status agama-package-selector{"\n"}journalctl -u agama-package-selector
      </pre>
      <p>{_("This page updates itself as soon as the service has published the data.")}</p>
    </FullPage>
  );
}

export function NoRepositories({ status }: { status: DaemonStatus }) {
  return (
    <FullPage title={_("Select a product in the installer first")} icon={CubesIcon} actions={backLink}>
      {status.message ?? _("There are no repositories with package data yet.")}
    </FullPage>
  );
}

export function ErrorView({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  return (
    <FullPage
      title={_("Something went wrong")}
      icon={ExclamationCircleIcon}
      actions={onRetry && <Button onClick={onRetry}>{_("Retry")}</Button>}
    >
      {error instanceof Error ? error.message : String(error)}
    </FullPage>
  );
}

const STATE_TEXT: Record<string, string> = {
  starting: _("The package data service is starting…"),
  "waiting-for-repos": _("Waiting for the installer to load the repositories…"),
  indexing: _("Reading the package lists of the repositories…"),
  estimating: _("Computing the installation set…"),
};

/** Non-blocking banner about the daemon's state (§8.2, §8.8). */
export function DataStatusBanner({ status, hasData }: { status: DaemonStatus; hasData: boolean }) {
  if (status.state === "error") {
    return (
      <Alert variant="warning" isInline title={_("The package data service reported a problem")}>
        {status.message}
        {hasData && <p>{_("The last package list is still shown.")}</p>}
      </Alert>
    );
  }
  const text = STATE_TEXT[status.state];
  if (!text || (status.state === "estimating" && hasData)) return null;
  return <Alert variant="info" isInline customIcon={<Spinner size="md" />} title={text} />;
}

export function ReloadBanner({ text }: { text: string }) {
  return (
    <Alert
      variant="info"
      isInline
      title={text}
      actionLinks={<AlertActionLink onClick={() => location.reload()}>{_("Reload")}</AlertActionLink>}
    />
  );
}
