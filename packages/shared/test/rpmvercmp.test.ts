import { describe, expect, it } from "vitest";
import { evrcmp, vercmp } from "../src/rpmvercmp.ts";

// Expected results of libsolv's test/testcases/evrcmp/caret.t ("result jobs" section).
const LIBSOLV_CARET = `
1.0~rc1 = 1.0~rc1
1.0~rc1 < 1.0
1.0 > 1.0~rc1
1.0~rc1 < 1.0~rc2
1.0~rc2 > 1.0~rc1
1.0~rc1~git123 = 1.0~rc1~git123
1.0~rc1~git123 < 1.0~rc1
1.0~rc1 > 1.0~rc1~git123
1.0^ = 1.0^
1.0^ > 1.0
1.0 < 1.0^
1.0^git1 = 1.0^git1
1.0^git1 > 1.0
1.0 < 1.0^git1
1.0^git1 < 1.0^git2
1.0^git2 > 1.0^git1
1.0^git1 < 1.01
1.01 > 1.0^git1
1.0^20160101 = 1.0^20160101
1.0^20160101 < 1.0.1
1.0.1 > 1.0^20160101
1.0^20160101^git1 = 1.0^20160101^git1
1.0^20160102 > 1.0^20160101^git1
1.0^20160101^git1 < 1.0^20160102
1.0~rc1^git1 = 1.0~rc1^git1
1.0~rc1^git1 > 1.0~rc1
1.0~rc1 < 1.0~rc1^git1
1.0^git1~pre = 1.0^git1~pre
1.0^git1 > 1.0^git1~pre
1.0^git1~pre < 1.0^git1
1.0^1 > 1.0~1
1.0~1 < 1.0^1
`;

// Classic cases from rpm's tests/rpmvercmp.at.
const RPM_CLASSIC = `
1.0 = 1.0
1.0 < 2.0
2.0 > 1.0
2.0.1 = 2.0.1
2.0 < 2.0.1
2.0.1 > 2.0
2.0.1a = 2.0.1a
2.0.1a > 2.0.1
2.0.1 < 2.0.1a
5.5p1 = 5.5p1
5.5p1 < 5.5p2
5.5p2 > 5.5p1
5.5p10 = 5.5p10
5.5p1 < 5.5p10
5.5p10 > 5.5p1
10xyz < 10.1xyz
10.1xyz > 10xyz
xyz10 = xyz10
xyz10 < xyz10.1
xyz10.1 > xyz10
xyz.4 = xyz.4
xyz.4 < 8
8 > xyz.4
xyz.4 < 2
2 > xyz.4
5.5p2 < 5.6p1
5.6p1 > 5.5p2
5.6p1 < 6.5p1
6.5p1 > 5.6p1
6.0.rc1 > 6.0
6.0 < 6.0.rc1
10b2 > 10a1
10a2 < 10b2
1.0aa = 1.0aa
1.0a < 1.0aa
1.0aa > 1.0a
10.0001 = 10.0001
10.0001 = 10.1
10.1 = 10.0001
10.0001 < 10.0039
10.0039 > 10.0001
4.999.9 < 5.0
5.0 > 4.999.9
20101121 = 20101121
20101121 < 20101122
20101122 > 20101121
2_0 = 2_0
2.0 = 2_0
2_0 = 2.0
a = a
a+ = a+
a+ = a_
a_ = a+
+a = +a
+a = _a
_a = +a
+_ = +_
_+ = +_
_+ = _+
+ = _
_ = +
1b.fc17 = 1b.fc17
1b.fc17 < 1.fc17
1.fc17 > 1b.fc17
1g.fc17 = 1g.fc17
1g.fc17 > 1.fc17
1.fc17 < 1g.fc17
`;

const SIGN = { "<": -1, "=": 0, ">": 1 } as const;

function vectors(text: string): [string, string, number][] {
  return text
    .trim()
    .split("\n")
    .map((line) => {
      const [a, op, b] = line.split(" ") as [string, keyof typeof SIGN, string];
      return [a, b, SIGN[op]];
    });
}

describe("vercmp", () => {
  it.each(vectors(LIBSOLV_CARET))("libsolv: %s vs %s → %i", (a, b, expected) => {
    expect(vercmp(a, b)).toBe(expected);
  });
  it.each(vectors(RPM_CLASSIC))("rpm: %s vs %s → %i", (a, b, expected) => {
    expect(vercmp(a, b)).toBe(expected);
  });
});

describe("evrcmp", () => {
  it.each([
    ["1.0-1", "1.0-1", 0],
    ["1.0-1", "1.0-2", -1],
    ["1.0-10", "1.0-9", 1],
    ["1.1-1", "1.0-99", 1],
    ["1:1.0-1", "2.0-1", 1],
    ["2.0-1", "1:1.0-1", -1],
    ["0:1.0-1", "1.0-1", 0],
    ["1.0-1", "0:1.0-1", 0],
    ["1:1.0-1", "2:0.1-1", -1],
    ["1.0", "1.0-1", -1],
    ["1.0-1", "1.0", 1],
    ["3.11.8-1.2", "3.11.8-1.10", -1],
    ["6.1-160000.2.2", "6.1-160000.10.1", -1],
  ] as const)("%s vs %s → %i", (a, b, expected) => {
    expect(evrcmp(a, b)).toBe(expected);
  });
});
