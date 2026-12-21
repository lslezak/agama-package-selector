import { describe, expect, it } from "vitest";
import { paragraphs, repoLabel, formatSize, safeHttpUrl } from "../src/format.ts";
import { format } from "../src/i18n.ts";
import { DEFAULT_VIEW, parseViewState, serializeViewState, toSearchQuery } from "../src/model/view-state.ts";

describe("view state in location.hash", () => {
  it("round-trips through the hash", () => {
    const v = {
      ...DEFAULT_VIEW,
      text: "vim plugin",
      status: ["selected" as const],
      repos: ["oss"],
      archs: ["noarch"],
      pattern: "kde",
      hide: [],
      sort: "size" as const,
      pkg: "vim",
    };
    expect(parseViewState(serializeViewState(v))).toEqual(v);
  });

  it("uses the defaults for an empty or broken hash", () => {
    expect(parseViewState("")).toEqual(DEFAULT_VIEW);
    expect(serializeViewState(DEFAULT_VIEW)).toBe("");
    expect(parseViewState("#status=bogus,selected&sort=nope&hide=debug,x")).toMatchObject({
      status: ["selected"],
      sort: "relevance",
      hide: ["debug"],
    });
  });

  it("maps aliases and archs to ids and drops unknown ones", () => {
    const q = toSearchQuery(
      { ...DEFAULT_VIEW, repos: ["oss", "gone"], archs: ["x86_64", "nope"] },
      (a) => (a === "oss" ? 3 : undefined),
      (a) => (a === "x86_64" ? 1 : -1),
    );
    expect(q).toMatchObject({ repos: [3], archs: [1] });
  });
});

describe("formatting", () => {
  it("fills printf-style placeholders", () => {
    expect(format("%s: %d %% (%s)", "a", 5)).toBe("a: 5 % ()");
  });

  it("formats sizes in binary units", () => {
    expect(formatSize(0)).toBe("0 B");
    expect(formatSize(633_856)).toBe("619 KiB");
    expect(formatSize(2.6 * 1024 ** 3)).toBe("2.6 GiB");
    expect(formatSize(1024 ** 2)).toBe("1 MiB");
  });

  it("links only http(s) URLs", () => {
    expect(safeHttpUrl("https://htop.dev/")).toBe("https://htop.dev/");
    expect(safeHttpUrl("javascript:alert(1)")).toBeUndefined();
    expect(safeHttpUrl("ftp://x")).toBeUndefined();
    expect(safeHttpUrl("not a url")).toBeUndefined();
  });

  it("names unnamed repositories by their URL", () => {
    expect(
      repoLabel({ alias: "agama-0", name: "agama-0", url: "https://download.opensuse.org/tumbleweed/repo/oss/" }),
    ).toBe("download.opensuse.org/tumbleweed/repo/oss");
    expect(repoLabel({ alias: "a", name: "Main Repository", url: "https://x/" })).toBe("Main Repository");
  });

  it("joins hard-wrapped description lines into paragraphs", () => {
    expect(paragraphs("htop is an interactive\nviewer.\n\n  Second\n paragraph.\n")).toEqual([
      "htop is an interactive viewer.",
      "Second paragraph.",
    ]);
  });
});
