// The command line of the scripts that work on a test VM over SSH (§7.3, §14):
//
//   --host <host> [--port <SSH port>], or AGAMA_HOST and AGAMA_SSH_PORT in the environment

import { parseArgs } from "node:util";

/**
 * Parses the arguments; throws an Error with a readable message when they are wrong.
 * Without a port, ssh takes the one of its own configuration (22 by default).
 */
export function parseSshTarget(args, { flags = [], allowPositionals = false, env = process.env } = {}) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals,
    options: {
      host: { type: "string" },
      port: { type: "string" },
      ...Object.fromEntries(flags.map((name) => [name, { type: "boolean" }])),
    },
  });
  const host = values.host || env.AGAMA_HOST;
  if (!host) throw new Error("the host is missing");
  const port = values.port ?? (env.AGAMA_SSH_PORT || undefined);
  if (port !== undefined && !(/^\d+$/.test(port) && Number(port) >= 1 && Number(port) <= 65535))
    throw new Error(`invalid port "${port}"`);
  return {
    host,
    port: port === undefined ? undefined : Number(port),
    /** Arguments of ssh, up to the remote command. */
    sshArgs: ["-o", "StrictHostKeyChecking=accept-new", ...(port ? ["-p", port] : []), `root@${host}`],
    flags: new Set(flags.filter((name) => values[name])),
    positionals,
  };
}

/** Like parseSshTarget() for the arguments of this process, but prints the usage and exits on an error. */
export function sshTargetOrExit(usage, options) {
  try {
    return parseSshTarget(process.argv.slice(2), options);
  } catch (e) {
    console.error(`${e.message}\nusage: ${usage}`);
    process.exit(2);
  }
}
