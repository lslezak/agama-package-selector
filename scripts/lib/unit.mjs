// The daemon's systemd settings (SPECIFICATION.md §6.1) live in one place,
// deploy/agama-package-selector.service. The bootstrap script (§7.1) and the development
// deployment (§7.3) start the same [Service] settings as a transient unit with systemd-run.

import { readFileSync } from "node:fs";

export const UNIT_NAME = "agama-package-selector";
export const GATEWAY_UNIT = `${UNIT_NAME}-gateway.service`;

/** What is installed in /usr/lib/agama-package-selector/ besides the unit files. */
export const PROGRAMS = [
  "packages/indexer/dist/indexer.mjs",
  "packages/gateway/dist/gateway.mjs",
  "deploy/boot-options.sh",
  "deploy/gateway-setup.sh",
];
export const UNIT_FILE = new URL("../../deploy/agama-package-selector.service", import.meta.url);

/** The [Service] section as [key, value] pairs, in file order. */
export function serviceSettings(text = readFileSync(UNIT_FILE, "utf8")) {
  const settings = [];
  let section = "";
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    const header = /^\[(.+)\]$/.exec(line);
    if (header) {
      section = header[1];
      continue;
    }
    const eq = line.indexOf("=");
    if (section === "Service" && eq > 0) settings.push([line.slice(0, eq), line.slice(eq + 1)]);
  }
  return settings;
}

const shellQuote = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/**
 * `systemd-run` arguments for the unit, with `extraArgs` appended to the daemon's command line.
 * Returned as one shell-quoted string.
 */
export function systemdRunCommand(extraArgs = [], text) {
  const settings = serviceSettings(text);
  const exec = settings.find(([k]) => k === "ExecStart")?.[1];
  if (!exec) throw new Error("the unit file has no ExecStart");
  const props = settings.filter(([k]) => k !== "ExecStart").map(([k, v]) => `-p ${shellQuote(`${k}=${v}`)}`);
  return ["systemd-run", `--unit=${UNIT_NAME}`, "--collect", ...props, exec, ...extraArgs.map(shellQuote)].join(" ");
}
