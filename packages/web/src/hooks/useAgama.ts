// Agama state for the page: REST queries kept fresh by WebSocket events (§8.2, §8.7, §8.8).

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { getConfig, getIssues, getProposal, getStatus, getSystem, type AgamaStatus } from "../api/agama.ts";
import { EventSocket, eventScope, type AgamaEvent, type ConnectionState } from "../api/ws.ts";
import { softwareJob, statusAfterEvent } from "../model/software-job.ts";

const STATUS_POLL_MS = 30_000;
/** While a software job runs: a missed event must not keep the page locked for long. */
const STATUS_POLL_BUSY_MS = 2000;

export const agamaKeys = {
  status: ["agama", "status"] as const,
  config: ["agama", "config"] as const,
  proposal: ["agama", "proposal"] as const,
  system: ["agama", "system"] as const,
  issues: ["agama", "issues"] as const,
  auth: ["auth"] as const,
};

/** Query key of the daemon's status.json; Agama events that may change the data refetch it. */
export const daemonStatusKey = ["data", "status"] as const;
/** Time of the last Agama event that may precede a new generation (see statusPollInterval). */
export const softwareEventKey = ["data", "software-event"] as const;

/** Which queries an event makes stale. */
export function keysForEvent(e: AgamaEvent): (readonly string[])[] {
  const scope = eventScope(e);
  switch (e.type) {
    case "StageChanged":
      return [agamaKeys.status];
    case "ConfigChanged":
      return scope === "software" || scope === "product" ? [agamaKeys.config] : [];
    case "ProposalChanged":
      return scope === "software" ? [agamaKeys.proposal, daemonStatusKey] : [];
    case "SystemChanged":
      // l10n: the UI language changed (§12a).
      if (scope === "l10n") return [agamaKeys.system];
      return scope === "software" || scope === "product" ? [agamaKeys.system, daemonStatusKey] : [];
    case "ProgressFinished":
      return scope === "software" ? [agamaKeys.status, daemonStatusKey] : [];
    case "TaskFinished":
      return scope === "software" ? [agamaKeys.status] : [];
    case "IssuesChanged":
      return [agamaKeys.issues];
    default:
      return [];
  }
}

export function useAgama() {
  const client = useQueryClient();
  const [connection, setConnection] = useState<ConnectionState>("connecting");
  const [socket] = useState(() => new EventSocket());

  useEffect(() => {
    const offEvent = socket.onEvent((e) => {
      // Apply at once: leaving "configuring" must stop everything immediately (§8.7), and a
      // software job locks the list (§8.5).
      client.setQueryData(agamaKeys.status, (old: AgamaStatus | undefined) => old && statusAfterEvent(old, e));
      for (const key of keysForEvent(e)) {
        void client.invalidateQueries({ queryKey: key });
        if (key === daemonStatusKey) client.setQueryData(softwareEventKey, Date.now());
      }
    });
    const offState = socket.onState((s, reconnected) => {
      setConnection(s);
      // After a lost connection, refetch everything (§8.8).
      if (s === "open" && reconnected) void client.invalidateQueries();
    });
    socket.start();
    return () => {
      offEvent();
      offState();
      socket.close();
    };
  }, [client, socket]);

  const status = useQuery({
    queryKey: agamaKeys.status,
    queryFn: getStatus,
    refetchInterval: ({ state: { data } }) =>
      data?.stage === "configuring" && softwareJob(data) ? STATUS_POLL_BUSY_MS : STATUS_POLL_MS,
  });
  const config = useQuery({ queryKey: agamaKeys.config, queryFn: getConfig });
  const proposal = useQuery({ queryKey: agamaKeys.proposal, queryFn: getProposal });
  const system = useQuery({ queryKey: agamaKeys.system, queryFn: getSystem });
  const issues = useQuery({ queryKey: agamaKeys.issues, queryFn: getIssues });
  /** Subscribe to Agama events; returns the unsubscribe function. */
  const subscribe = useCallback((l: (e: AgamaEvent) => void) => socket.onEvent(l), [socket]);
  return { connection, status, config, proposal, system, issues, subscribe };
}

export type AgamaState = ReturnType<typeof useAgama>;
