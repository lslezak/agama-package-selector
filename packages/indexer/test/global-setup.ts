// The daemon integration tests run the esbuild bundle, so build it first.
import { execFileSync } from "node:child_process";
import path from "node:path";

export default function setup(): void {
  const dir = path.resolve(import.meta.dirname, "..");
  execFileSync(process.execPath, [path.join(dir, "build.mjs")], { cwd: dir, stdio: "inherit" });
}
