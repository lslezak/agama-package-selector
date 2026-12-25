// Everything the gateway knows about the package selector and about Agama (SPECIFICATION.md §6a.4).

import { API_URL } from "@aps/shared";

export interface Config {
  /** Where Agama's web server listens (deploy/gateway-setup.sh moves it there). */
  agama: { host: string; port: number };
  /** Requests below this path go to `apiSocket`, after a login check. It ends with a slash. */
  apiPrefix: string;
  /** The unix socket of the package selector's daemon (§6.9). */
  apiSocket: string;
  /** Added to Agama's page before </head>, if `scriptFile` exists (§6.6). */
  scriptTag: string;
  scriptFile: string;
  /** Agama's certificate, which the gateway uses too. */
  cert: string;
  key: string;
  /** How long a refused connection to Agama is tried again, in milliseconds. */
  retryMs: number;
}

const DEFAULTS: Config = {
  agama: { host: "127.0.0.1", port: 9180 },
  apiPrefix: API_URL,
  apiSocket: "/run/agama-package-selector/api.sock",
  scriptTag: '<!-- agama-package-selector --><script defer src="packages/ui-extension.js"></script>',
  scriptFile: "/usr/share/agama/web_ui/packages/ui-extension.js",
  cert: "/etc/agama.d/ssl/cert.pem",
  key: "/etc/agama.d/ssl/key.pem",
  retryMs: 3000,
};

/** The tests of the bundle run it with another port and other files. */
export const CONFIG: Config = {
  ...DEFAULTS,
  ...(JSON.parse(process.env["APS_TEST_GATEWAY_CONFIG"] ?? "{}") as Partial<Config>),
};
