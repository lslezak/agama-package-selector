// Command line options (SPECIFICATION.md §6.1).

import { rpmArch } from "./arch.ts";
import { DEFAULT_PRODUCTS_DIR } from "./product.ts";

export interface Options {
  root: string;
  arch: string;
  out: string;
  webUi: string;
  agamaUrl: string;
  tokenFile: string;
  testcaseDir: string;
  cmdlineFile: string;
  productsDir: string;
  /** Safety poll interval in milliseconds (§6.2, layer 3). */
  pollInterval: number;
  noEstimate: boolean;
  noUiExtension: boolean;
  removeUiExtension: boolean;
  removeBootstrapEntry?: string;
  once: boolean;
  debug: boolean;
  version: boolean;
  help: boolean;
}

export const DEFAULTS: Options = {
  root: "/run/agama/zypp",
  arch: rpmArch(),
  out: "/run/agama-package-selector/data",
  webUi: "/usr/share/agama/web_ui",
  agamaUrl: "http://localhost",
  tokenFile: "/run/agama/token",
  testcaseDir: "/run/agama/testcase",
  cmdlineFile: "/run/agama/cmdline.d/agama.conf",
  productsDir: DEFAULT_PRODUCTS_DIR,
  pollInterval: 60_000,
  noEstimate: false,
  noUiExtension: false,
  removeUiExtension: false,
  once: false,
  debug: false,
  version: false,
  help: false,
};

const VALUE_FLAGS: Record<string, keyof Options> = {
  "--root": "root",
  "--arch": "arch",
  "--out": "out",
  "--web-ui": "webUi",
  "--agama-url": "agamaUrl",
  "--token-file": "tokenFile",
  "--testcase-dir": "testcaseDir",
  "--cmdline-file": "cmdlineFile",
  "--products-dir": "productsDir",
  "--poll-interval": "pollInterval",
  "--remove-bootstrap-entry": "removeBootstrapEntry",
};

const BOOLEAN_FLAGS: Record<string, keyof Options> = {
  "--no-estimate": "noEstimate",
  "--no-ui-extension": "noUiExtension",
  "--remove-ui-extension": "removeUiExtension",
  "--once": "once",
  "--debug": "debug",
  "--version": "version",
  "--help": "help",
  "-h": "help",
};

export class UsageError extends Error {}

export function parseArgs(argv: string[]): Options {
  const opts: Options = { ...DEFAULTS };
  const set = opts as unknown as Record<string, unknown>;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const eq = arg.indexOf("=");
    const flag = eq > 0 ? arg.slice(0, eq) : arg;
    const bool = BOOLEAN_FLAGS[flag];
    if (bool) {
      if (eq > 0) throw new UsageError(`${flag} takes no value`);
      set[bool] = true;
      continue;
    }
    const key = VALUE_FLAGS[flag];
    if (!key) throw new UsageError(`unknown option: ${arg}`);
    let value: string | undefined;
    if (eq > 0) value = arg.slice(eq + 1);
    else value = argv[++i];
    if (value === undefined || value === "") throw new UsageError(`${flag} needs a value`);
    if (key === "pollInterval") {
      const seconds = Number(value);
      if (!(seconds > 0)) throw new UsageError(`${flag}: not a positive number of seconds: ${value}`);
      opts.pollInterval = seconds * 1000;
    } else {
      set[key] = value;
    }
  }
  return opts;
}

export const USAGE = `Usage: indexer.mjs [options]

Publishes the package data for the Agama package selector (see SPECIFICATION.md §6).

  --root <dir>            libzypp root to read (${DEFAULTS.root})
  --arch <arch>           system architecture for the arch filter (${DEFAULTS.arch})
  --out <dir>             output directory (${DEFAULTS.out})
  --web-ui <dir>          Agama's static directory (${DEFAULTS.webUi})
  --agama-url <url>       Agama API base URL (${DEFAULTS.agamaUrl})
  --token-file <file>     API token (${DEFAULTS.tokenFile})
  --products-dir <dir>    Agama product definitions (${DEFAULTS.productsDir})
  --testcase-dir <dir>    solver testcase directory (${DEFAULTS.testcaseDir})
  --cmdline-file <file>   boot options as Agama sees them (${DEFAULTS.cmdlineFile})
  --poll-interval <s>     safety poll interval in seconds (60)
  --no-estimate           do not publish an installation set
  --no-ui-extension       do not patch index.html
  --remove-ui-extension   restore index.html, then exit
  --remove-bootstrap-entry=<name>
                          remove that pre-script from the Agama config
  --once                  index once and exit; no Agama connection
  --debug                 verbose logging
  --version               print the version and exit
`;
