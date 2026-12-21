// @vitest-environment jsdom
// Inserting the card into Agama's overview grid (§8.9 "Behaviour" 1–2, §14).

import { beforeEach, describe, expect, it } from "vitest";
import { CARD_ID, ensureCard, PAGE_URL, renderCard, softwareCard } from "../src/card.ts";
import { cardView } from "../src/view.ts";
import { showOverview, titles } from "./fixture.ts";

const CARD_TITLES = ["System", "Language and region", "Network", "Software", "Packages", "Storage", "Authentication"];

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("ensureCard", () => {
  it("inserts the card once, right after the Software card", () => {
    showOverview();
    const first = ensureCard(document);
    expect(first?.inserted).toBe(true);
    expect(ensureCard(document)?.inserted).toBe(false);
    expect(document.querySelectorAll(`#${CARD_ID}`)).toHaveLength(1);
    expect(titles()).toEqual(CARD_TITLES);
    expect(first!.card.previousElementSibling).toBe(softwareCard(document));
  });

  it("copies the Software card's look with its own title, link and icon", () => {
    showOverview();
    const { card } = ensureCard(document)!;
    expect(card.className).toBe("agm-summary");
    const link = card.querySelector("h3 a")!;
    expect(link.getAttribute("href")).toBe(PAGE_URL);
    expect(link.className).toContain("pf-v6-c-button");
    expect(link.textContent).toBe("Packages");
    expect(card.querySelectorAll("[data-ouia-component-id]")).toHaveLength(0);
    const icon = card.querySelector(":scope > svg")!;
    expect(icon.getAttribute("class")).toBe("agm-icon-md");
    expect(icon.getAttribute("viewBox")).toBe("0 -960 960 960");
    expect(card.querySelector(".agm-summary__body .pf-v6-l-flex .pf-v6-c-content")).not.toBeNull();
    // Nothing of the Software card's content is left.
    expect(card.textContent).not.toMatch(/Software|Requires|selection/);
  });

  it("is inserted again after React re-creates the grid", () => {
    showOverview();
    ensureCard(document);
    // Navigation: React replaces the whole grid, the card goes with it.
    showOverview();
    expect(document.getElementById(CARD_ID)).toBeNull();
    expect(ensureCard(document)?.inserted).toBe(true);
    expect(titles()).toEqual(CARD_TITLES);
  });

  it("follows the Software card when React moves it", () => {
    const grid = showOverview();
    const { card } = ensureCard(document)!;
    const software = softwareCard(document)!;
    grid.appendChild(software);
    expect(ensureCard(document)?.inserted).toBe(false);
    expect(card.previousElementSibling).toBe(software);
    expect(grid.lastElementChild).toBe(card);
  });

  it("does nothing without the anchors", () => {
    document.body.innerHTML = "<div id=root><p>Login</p></div>";
    expect(ensureCard(document)).toBeUndefined();
    showOverview();
    document.querySelector('a[href="#/software"]')!.setAttribute("href", "#/other");
    expect(ensureCard(document)).toBeUndefined();
    showOverview();
    document
      .querySelector('a[href="#/software"]')!
      .closest(".agm-summary")!
      .querySelector(".agm-summary__body")!
      .remove();
    expect(ensureCard(document)).toBeUndefined();
    expect(document.getElementById(CARD_ID)).toBeNull();
  });

  it("waits until the Software card has loaded", () => {
    showOverview();
    const body = softwareCard(document)!.querySelector(".pf-v6-l-flex")!;
    const skeleton = document.createElement("div");
    skeleton.className = "pf-v6-c-skeleton";
    body.appendChild(skeleton);
    expect(ensureCard(document)).toBeUndefined();
    skeleton.remove();
    expect(ensureCard(document)?.inserted).toBe(true);
  });

  it("does not copy the warning colour of a Software card with issues", () => {
    showOverview();
    softwareCard(document)!
      .querySelector("svg")!
      .setAttribute("class", "agm-icon-md pf-v6-u-text-color-status-warning");
    const { card } = ensureCard(document)!;
    expect(card.querySelector("svg")!.getAttribute("class")).toBe("agm-icon-md");
  });
});

describe("renderCard", () => {
  const lines = (card: HTMLElement) =>
    [...card.querySelectorAll(".agm-summary__body small")].map((e) => [e.textContent, e.className]);

  it("renders the value and the description lines like Agama's Summary", () => {
    showOverview();
    const { card } = ensureCard(document)!;
    renderCard(
      card,
      cardView({
        selected: ["htop", "vim"],
        notFound: 0,
        stage: "configuring",
        daemon: "running",
        install: { count: 877, exact: true },
      }),
    );
    expect(card.querySelector(".pf-v6-c-content")!.textContent).toBe("2 packages selected");
    expect(lines(card)).toEqual([
      ["htop, vim", "pf-v6-u-text-color-subtle text-balance"],
      ["877 packages will be installed", "pf-v6-u-text-color-subtle text-balance"],
    ]);
    expect(card.querySelector("svg")!.getAttribute("data-icon-name")).toBe("package_2");
  });

  it("shows the warning look for names Agama cannot find, and back", () => {
    showOverview();
    const { card } = ensureCard(document)!;
    renderCard(card, cardView({ selected: ["nope"], notFound: 1 }));
    const svg = card.querySelector("svg")!;
    expect(svg.getAttribute("data-icon-name")).toBe("warning");
    expect(svg.getAttribute("class")).toBe("agm-icon-md pf-v6-u-text-color-status-warning");
    expect(card.querySelector(".pf-v6-c-content span")!.className).toBe("pf-v6-u-font-weight-bold");
    expect(lines(card)[1]).toEqual([
      "1 package not found",
      "pf-v6-u-text-color-subtle text-balance pf-v6-u-font-weight-bold",
    ]);
    renderCard(card, cardView({ selected: ["htop"], notFound: 0 }));
    expect(svg.getAttribute("data-icon-name")).toBe("package_2");
    expect(svg.getAttribute("class")).toBe("agm-icon-md");
    expect(lines(card)).toHaveLength(1);
  });

  it("does not touch the DOM when nothing changed", () => {
    showOverview();
    const { card } = ensureCard(document)!;
    const view = cardView({ selected: ["htop"], notFound: 0 });
    renderCard(card, view);
    const line = card.querySelector("small");
    renderCard(card, view);
    expect(card.querySelector("small")).toBe(line);
  });

  it("puts package names in as text, not markup", () => {
    showOverview();
    const { card } = ensureCard(document)!;
    renderCard(card, cardView({ selected: ["<img src=x onerror=alert(1)>"], notFound: 0 }));
    expect(card.querySelector("img")).toBeNull();
  });
});
