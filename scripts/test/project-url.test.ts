// The addresses of the project, which must also be right in forks (§7.4, §8.5).

import { describe, expect, it } from "vitest";
import { pagesUrl, projectUrl, webUrl } from "../lib/project-url.mjs";

describe("webUrl", () => {
  it.each([
    ["git@github.com:me/fork.git", "https://github.com/me/fork"],
    ["https://github.com/me/fork.git", "https://github.com/me/fork"],
    ["https://github.com/me/fork/", "https://github.com/me/fork"],
    ["ssh://git@git.example.com:2222/group/sub/fork.git", "https://git.example.com/group/sub/fork"],
    // No credentials in the page.
    ["https://me:secret-token@github.com/me/fork.git", "https://github.com/me/fork"],
    ["/srv/git/fork.git", undefined],
    ["../fork", undefined],
    ["", undefined],
  ])("%s", (remote, url) => {
    expect(webUrl(remote)).toBe(url);
  });
});

describe("projectUrl", () => {
  const origin = () => "git@github.com:me/fork.git";

  it("prefers the repository of the GitHub workflow", () => {
    expect(projectUrl({ GITHUB_REPOSITORY: "you/fork", GITHUB_SERVER_URL: "https://github.com" }, origin)).toBe(
      "https://github.com/you/fork",
    );
  });

  it("uses the git remote, or the original project without one", () => {
    expect(projectUrl({}, origin)).toBe("https://github.com/me/fork");
    expect(projectUrl({}, () => "")).toBe("https://github.com/lslezak/agama-package-selector");
  });
});

describe("pagesUrl", () => {
  it.each([
    ["https://github.com/lslezak/agama-package-selector", "https://lslezak.github.io/agama-package-selector/"],
    ["https://github.com/Me/My-Fork", "https://me.github.io/My-Fork/"],
    ["https://github.com/Me/me.github.io", "https://me.github.io/"],
    ["https://git.example.com/me/fork", undefined],
  ])("%s", (repo, url) => {
    expect(pagesUrl(repo)).toBe(url);
  });
});
