// Re-arming directory watcher (SPECIFICATION.md §6.2, layer 2).
//
// Watches one directory with a non-recursive fs.watch. If the directory does not exist (yet), it
// watches the deepest existing ancestor (not above `stopAt`) and descends as directories appear.
// If the watched directory is removed or replaced (another inode), it falls back to the ancestor.
// Every (re)arm and every event in the target calls onChange.

import { watch, type FSWatcher } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { log } from "./log.ts";

export class PathWatcher {
  private watcher: FSWatcher | undefined;
  /** The directory currently watched. */
  private watched: string | undefined;
  private watchedIno: number | undefined;
  private closed = false;
  private arming: Promise<void> | undefined;
  private rearmRequested = false;
  readonly target: string;
  private readonly stopAt: string;
  private readonly onChange: (reason: string) => void;

  constructor(target: string, stopAt: string, onChange: (reason: string) => void) {
    this.target = path.resolve(target);
    this.stopAt = path.resolve(stopAt);
    this.onChange = onChange;
  }

  /** True while the target itself (not an ancestor) is watched. */
  get armed(): boolean {
    return this.watched === this.target;
  }

  start(): Promise<void> {
    return this.rearm();
  }

  close(): void {
    this.closed = true;
    this.watcher?.close();
    this.watcher = undefined;
  }

  /**
   * Checks that the watch is still on the right inode; called by the safety poll. Re-arms when
   * the target appeared, disappeared or was replaced.
   */
  async check(): Promise<void> {
    if (this.closed) return;
    const ino = await inode(this.target);
    if (this.armed ? ino !== this.watchedIno : ino !== undefined) await this.rearm();
  }

  private rearm(): Promise<void> {
    if (this.arming) {
      this.rearmRequested = true;
      return this.arming;
    }
    this.arming = (async () => {
      do {
        this.rearmRequested = false;
        await this.armOnce();
      } while (this.rearmRequested && !this.closed);
    })().finally(() => (this.arming = undefined));
    return this.arming;
  }

  private async armOnce(): Promise<void> {
    if (this.closed) return;
    this.watcher?.close();
    this.watcher = undefined;
    let dir = this.target;
    let ino = await inode(dir);
    while (ino === undefined && dir !== this.stopAt && dir !== path.dirname(dir)) {
      dir = path.dirname(dir);
      ino = await inode(dir);
    }
    if (ino === undefined) {
      // Not even stopAt exists; the safety poll will retry.
      this.watched = undefined;
      log.debug(`watch ${this.target}: nothing to watch`);
      return;
    }
    try {
      const w = watch(dir, { persistent: false }, (event, filename) => this.onEvent(dir, event, filename));
      w.on("error", (e) => {
        log.debug(`watch ${dir}: ${String(e)}`);
        void this.rearm();
      });
      this.watcher = w;
      this.watched = dir;
      this.watchedIno = ino;
      log.debug(`watching ${dir}${dir === this.target ? "" : ` (ancestor of ${this.target})`}`);
    } catch (e) {
      this.watched = undefined;
      log.debug(`watch ${dir}: ${String(e)}`);
      return;
    }
    // Events between the directory appearing and the watch being added are lost.
    this.onChange("rearm");
    if (dir !== this.target) {
      // The next level may have been created after the stat above but before the watch was
      // added (mkdir -p); then no event will come for it.
      const next = path.join(dir, path.relative(dir, this.target).split(path.sep)[0]!);
      if ((await inode(next)) !== undefined) this.rearmRequested = true;
    }
  }

  private onEvent(dir: string, event: string, filename: string | Buffer | null): void {
    if (this.closed) return;
    if (dir !== this.target) {
      // Watching an ancestor: something was created or removed; try to descend.
      void this.rearm();
      return;
    }
    this.onChange(`fs:${event}:${filename ?? ""}`);
    if (event === "rename") {
      // The watched directory itself may have been removed or replaced.
      void inode(this.target).then((ino) => {
        if (ino !== this.watchedIno) void this.rearm();
      });
    }
  }
}

async function inode(p: string): Promise<number | undefined> {
  try {
    const st = await stat(p);
    return st.isDirectory() ? st.ino : undefined;
  } catch {
    return undefined;
  }
}
