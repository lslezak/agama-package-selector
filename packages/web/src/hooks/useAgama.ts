// Agama state for the page: REST queries kept fresh by WebSocket events (§8.2, §8.7, §8.8).

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { getConfig, getProposal, getStatus, getSystem } from "../api/agama.ts";
import { EventSocket, eventScope, type AgamaEvent, type ConnectionState } from "../api/ws.ts";

export const agamaKeys = {
  status: ["agama", "status"] as const,
  config: ["agama", "config"] as const,
  proposal: ["agama", "proposal"] as const,
  system: ["agama", "system"] as const,
};

/** Query key of the daemon's status.json; Agama events that may change the data refetch it. */
export const daemonStatusKey = ["data", "status"] as const;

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
      return scope === "software" || scope === "product" ? [agamaKeys.system, daemonStatusKey] : [];
    case "ProgressFinished":
      return scope === "software" ? [daemonStatusKey] : [];
    default:
      return [];
  }
}

export function useAgama() {
  const client = useQueryClient();
  const [connection, setConnection] = useState<ConnectionState>("connecting");

  useEffect(() => {
    const socket = new EventSocket();
    const offEvent = socket.onEvent((e) => {
      if (e.type === "StageChanged" && typeof e.stage === "string") {
        // Apply at once: leaving "configuring" must stop everything immediately (§8.7).
        client.setQueryData(agamaKeys.status, (old: { stage: string } | undefined) =>
          old ? { ...old, stage: e.stage } : old,
        );
      }
      for (const key of keysForEvent(e)) void client.invalidateQueries({ queryKey: key });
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
  }, [client]);

  const status = useQuery({ queryKey: agamaKeys.status, queryFn: getStatus, refetchInterval: 30_000 });
  const config = useQuery({ queryKey: agamaKeys.config, queryFn: getConfig });
  const proposal = useQuery({ queryKey: agamaKeys.proposal, queryFn: getProposal });
  const system = useQuery({ queryKey: agamaKeys.system, queryFn: getSystem });
  return { connection, status, config, proposal, system };
}

export type AgamaState = ReturnType<typeof useAgama>;
