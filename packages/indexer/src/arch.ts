// Architecture compatibility, from libzypp zypp-logic/zypp/Arch.cc (defCompatibleWith).
// Only the architectures the supported products run on are listed; an unknown system arch
// accepts itself and noarch.

const COMPAT: Record<string, string[]> = {
  // libzypp detects x86_64_v2…v4 on capable CPUs; packages for those sub-archs are installable
  // there, so they are kept.
  x86_64: ["x86_64", "x86_64_v2", "x86_64_v3", "x86_64_v4", "athlon", "i686", "i586", "i486", "i386"],
  i686: ["i686", "i586", "i486", "i386"],
  i586: ["i586", "i486", "i386"],
  aarch64: ["aarch64"],
  ppc64le: ["ppc64le"],
  ppc64: ["ppc64", "ppc"],
  s390x: ["s390x", "s390"],
  riscv64: ["riscv64"],
  armv7hl: ["armv7hl", "armv6hl"],
  armv6hl: ["armv6hl"],
  loong64: ["loong64"],
};

/** rpm arch for a Node process.arch value. */
export function rpmArch(nodeArch: string = process.arch): string {
  switch (nodeArch) {
    case "x64":
      return "x86_64";
    case "ia32":
      return "i686";
    case "arm64":
      return "aarch64";
    case "ppc64":
      // Node reports ppc64 for both endiannesses; the supported products are ppc64le.
      return process.platform === "linux" && isLittleEndian() ? "ppc64le" : "ppc64";
    case "arm":
      return "armv7hl";
    case "loong64":
      return "loong64";
    default:
      return nodeArch; // s390x, riscv64
  }
}

function isLittleEndian(): boolean {
  return new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
}

/** Architectures installable on `systemArch`, including noarch. */
export function compatibleArchs(systemArch: string): Set<string> {
  return new Set(["noarch", ...(COMPAT[systemArch] ?? [systemArch])]);
}
