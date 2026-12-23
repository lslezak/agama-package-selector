import { describe, expect, it } from "vitest";
import { paragraphs, repoLabel, formatSize, formatUsedSpace, safeHttpUrl } from "../src/format.ts";
import { format } from "../src/i18n.ts";
import { DEFAULT_VIEW, nextSort, parseViewState, serializeViewState, toSearchQuery } from "../src/model/view-state.ts";

describe("view state in location.hash", () => {
  it("round-trips through the hash", () => {
    const v = {
      ...DEFAULT_VIEW,
      text: "vim plugin",
      status: ["selected" as const],
      repos: ["oss"],
      pattern: "kde",
      labels: ["application" as const, "debug" as const],
      sort: "size-desc" as const,
      pkg: "vim",
    };
    expect(parseViewState(serializeViewState(v))).toEqual(v);
  });

  it("uses the defaults for an empty or broken hash", () => {
    expect(parseViewState("")).toEqual(DEFAULT_VIEW);
    expect(serializeViewState(DEFAULT_VIEW)).toBe("");
    expect(parseViewState("#status=bogus,install,selected&sort=repo&label=debug,x&hide=devel")).toMatchObject({
      status: ["selected"],
      sort: "relevance",
      labels: ["debug"],
    });
  });

  it("maps aliases to ids and drops unknown ones", () => {
    const q = toSearchQuery({ ...DEFAULT_VIEW, repos: ["oss", "gone"] }, (a) => (a === "oss" ? 3 : undefined));
    expect(q).toMatchObject({ repos: [3] });
  });

  it("cycles through both directions and the best match", () => {
    expect(nextSort("relevance", "vim", "name")).toBe("name-asc");
    expect(nextSort("name-asc", "vim", "name")).toBe("name-desc");
    expect(nextSort("name-desc", "vim", "name")).toBe("relevance");
    // Without a query the default is the name order already.
    expect(nextSort("relevance", "", "name")).toBe("name-desc");
    expect(nextSort("name-asc", "vim", "size")).toBe("size-desc");
    expect(nextSort("size-desc", "vim", "size")).toBe("size-asc");
    expect(nextSort("size-asc", "", "size")).toBe("relevance");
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
    expect(formatUsedSpace(6_542_619)).toBe("6.24 GiB");
    expect(formatUsedSpace(1024)).toBe("1.00 MiB");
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
