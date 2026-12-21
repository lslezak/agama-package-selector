// The "Individual packages" section on Agama's Software page (#/software, §8.9 item 10).
//
// It sits in the page's grid after the "Additional patterns" section and is built from the same
// PatternFly React components as Agama's sections (Page.Section in components/layout/Page.tsx,
// SoftwareSection and NothingSelected in components/software/SoftwarePage.tsx). It is rendered
// by the extension's own React into a grid item of its own, a foreign node in Agama's
// React-managed grid; the styles come from the PatternFly CSS Agama already loads.

import {
  Button,
  Card,
  CardBody,
  CardFooter,
  CardHeader,
  EmptyState,
  EmptyStateActions,
  EmptyStateBody,
  EmptyStateFooter,
  Flex,
  List,
  ListItem,
  Split,
  Title,
} from "@patternfly/react-core";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { PAGE_URL } from "./card.ts";
import { _ } from "./i18n.ts";
import type { SoftwareView } from "./view.ts";

export const SECTION_ID = "aps-software-packages";
const TITLE_ID = `${SECTION_ID}-title`;

/** Agama's internal markup (checked in CI against the Agama sources, §14). */
export const SOFTWARE_ANCHORS = {
  /** The link of the "Additional patterns" section, in its footer or its empty state. */
  patternsHref: "#/software/patterns/select",
  gridItem: "pf-v6-l-grid__item",
} as const;

const DEFAULT_ITEM_CLASS = "pf-v6-l-grid__item pf-m-6-col-on-lg";

/** The grid item of the "Additional patterns" section, if the Software page is shown. */
export function patternsItem(doc: Document): HTMLElement | null {
  if (doc.location?.hash.split("?")[0] !== "#/software") return null;
  const link = doc.querySelector(`main a[href="${SOFTWARE_ANCHORS.patternsHref}"]`);
  const item = link?.closest<HTMLElement>(`.${SOFTWARE_ANCHORS.gridItem}`);
  return item?.parentElement?.classList.contains("pf-v6-l-grid") ? item : null;
}

export interface EnsuredSection {
  section: HTMLElement;
  inserted: boolean;
}

/** Makes sure the (empty) grid item follows the "Additional patterns" section; cheap when it does. */
export function ensureSoftwareSection(doc: Document): EnsuredSection | undefined {
  const existing = doc.getElementById(SECTION_ID);
  const patterns = patternsItem(doc);
  if (existing) {
    if (patterns && existing.parentElement === patterns.parentElement && existing.previousElementSibling !== patterns)
      patterns.after(existing);
    return { section: existing, inserted: false };
  }
  if (!patterns) return undefined;
  const item = doc.createElement("div");
  item.id = SECTION_ID;
  // The column layout of Agama's sections (6 of 12 columns from lg).
  item.className = [...patterns.classList].filter((c) => c.startsWith("pf-")).join(" ") || DEFAULT_ITEM_CLASS;
  patterns.after(item);
  return { section: item, inserted: true };
}

/** The React root of the current grid item; Agama drops the item when it re-creates the page. */
let mounted: { item: HTMLElement; root: Root } | undefined;

/**
 * Renders the section into its grid item, synchronously, so that the DOM is up to date when this
 * returns. React only touches the nodes that change, so an unchanged view does not wake the
 * MutationObserver.
 */
export function renderSoftwareSection(item: HTMLElement, view: SoftwareView): void {
  if (mounted?.item !== item) {
    mounted?.root.unmount();
    mounted = { item, root: createRoot(item) };
  }
  const { root } = mounted;
  flushSync(() => root.render(<SoftwareSection view={view} />));
}

/**
 * Agama's Page.Section: a compact card with a header, a body and a footer. Every component with
 * an OUIA id gets a fixed one: generated ones come from this React's own counter and could
 * repeat Agama's ("OUIA-Generated-Title-:r2:").
 */
function SoftwareSection({ view }: { view: SoftwareView }) {
  const empty = view.names.length === 0;
  return (
    <Card isCompact component="section" aria-labelledby={TITLE_ID} ouiaId={SECTION_ID}>
      <CardHeader>
        <Flex>
          <Title id={TITLE_ID} headingLevel="h2" ouiaId={TITLE_ID}>
            <span className="aps-title">{_("Individual packages")}</span>{" "}
            {view.count && (
              <span className="pf-v6-u-font-size-xs pf-v6-u-text-color-subtle aps-count">{view.count}</span>
            )}
          </Title>
        </Flex>
        <div className="pf-v6-u-text-color-placeholder">
          {_("Packages selected one by one, in addition to the patterns.")}
        </div>
      </CardHeader>
      <CardBody>{empty ? <NoneSelected /> : <Selection view={view} />}</CardBody>
      {!empty && (
        <CardFooter>
          <Split hasGutter>
            <PageLink id="change">{_("Change packages")}</PageLink>
          </Split>
        </CardFooter>
      )}
    </Card>
  );
}

/** Agama's NothingSelected empty state. */
function NoneSelected() {
  return (
    <EmptyState headingLevel="h3" titleText={_("None selected")} variant="sm">
      <EmptyStateBody>{_("Select any package of the repositories in addition to the patterns.")}</EmptyStateBody>
      <EmptyStateFooter>
        <EmptyStateActions>
          <PageLink id="select" isPrimary>
            {_("Select packages")}
          </PageLink>
        </EmptyStateActions>
      </EmptyStateFooter>
    </EmptyState>
  );
}

/** The selected names, like Agama's list of selected patterns (NestedContent myMd, mxSm). */
function Selection({ view }: { view: SoftwareView }) {
  return (
    <div className="pf-v6-u-my-md">
      <div className="pf-v6-u-mx-sm">
        <List isPlain>
          {view.names.map((name) => (
            <ListItem key={name}>{name}</ListItem>
          ))}
        </List>
        {view.more && <p className="pf-v6-u-text-color-subtle pf-v6-u-mt-sm">{view.more}</p>}
        {view.notFound && (
          <p className="pf-v6-u-font-weight-bold pf-v6-u-text-color-status-warning pf-v6-u-mt-sm">{view.notFound}</p>
        )}
      </div>
    </div>
  );
}

/** Agama's Link (a PatternFly button rendered as a link) to the package selector. */
function PageLink({ id, isPrimary = false, children }: { id: string; isPrimary?: boolean; children: ReactNode }) {
  return (
    <Button component="a" href={PAGE_URL} variant={isPrimary ? "primary" : "secondary"} ouiaId={`${SECTION_ID}-${id}`}>
      {children}
    </Button>
  );
}
