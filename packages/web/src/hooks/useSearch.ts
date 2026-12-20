// Runs the view's query in the search worker (§8.4): 80 ms debounce for typing, stale results
// dropped, the previous result kept until the next one arrives.

import { useEffect, useMemo, useState } from "react";
import type { RowModel } from "../model/rows.ts";
import { toSearchQuery, type ViewState } from "../model/view-state.ts";
import { SearchClient } from "../search/client.ts";
import { buildSearchData } from "../search/data.ts";

export const SEARCH_DEBOUNCE_MS = 80;

export interface SearchState {
  rows: Uint32Array;
  total: number;
  /** Generation the rows belong to ("" before the first result). */
  generation: string;
  /** Query text the rows belong to. */
  text: string;
  /** A query is running or waiting for the debounce. */
  busy: boolean;
}

const EMPTY = new Uint32Array(0);

export function useSearch(
  model: RowModel | undefined,
  state: Uint8Array | undefined,
  view: ViewState,
  factory: () => SearchClient = SearchClient.create,
): SearchState {
  const [client, setClient] = useState<SearchClient>();
  const [loaded, setLoaded] = useState<{ client: SearchClient; generation: string }>();
  const [sentState, setSentState] = useState<Uint8Array>();
  const [result, setResult] = useState<SearchState>({ rows: EMPTY, total: 0, generation: "", text: "", busy: true });
  const [text, setText] = useState(view.text);

  // One worker per page, terminated on unmount (for example when the stage changes, §8.7).
  useEffect(() => {
    const c = factory();
    setClient(c);
    return () => {
      c.terminate();
      setClient(undefined);
    };
  }, [factory]);

  // A new generation: send its columns once (structured clone).
  useEffect(() => {
    if (!client || !model || !state) return;
    let cancelled = false;
    void client.init(model.generation, buildSearchData(model), state).then(() => {
      if (cancelled) return;
      setSentState(state);
      setLoaded({ client, generation: model.generation });
    });
    return () => {
      cancelled = true;
    };
    // A state change alone must not resend the generation; it is sent below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, model]);

  const ready = !!client && !!model && loaded?.client === client && loaded.generation === model.generation;

  // A state change (selection, product, patterns) only sends the small state array.
  useEffect(() => {
    if (ready && state && state !== sentState) {
      client.setState(state);
      setSentState(state);
    }
  }, [ready, client, state, sentState]);

  // Debounce typing.
  useEffect(() => {
    if (view.text === text) return;
    const t = setTimeout(() => setText(view.text), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [view.text, text]);

  const { status, repos, archs, pattern, hide, sort } = view;
  const query = useMemo(() => {
    if (!model) return undefined;
    const repoIds = new Map(model.repos.map((r) => [r.alias, r.id]));
    return toSearchQuery(
      { text, status, repos, archs, pattern, hide, sort },
      (a) => repoIds.get(a),
      (a) => model.index.archs.indexOf(a),
    );
  }, [model, text, status, repos, archs, pattern, hide, sort]);

  useEffect(() => {
    if (!ready || !query || sentState !== state) return;
    let cancelled = false;
    setResult((r) => (r.busy ? r : { ...r, busy: true }));
    void client.query(query).then((r) => {
      if (r && !cancelled)
        setResult({ rows: r.rows, total: r.total, generation: r.generation, text: query.text, busy: false });
    });
    return () => {
      cancelled = true;
    };
  }, [ready, client, query, sentState, state]);

  const typing = view.text !== text;
  return typing && !result.busy ? { ...result, busy: true } : result;
}
