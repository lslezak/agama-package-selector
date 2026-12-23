// Selection draft and apply flow (§8.6).

import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, UnauthorizedError, type AgamaConfig } from "../src/api/agama.ts";
import { applySelection, ApplyError, waitForProposal, type ApplyDeps, type ProposalEvent } from "../src/model/apply.ts";
import {
  applyDraft,
  changeCount,
  EMPTY_DRAFT,
  isEmpty,
  isSelected,
  loadDraft,
  rebase,
  saveDraft,
  toggle,
  undo,
  type Draft,
} from "../src/model/draft.ts";

const set = (...names: string[]) => new Set(names);

describe("draft", () => {
  it("adds, removes and undoes", () => {
    const applied = set("vim");
    let d = toggle(EMPTY_DRAFT, "htop", applied);
    expect(d).toEqual({ add: ["htop"], remove: [] });
    d = toggle(d, "vim", applied);
    expect(d).toEqual({ add: ["htop"], remove: ["vim"] });
    d = toggle(d, "bash", applied);
    expect(d.add).toEqual(["bash", "htop"]);
    expect(toggle(d, "Mesa", applied).add).toEqual(["bash", "htop", "Mesa"]);
    expect(changeCount(d)).toBe(3);
    expect(isSelected("htop", applied, d)).toBe(true);
    expect(isSelected("vim", applied, d)).toBe(false);
    // Toggling again undoes the pending change.
    d = toggle(d, "vim", applied);
    expect(d.remove).toEqual([]);
    d = undo(undo(d, "htop"), "bash");
    expect(isEmpty(d)).toBe(true);
  });

  it("rebases on a changed config", () => {
    const d: Draft = { add: ["htop", "mc"], remove: ["vim", "nano"] };
    // Someone else added htop and removed nano.
    expect(rebase(d, ["vim", "htop"])).toEqual({ add: ["mc"], remove: ["vim"] });
    // Nothing satisfied: the same object (no re-render, no storage write).
    expect(rebase(d, ["vim", "nano"])).toBe(d);
  });

  it("merges into the base without touching other entries", () => {
    const base = ["zsh", "pattern:foo", "unknown-name", "vim"];
    expect(applyDraft(base, { add: ["htop", "vim", "bash"], remove: ["unknown-name"] })).toEqual([
      "zsh",
      "pattern:foo",
      "vim",
      "bash",
      "htop",
    ]);
  });

  it("is stored in sessionStorage and ignores garbage", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    } as Storage;
    saveDraft({ add: ["htop"], remove: [] }, storage);
    expect(loadDraft(storage)).toEqual({ add: ["htop"], remove: [] });
    saveDraft(EMPTY_DRAFT, storage);
    expect(store.size).toBe(0);
    store.set("aps-draft", "{not json");
    expect(loadDraft(storage)).toEqual(EMPTY_DRAFT);
    store.set("aps-draft", JSON.stringify({ add: ["b", 3, "a", "a"], remove: "x" }));
    expect(loadDraft(storage)).toEqual({ add: ["a", "b"], remove: [] });
  });
});

function deps(over: Partial<ApplyDeps> = {}, packages = ["vim"]) {
  const calls: string[] = [];
  const d: ApplyDeps & { calls: string[]; patched?: AgamaConfig } = {
    calls,
    getStatus: () => (calls.push("status"), Promise.resolve({ stage: "configuring", tasks: [], progresses: [] })),
    getConfig: () => (calls.push("config"), Promise.resolve({ software: { packages } })),
    patchConfig: (update) => {
      calls.push("patch");
      d.patched = update;
      return Promise.resolve(null);
    },
    armProposalWait: () => (calls.push("arm"), Promise.resolve(true)),
    ...over,
  };
  return d;
}

describe("applySelection", () => {
  it("sends one PATCH with the merged list after arming the wait", async () => {
    const d = deps();
    const phases: string[] = [];
    const r = await applySelection({ add: ["htop"], remove: [] }, { ...d, onPhase: (p) => phases.push(p) });
    expect(r).toEqual({ packages: ["vim", "htop"], unchanged: false, timedOut: false });
    expect(d.calls).toEqual(["status", "config", "arm", "patch"]);
    expect(d.patched).toEqual({ software: { packages: ["vim", "htop"] } });
    expect(phases).toEqual(["saving", "waiting"]);
  });

  it("skips the PATCH when the config already matches", async () => {
    const d = deps();
    const r = await applySelection({ add: ["vim"], remove: ["nano"] }, d);
    expect(r.unchanged).toBe(true);
    expect(d.calls).not.toContain("patch");
  });

  it("refuses outside configuring", async () => {
    const d = deps({ getStatus: () => Promise.resolve({ stage: "installing", tasks: [], progresses: [] }) });
    await expect(applySelection({ add: ["htop"], remove: [] }, d)).rejects.toMatchObject({ kind: "stage" });
    expect(d.calls).not.toContain("patch");
  });

  it("classifies errors", async () => {
    const draft = { add: ["htop"], remove: [] };
    const fail = (e: Error) => deps({ patchConfig: () => Promise.reject(e) });
    await expect(applySelection(draft, fail(new ApiError("offline", 0)))).rejects.toMatchObject({ kind: "network" });
    const server = applySelection(draft, fail(new ApiError("x", 422, "Invalid config", "packages: bad")));
    await expect(server).rejects.toBeInstanceOf(ApplyError);
    await expect(server).rejects.toMatchObject({ kind: "server", title: "Invalid config", detail: "packages: bad" });
    await expect(applySelection(draft, fail(new UnauthorizedError("u", 401)))).rejects.toMatchObject({
      kind: "auth",
    });
  });

  it("reports a timeout of the proposal", async () => {
    const r = await applySelection(
      { add: ["htop"], remove: [] },
      deps({ armProposalWait: () => Promise.resolve(false) }),
    );
    expect(r.timedOut).toBe(true);
  });
});

describe("waitForProposal", () => {
  afterEach(() => vi.useRealTimers());

  function bus() {
    const listeners = new Set<(e: ProposalEvent) => void>();
    return {
      subscribe: (l: (e: ProposalEvent) => void) => (listeners.add(l), () => void listeners.delete(l)),
      emit: (e: ProposalEvent) => listeners.forEach((l) => l(e)),
      get size() {
        return listeners.size;
      },
    };
  }

  it("ends on TaskFinished{software_config} and reports progress steps", async () => {
    const b = bus();
    const steps: string[] = [];
    const p = waitForProposal(b.subscribe, 1000, (s) => steps.push(s));
    b.emit({ type: "ProgressChanged", progress: { scope: "storage", step: "ignored" } });
    b.emit({ type: "ProgressChanged", progress: { scope: "software", step: "Solving" } });
    b.emit({ type: "TaskFinished", task: { name: "storage_config" } });
    b.emit({ type: "TaskFinished", task: { name: "software_config" } });
    expect(await p).toBe(true);
    expect(steps).toEqual(["Solving"]);
    expect(b.size).toBe(0);
  });

  it("ends on ProposalChanged{software}", async () => {
    const b = bus();
    const p = waitForProposal(b.subscribe, 1000);
    b.emit({ type: "ProposalChanged", scope: "storage" });
    b.emit({ type: "ProposalChanged", scope: "software" });
    expect(await p).toBe(true);
  });

  it("gives up after the timeout", async () => {
    vi.useFakeTimers();
    const b = bus();
    const p = waitForProposal(b.subscribe, 1000);
    vi.advanceTimersByTime(1000);
    expect(await p).toBe(false);
    expect(b.size).toBe(0);
  });
});
