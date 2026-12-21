// @vitest-environment jsdom
// The packages summary in the Software card of Agama's overview (§8.9 "Behaviour" 1–3, §14).

import { beforeEach, describe, expect, it } from "vitest";
import { ensureSummary, renderSummary, softwareCard, SUMMARY_ID } from "../src/summary.tsx";
import { summaryView } from "../src/view.ts";
import { showOverview, titles } from "./fixture.ts";

const CARD_TITLES = ["System", "Language and region", "Network", "Software", "Storage", "Authentication"];

const summary = () => document.getElementById(SUMMARY_ID)!;
const lines = () => [...summary().querySelectorAll("small")].map((e) => e.textContent);
const body = () => softwareCard(document)!.querySelector(":scope > .agm-summary__body")!;

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("ensureSummary", () => {
  it("adds the block once, at the end of the Software card, after Agama's value and description", () => {
    showOverview();
    expect(ensureSummary(document)?.inserted).toBe(true);
    expect(ensureSummary(document)?.inserted).toBe(false);
    expect(document.querySelectorAll(`#${SUMMARY_ID}`)).toHaveLength(1);
    // No card of its own: the grid is Agama's.
    expect(titles()).toEqual(CARD_TITLES);
    expect(summary().parentElement).toBe(body());
    expect(summary().previousElementSibling!.textContent).toContain("No desktop selected");
    expect(summary().previousElementSibling!.textContent).toContain("Requires 2.66 GiB");
  });

  it("is inserted again after React re-creates the grid", () => {
    showOverview();
    ensureSummary(document);
    showOverview();
    expect(document.getElementById(SUMMARY_ID)).toBeNull();
    expect(ensureSummary(document)?.inserted).toBe(true);
    expect(summary().parentElement).toBe(body());
  });

  it("stays at the end when React adds a node to the body", () => {
    showOverview();
    ensureSummary(document);
    body().appendChild(document.createElement("div"));
    expect(ensureSummary(document)?.inserted).toBe(false);
    expect(body().lastElementChild).toBe(summary());
  });

  it("is shown while the Software card is loading", () => {
    showOverview();
    const skeleton = document.createElement("div");
    skeleton.className = "pf-v6-c-skeleton";
    body().firstElementChild!.replaceChildren(skeleton);
    expect(ensureSummary(document)?.inserted).toBe(true);
  });

  it("does nothing without the anchors", () => {
    document.body.innerHTML = "<div id=root><p>Login</p></div>";
    expect(ensureSummary(document)).toBeUndefined();
    showOverview();
    document.querySelector('a[href="#/software"]')!.setAttribute("href", "#/other");
    expect(ensureSummary(document)).toBeUndefined();
    showOverview();
    body().remove();
    expect(ensureSummary(document)).toBeUndefined();
    expect(document.getElementById(SUMMARY_ID)).toBeNull();
  });
});

describe("renderSummary", () => {
  const show = (view: Parameters<typeof summaryView>[0]) => {
    showOverview();
    renderSummary(ensureSummary(document)!.summary, summaryView(view));
  };

  it("shows the number of selected packages, unknown names and the installation set as text", () => {
    show({
      selected: ["htop", "vim", "nope"],
      notFound: 1,
      stage: "configuring",
      daemon: "running",
      install: { count: 873, exact: true },
    });
    expect(lines()).toEqual([
      "Additional 3 packages selected, in total 873 packages will be installed.",
      "1 package not found",
    ]);
    // No link and no names: the package selector is linked from the Software page section.
    expect(summary().querySelector("a")).toBeNull();
    expect(summary().textContent).not.toContain("htop");
    const notFound = summary().querySelectorAll("small")[1]!;
    expect(notFound.className).toContain("pf-v6-u-font-weight-bold");
    expect(notFound.className).toContain("pf-v6-u-text-color-subtle");
  });

  it("shows nothing about an empty selection, or while loading", () => {
    show({ selected: [], notFound: 0 });
    expect(summary().childElementCount).toBe(0);
    renderSummary(summary(), summaryView({ notFound: 0 }));
    expect(summary().childElementCount).toBe(0);
  });

  it("updates in place", () => {
    show({ selected: ["htop"], notFound: 0, stage: "configuring", daemon: "missing" });
    const first = summary().firstElementChild;
    expect(lines()).toEqual(["Additional 1 package selected", "Package data service is not running"]);
    renderSummary(
      summary(),
      summaryView({ selected: ["htop", "vim"], notFound: 0, stage: "configuring", daemon: "missing" }),
    );
    expect(lines()).toEqual(["Additional 2 packages selected", "Package data service is not running"]);
    expect(summary().lastElementChild!.textContent).toBe("Package data service is not running");
    expect(first!.isConnected).toBe(true);
  });
});
