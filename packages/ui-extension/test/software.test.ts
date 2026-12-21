// @vitest-environment jsdom
// The "Additional packages" section on Agama's Software page (§8.9 item 10, §14).

import { beforeEach, describe, expect, it } from "vitest";
import { ensureSoftwareSection, PAGE_URL, patternsItem, renderSoftwareSection, SECTION_ID } from "../src/software.tsx";
import { softwareView } from "../src/view.ts";
import { showOverview, showSoftwarePage } from "./fixture.ts";

const section = () => document.getElementById(SECTION_ID)!;
const titles = () => [...document.querySelectorAll("main section h2")].map((h) => h.firstChild!.textContent!.trim());

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("ensureSoftwareSection", () => {
  it("adds the section once, after Additional patterns, in Agama's grid layout", () => {
    const grid = showSoftwarePage();
    expect(ensureSoftwareSection(document)?.inserted).toBe(true);
    expect(ensureSoftwareSection(document)?.inserted).toBe(false);
    renderSoftwareSection(section(), softwareView({ selected: [], notFound: 0 }));
    expect(titles()).toEqual(["Desktops", "Additional patterns", "Additional packages"]);
    expect(section().parentElement).toBe(grid);
    expect(section().className).toBe("pf-v6-l-grid__item pf-m-6-col-on-lg");
    expect(section().querySelector("section")!.getAttribute("aria-labelledby")).toBe(`${SECTION_ID}-title`);
  });

  it("is only added on the Software page itself", () => {
    showOverview();
    expect(ensureSoftwareSection(document)).toBeUndefined();
    showSoftwarePage();
    history.replaceState(null, "", "/#/software/patterns/select");
    expect(patternsItem(document)).toBeNull();
  });

  it("finds the patterns section by its empty-state link too", () => {
    showSoftwarePage();
    // No pattern selected: Agama shows the link in the empty state instead of the footer.
    const footerLink = document.querySelector('a[href="#/software/patterns/select"]')!;
    const body = footerLink.closest("section")!.querySelector(".pf-v6-c-card__body")!;
    body.append(footerLink);
    footerLink.closest("section")!.querySelector(".pf-v6-c-card__footer")?.remove();
    expect(ensureSoftwareSection(document)?.inserted).toBe(true);
  });

  it("is added again after React re-creates the page, and follows a moved section", () => {
    showSoftwarePage();
    ensureSoftwareSection(document);
    const grid = showSoftwarePage();
    expect(document.getElementById(SECTION_ID)).toBeNull();
    expect(ensureSoftwareSection(document)?.inserted).toBe(true);
    const patterns = patternsItem(document)!;
    grid.prepend(patterns);
    ensureSoftwareSection(document);
    expect(section().previousElementSibling).toBe(patterns);
  });

  it("does nothing without the anchors", () => {
    showSoftwarePage();
    document.querySelector('a[href="#/software/patterns/select"]')!.remove();
    expect(ensureSoftwareSection(document)).toBeUndefined();
  });
});

describe("renderSoftwareSection", () => {
  const show = (selected: string[], notFound = 0) => {
    showSoftwarePage();
    ensureSoftwareSection(document);
    renderSoftwareSection(section(), softwareView({ selected, notFound }));
  };

  it("offers the package selector when nothing is selected", () => {
    show([]);
    expect(section().querySelector(".pf-v6-c-empty-state__title-text")!.textContent).toBe("None selected");
    const button = section().querySelector<HTMLAnchorElement>(".pf-v6-c-empty-state a.pf-m-primary")!;
    expect(button.getAttribute("href")).toBe(PAGE_URL);
    expect(button.textContent).toBe("Select packages");
    expect(section().querySelector(".pf-v6-c-card__footer")).toBeNull();
    expect(section().querySelector(".aps-count")).toBeNull();
  });

  it("lists the selection with a link to change it", () => {
    const names = Array.from({ length: 12 }, (_v, i) => `pkg-${i}`);
    show([...names, "nope"], 1);
    expect(section().querySelector(".aps-count")!.textContent).toBe("13 selected");
    expect([...section().querySelectorAll("li")].map((l) => l.textContent)).toEqual(names.slice(0, 10));
    // Next to each other on a line, wrapping (PatternFly's inline list, styled by Agama's CSS).
    expect(section().querySelector("ul")!.className).toBe("pf-v6-c-list pf-m-inline pf-m-plain");
    expect(section().textContent).toContain("…and 3 more");
    expect(section().textContent).toContain("1 package not found");
    const footer = section().querySelector<HTMLElement>(".pf-v6-c-card__footer")!;
    expect(footer.querySelector("a")!.getAttribute("href")).toBe(PAGE_URL);
    expect(footer.textContent!.trim()).toBe("Change packages");
  });

  it("updates in place, and renders names as text", () => {
    show(["<b>x</b>"]);
    const card = section().firstElementChild;
    const list = section().querySelector("ul");
    renderSoftwareSection(section(), softwareView({ selected: ["<b>x</b>"], notFound: 0 }));
    expect(section().querySelector("ul")).toBe(list);
    expect(section().querySelector("b")).toBeNull();
    expect(section().querySelector("li")!.textContent).toBe("<b>x</b>");
    renderSoftwareSection(section(), softwareView({ selected: ["y"], notFound: 0 }));
    expect(section().firstElementChild).toBe(card);
    expect(section().querySelector("li")!.textContent).toBe("y");
  });

  it("has fixed OUIA ids only, which cannot repeat Agama's generated ones", () => {
    show(["htop"]);
    renderSoftwareSection(section(), softwareView({ selected: [], notFound: 0 }));
    renderSoftwareSection(section(), softwareView({ selected: ["htop"], notFound: 0 }));
    const ids = [...section().querySelectorAll("[data-ouia-component-id]")].map((e) =>
      e.getAttribute("data-ouia-component-id"),
    );
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.every((id) => id!.startsWith(SECTION_ID))).toBe(true);
  });
});
