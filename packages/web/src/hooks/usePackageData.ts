// The daemon's data for the page (§8.2, §8.7, §8.8): status.json polling, manifest, the row model
// of the current generation (kept until the next one is ready), the product file and the detail
// shard cache.

import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
import type { DaemonStatus } from "@aps/shared";
import {
  DataNotFoundError,
  DetailCache,
  fetchDaemonStatus,
  fetchEstimate,
  fetchGeneration,
  fetchManifest,
  fetchProduct,
} from "../data/loader.ts";
import { buildRowModel } from "../model/rows.ts";
import { daemonStatusKey, softwareEventKey } from "./useAgama.ts";

/** Poll intervals (§8.7). */
export const POLL = {
  notReady: 1000,
  /** Stop the 1 s polling after this long; the safety poll continues. */
  notReadyMax: 120_000,
  safety: 30_000,
  /** status.json missing: the daemon may be starting. */
  missing: 5000,
  /**
   * After a software event of Agama, poll at the 1 s rate for this long even while status.json
   * still says "ready": the daemon notices a repository change only after Agama's quiet period,
   * when Agama sends no further events (§8.7).
   */
  afterEvent: 30_000,
  /**
   * Right after such an event, poll faster: a new installation set is published within a few
   * hundred ms of the end of the proposal, and the page should show it within 1 s (§9).
   */
  afterEventFast: 5000,
  fast: 250,
};

export function statusPollInterval(
  status: DaemonStatus | undefined,
  error: unknown,
  notReadySince: number | undefined,
  now: number,
  lastSoftwareEvent?: number,
): number {
  if (error instanceof DataNotFoundError) return POLL.missing;
  if (lastSoftwareEvent !== undefined && now - lastSoftwareEvent < POLL.afterEventFast) return POLL.fast;
  if (lastSoftwareEvent !== undefined && now - lastSoftwareEvent < POLL.afterEvent) return POLL.notReady;
  if (!status || status.state === "ready" || status.state === "error") return POLL.safety;
  if (notReadySince !== undefined && now - notReadySince > POLL.notReadyMax) return POLL.safety;
  return POLL.notReady;
}

export function usePackageData() {
  const client = useQueryClient();
  const notReadySince = useRef<number | undefined>(undefined);

  const status = useQuery({
    queryKey: daemonStatusKey,
    queryFn: fetchDaemonStatus,
    retry: false,
    refetchInterval: (q) =>
      statusPollInterval(
        q.state.data,
        q.state.error,
        notReadySince.current,
        Date.now(),
        client.getQueryData<number>(softwareEventKey),
      ),
  });
  const state = status.data?.state;
  useEffect(() => {
    if (state && state !== "ready" && state !== "error") notReadySince.current ??= Date.now();
    else notReadySince.current = undefined;
  }, [state]);

  const manifest = useQuery({
    queryKey: ["data", "manifest"],
    queryFn: fetchManifest,
    enabled: !!status.data?.generation,
    retry: false,
    refetchInterval: POLL.safety,
  });
  // status.json changed (new generation, product, state): the manifest may have changed too.
  useEffect(() => {
    if (status.data) void client.invalidateQueries({ queryKey: ["data", "manifest"] });
  }, [client, status.data]);

  const m = manifest.data;
  const model = useQuery({
    queryKey: ["data", "model", m?.generation],
    queryFn: async () => {
      const g = await fetchGeneration(m!);
      return buildRowModel(g.manifest, g.index, g.patterns);
    },
    enabled: !!m,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    // Keep showing the previous generation while the next one loads (§8.7).
    placeholderData: keepPreviousData,
  });
  const product = useQuery({
    queryKey: ["data", "product", m?.files.product],
    queryFn: () => fetchProduct(m!.files.product!),
    enabled: !!m?.files.product,
    staleTime: Infinity,
    retry: false,
    placeholderData: keepPreviousData,
  });

  // The installation set (§5.7, §8.7): fetched when status.json names a new one; the previous one
  // stays on screen until then.
  const estimateId = status.data?.estimateId;
  const estimate = useQuery({
    queryKey: ["data", "estimate", estimateId],
    queryFn: () => fetchEstimate(estimateId!),
    enabled: !!estimateId,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    placeholderData: keepPreviousData,
  });

  // A data file vanished while configuring: the daemon is replacing or restarting (§8.8).
  const dataError = manifest.error ?? model.error ?? product.error;
  useEffect(() => {
    if (dataError instanceof DataNotFoundError) void client.invalidateQueries({ queryKey: daemonStatusKey });
  }, [client, dataError]);

  const generation = model.data?.generation;
  const details = useMemo(
    () => (m && generation && m.generation === generation ? new DetailCache(m) : undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [generation],
  );

  return { status, manifest, model, product, details, estimate };
}

export type PackageData = ReturnType<typeof usePackageData>;
