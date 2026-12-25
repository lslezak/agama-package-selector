// Logging to stdout/stderr; systemd's journal adds timestamps and the unit name. Headers, bodies
// and query strings must never be logged: they contain passwords and tokens (§6a.3).

// journald reads "<N>" syslog priority prefixes from services' stdout/stderr.
const journal = Boolean(process.env["JOURNAL_STREAM"]);
const p = (level: number) => (journal ? `<${level}>` : "");

export const log = {
  info: (text: string) => void process.stdout.write(`${p(6)}${text}\n`),
  warn: (text: string) => void process.stderr.write(`${p(4)}warning: ${text}\n`),
  error: (text: string) => void process.stderr.write(`${p(3)}error: ${text}\n`),
};
