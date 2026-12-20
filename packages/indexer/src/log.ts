// Logging to stdout/stderr; systemd's journal adds timestamps and the unit name.

let debugEnabled = false;
let quiet = false;
// journald reads "<N>" syslog priority prefixes from services' stdout/stderr.
const journal = Boolean(process.env["JOURNAL_STREAM"]);
const p = (level: number) => (journal ? `<${level}>` : "");

export function setLogOptions(options: { debug?: boolean; quiet?: boolean }): void {
  debugEnabled = options.debug ?? debugEnabled;
  quiet = options.quiet ?? quiet;
}

const fmt = (args: unknown[]) =>
  args
    .map((a) => (typeof a === "string" ? a : a instanceof Error ? (a.stack ?? a.message) : JSON.stringify(a)))
    .join(" ");

export const log = {
  debug(...args: unknown[]): void {
    if (debugEnabled && !quiet) process.stdout.write(`${p(7)}debug: ${fmt(args)}\n`);
  },
  info(...args: unknown[]): void {
    if (!quiet) process.stdout.write(`${p(6)}${fmt(args)}\n`);
  },
  warn(...args: unknown[]): void {
    process.stderr.write(`${p(4)}warning: ${fmt(args)}\n`);
  },
  error(...args: unknown[]): void {
    process.stderr.write(`${p(3)}error: ${fmt(args)}\n`);
  },
};
