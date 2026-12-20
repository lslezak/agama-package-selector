// Applying the draft (SPECIFICATION.md §8.6): fresh config, merge, one PATCH, then wait until
// Agama has recomputed the software proposal.

import { ApiError, UnauthorizedError } from "../api/agama.ts";
import type { AgamaConfig, AgamaStatus } from "../api/agama.ts";
import { applyDraft, type Draft } from "./draft.ts";

/** How long to wait for the software proposal after the PATCH (§8.6 step 5). */
export const APPLY_TIMEOUT_MS = 60_000;

export type ApplyPhase = "saving" | "waiting";

export interface ApplyDeps {
  getStatus: () => Promise<AgamaStatus>;
  getConfig: () => Promise<AgamaConfig>;
  patchConfig: (update: AgamaConfig) => Promise<unknown>;
  /**
   * Starts listening for the end of the software proposal and returns a promise that resolves
   * with true when it has ended, or false after the timeout. Armed before the PATCH is sent.
   */
  armProposalWait: () => Promise<boolean>;
  onPhase?: (phase: ApplyPhase) => void;
}

export type ApplyErrorKind = "stage" | "server" | "network" | "auth";

export class ApplyError extends Error {
  readonly kind: ApplyErrorKind;
  readonly title?: string | undefined;
  readonly detail?: string | undefined;
  constructor(kind: ApplyErrorKind, message: string, title?: string, detail?: string) {
    super(message);
    this.kind = kind;
    this.title = title;
    this.detail = detail;
  }
}

export interface ApplyResult {
  /** The list sent to Agama. */
  packages: string[];
  /** Nothing to send: the config already matched the draft. */
  unchanged: boolean;
  /** Agama did not finish the proposal within APPLY_TIMEOUT_MS. */
  timedOut: boolean;
}

function wrap(e: unknown): never {
  if (e instanceof ApplyError) throw e;
  if (e instanceof UnauthorizedError) throw new ApplyError("auth", e.message);
  if (e instanceof ApiError) {
    if (e.status === 0) throw new ApplyError("network", e.message);
    throw new ApplyError("server", e.detail ?? e.title ?? e.message, e.title, e.detail);
  }
  throw e;
}

export async function applySelection(draft: Draft, deps: ApplyDeps): Promise<ApplyResult> {
  deps.onPhase?.("saving");
  try {
    // 1. Only while configuring (otherwise the page shows the installation notice).
    const status = await deps.getStatus();
    if (status.stage !== "configuring") {
      throw new ApplyError("stage", "The installation has already started; the selection cannot be changed anymore.");
    }
    // 2.–3. Merge into the current list, never into a cached one.
    const base = (await deps.getConfig()).software?.packages ?? [];
    const packages = applyDraft(base, draft);
    if (packages.length === base.length && packages.every((p, i) => p === base[i])) {
      return { packages, unchanged: true, timedOut: false };
    }
    // 4. One PATCH; arrays are replaced whole, other software settings stay.
    const finished = deps.armProposalWait();
    await deps.patchConfig({ software: { packages } });
    // 5. Wait for the new proposal.
    deps.onPhase?.("waiting");
    const done = await finished;
    return { packages, unchanged: false, timedOut: !done };
  } catch (e) {
    return wrap(e);
  }
}

/** The subset of Agama events the wait needs (see api/ws.ts). */
export interface ProposalEvent {
  type: string;
  scope?: string;
  task?: { name?: string };
  progress?: { scope?: string; step?: string };
}

/**
 * Resolves with true at the end of the software proposal (ProposalChanged{software} or
 * TaskFinished{software_config}, §8.6 step 5), or with false after `timeoutMs`. Reports the
 * progress steps of the software scope while waiting.
 */
export function waitForProposal(
  subscribe: (l: (e: ProposalEvent) => void) => () => void,
  timeoutMs = APPLY_TIMEOUT_MS,
  onStep?: (step: string) => void,
): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (v: boolean) => {
      off();
      clearTimeout(timer);
      resolve(v);
    };
    const off = subscribe((e) => {
      if (e.type === "ProgressChanged" && e.progress?.scope === "software" && e.progress.step)
        onStep?.(e.progress.step);
      if (
        (e.type === "TaskFinished" && e.task?.name === "software_config") ||
        (e.type === "ProposalChanged" && e.scope === "software")
      ) {
        done(true);
      }
    });
    const timer = setTimeout(() => done(false), timeoutMs);
  });
}
