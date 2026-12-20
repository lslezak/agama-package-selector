// The selection draft and applying it (SPECIFICATION.md §8.6).

import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getConfig, getStatus, patchConfig } from "../api/agama.ts";
import { applySelection, ApplyError, waitForProposal, type ApplyPhase, type ApplyResult } from "../model/apply.ts";
import { loadDraft, rebase, saveDraft, toggle, undo, EMPTY_DRAFT, type Draft } from "../model/draft.ts";
import { agamaKeys, type AgamaState } from "./useAgama.ts";

const NO_NAMES: string[] = [];

export interface ApplyState {
  phase: "idle" | ApplyPhase;
  /** Current step of Agama's software progress while waiting. */
  step?: string | undefined;
  error?: ApplyError | undefined;
  /** Result of the last successful apply (for the toast). */
  result?: ApplyResult | undefined;
}

export function useSelection(agama: AgamaState) {
  const client = useQueryClient();
  const configData = agama.config.data;
  const applied = configData?.software?.packages ?? NO_NAMES;
  const appliedSet = useMemo(() => new Set(applied), [applied]);

  const [draft, setDraftState] = useState<Draft>(loadDraft);
  const draftRef = useRef(draft);
  const setDraft = useCallback((update: (d: Draft) => Draft) => {
    setDraftState((old) => {
      const next = update(old);
      if (next !== old) saveDraft(next);
      draftRef.current = next;
      return next;
    });
  }, []);

  // Someone else changed the config (another tab, a profile): drop satisfied entries (§8.6).
  useEffect(() => {
    if (configData) setDraft((d) => rebase(d, configData.software?.packages ?? []));
  }, [configData, setDraft]);

  const appliedRef = useRef(appliedSet);
  appliedRef.current = appliedSet;
  // Stable callbacks: the memoized table rows do not re-render when the draft changes.
  const toggleName = useCallback((name: string) => setDraft((d) => toggle(d, name, appliedRef.current)), [setDraft]);
  const undoName = useCallback((name: string) => setDraft((d) => undo(d, name)), [setDraft]);
  const discard = useCallback(() => setDraft(() => EMPTY_DRAFT), [setDraft]);

  const [apply, setApply] = useState<ApplyState>({ phase: "idle" });
  const subscribe = agama.subscribe;
  const run = useCallback(async () => {
    setApply({ phase: "saving" });
    try {
      const result = await applySelection(draftRef.current, {
        getStatus,
        getConfig,
        patchConfig,
        armProposalWait: () => waitForProposal(subscribe, undefined, (step) => setApply((a) => ({ ...a, step }))),
        onPhase: (phase) => setApply((a) => ({ ...a, phase })),
      });
      setDraft((d) => rebase(d, result.packages));
      await Promise.all(
        [agamaKeys.config, agamaKeys.proposal, agamaKeys.issues].map((queryKey) =>
          client.invalidateQueries({ queryKey }),
        ),
      );
      setApply({ phase: "idle", result });
    } catch (e) {
      const error = e instanceof ApplyError ? e : new ApplyError("server", e instanceof Error ? e.message : String(e));
      // The draft is kept (§8.6); a stage change is picked up by the status query.
      if (error.kind === "stage") void client.invalidateQueries({ queryKey: agamaKeys.status });
      // The session expired: back to the login page; the draft stays in sessionStorage (§8.8).
      if (error.kind === "auth") client.setQueryData(agamaKeys.auth, false);
      setApply({ phase: "idle", error });
    }
  }, [client, subscribe, setDraft]);

  const dismiss = useCallback(() => setApply((a) => ({ phase: a.phase })), []);

  return { draft, applied, appliedSet, toggleName, undoName, discard, apply, run, dismiss };
}

export type Selection = ReturnType<typeof useSelection>;
