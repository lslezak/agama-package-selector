// The view state lives in location.hash (§8.1).

import { useCallback, useEffect, useState } from "react";
import { parseViewState, serializeViewState, type ViewState } from "../model/view-state.ts";

export function useViewState(): [ViewState, (update: Partial<ViewState>) => void] {
  const [view, setView] = useState(() => parseViewState(location.hash));
  useEffect(() => {
    const onHash = () => setView(parseViewState(location.hash));
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const update = useCallback((u: Partial<ViewState>) => {
    setView((old) => {
      const next = { ...old, ...u };
      const hash = serializeViewState(next);
      // replaceState: typing a query must not fill the history.
      history.replaceState(null, "", hash || location.pathname + location.search);
      return next;
    });
  }, []);
  return [view, update];
}
