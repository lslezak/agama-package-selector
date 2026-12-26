// Agama's software background jobs (SPECIFICATION.md §8.5): the tasks and progresses of
// GET /api/status, kept up to date by the WebSocket events.

import type { AgamaStatus } from "../api/agama.ts";
import { eventScope, type AgamaEvent } from "../api/ws.ts";

const SCOPE = "software";

/** The status after an event; the same object when the event does not change it. */
export function statusAfterEvent(status: AgamaStatus, e: AgamaEvent): AgamaStatus {
  switch (e.type) {
    case "StageChanged":
      return typeof e.stage === "string" ? { ...status, stage: e.stage } : status;
    case "ProgressChanged": {
      const progress = e.progress as AgamaStatus["progresses"][number] | undefined;
      if (!progress) return status;
      return { ...status, progresses: [...status.progresses.filter((p) => p.scope !== progress.scope), progress] };
    }
    case "ProgressFinished":
      return { ...status, progresses: status.progresses.filter((p) => p.scope !== eventScope(e)) };
    case "TaskAdded":
    case "TaskStarted":
    case "TaskFinished": {
      const task = e.task as AgamaStatus["tasks"][number] | undefined;
      if (!task) return status;
      const others = status.tasks.filter((t) => t.id !== task.id);
      return { ...status, tasks: e.type === "TaskFinished" ? others : [...others, task] };
    }
    default:
      return status;
  }
}

/**
 * The running or queued software job with its current step, if known. The same rule as in Agama
 * (`is_software_available`): any progress or task of the software scope.
 */
export function softwareJob(status: AgamaStatus | undefined): { step?: string | undefined } | undefined {
  const progress = status?.progresses.find((p) => p.scope === SCOPE);
  if (progress) return { step: progress.step || undefined };
  return status?.tasks.some((t) => t.scope === SCOPE) ? {} : undefined;
}
