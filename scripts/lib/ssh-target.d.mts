export interface SshTargetOptions {
  /** Names of the boolean options, without the dashes. */
  flags?: string[];
  allowPositionals?: boolean;
  env?: Record<string, string | undefined>;
}
export interface SshTarget {
  host: string;
  port: number | undefined;
  sshArgs: string[];
  flags: Set<string>;
  positionals: string[];
}
export function parseSshTarget(args: string[], options?: SshTargetOptions): SshTarget;
export function sshTargetOrExit(usage: string, options?: SshTargetOptions): SshTarget;
