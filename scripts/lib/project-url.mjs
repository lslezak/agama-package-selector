// The addresses of the project, found out at build time, so that the page and the release files of
// a fork point to the fork (SPECIFICATION.md §7.4, §8.5).

import { execFileSync } from "node:child_process";

/** Used when neither the environment nor git knows the repository, e.g. in a source archive. */
const DEFAULT_URL = "https://github.com/lslezak/agama-package-selector";

/** The web page of a git remote: "git@github.com:me/repo.git" → "https://github.com/me/repo". */
export function webUrl(remote) {
  const m =
    /^(?:https?|ssh|git):\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/(.+)$/.exec(remote) ??
    /^(?:[^@/]+@)?([^/:]+):(.+)$/.exec(remote);
  if (!m) return undefined;
  const repo = m[2].replace(/^\/+|\/+$/g, "").replace(/\.git$/, "");
  return `https://${m[1]}/${repo}`;
}

function originRemote() {
  try {
    return execFileSync("git", ["remote", "get-url", "origin"], {
      cwd: import.meta.dirname,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return ""; // no git, no repository or no such remote
  }
}

/** The repository of the GitHub workflow, else the git remote "origin", else the original project. */
export function projectUrl(env = process.env, origin = originRemote) {
  if (env.GITHUB_REPOSITORY) return `${env.GITHUB_SERVER_URL ?? "https://github.com"}/${env.GITHUB_REPOSITORY}`;
  return webUrl(origin()) ?? DEFAULT_URL;
}

/**
 * The GitHub Pages site of a GitHub repository: the files of the latest release under short names,
 * for typing at the boot prompt (§7.4). Undefined for other servers.
 */
export function pagesUrl(repoUrl) {
  const m = /^https:\/\/github\.com\/([^/]+)\/([^/]+)$/.exec(repoUrl);
  if (!m) return undefined;
  const host = `${m[1].toLowerCase()}.github.io`;
  // The repository named like the host is the owner's main site.
  return m[2].toLowerCase() === host ? `https://${host}/` : `https://${host}/${m[2]}/`;
}
