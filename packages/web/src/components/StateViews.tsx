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
import { useEffect, useState, type ReactNode } from "react";
import type { DaemonStatus } from "@aps/shared";
import { _, format, n_ } from "../i18n.ts";
import { changeCount, loadDraft, saveDraft, EMPTY_DRAFT } from "../model/draft.ts";

/** Agama's own UI, relative to /packages/. */
export const INSTALLER_URL = "../";
export const SOFTWARE_URL = `${INSTALLER_URL}#/software`;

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

function BackLink() {
  return (
    <Button component="a" href={INSTALLER_URL} variant="primary">
      {_("Back to installer")}
    </Button>
  );
}

export function UnsupportedAgama({ message }: { message: string }) {
  return (
    <FullPage title={_("Unsupported Agama version")} icon={ExclamationCircleIcon} actions={<BackLink />}>
      {message}. {_("This page needs the Agama API version 2.")}
    </FullPage>
  );
}

export function InstallationNotice() {
  // Unapplied changes are discarded with the rest of the page state (§8.7).
  const [discarded] = useState(() => changeCount(loadDraft()));
  useEffect(() => saveDraft(EMPTY_DRAFT), []);
  return (
    <FullPage
      title={_("Package selection is not available during installation")}
      icon={LockIcon}
      actions={<BackLink />}
    >
      <p>{_("The installation has started, so the software selection cannot be changed anymore.")}</p>
      {discarded > 0 && (
        <p className="pf-v6-u-mt-sm">
          {format(
            n_(
              "%d change that was not applied has been discarded.",
              "%d changes that were not applied have been discarded.",
              discarded,
            ),
            discarded,
          )}
        </p>
      )}
    </FullPage>
  );
}

export function NoDaemon() {
  return (
    <FullPage title={_("The package data service is not running")} icon={CubesIcon} actions={<BackLink />}>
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
    <FullPage title={_("Select a product in the installer first")} icon={CubesIcon} actions={<BackLink />}>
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

const stateText = (state: string): string | undefined =>
  ({
    starting: _("The package data service is starting…"),
    "waiting-for-repos": _("Waiting for the installer to load the repositories…"),
    indexing: _("Reading the package lists of the repositories…"),
    estimating: _("Computing the installation set…"),
  })[state];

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
  const text = stateText(status.state);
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
