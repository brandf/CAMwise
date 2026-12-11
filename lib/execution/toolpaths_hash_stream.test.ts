// execution/toolpaths_hash_stream.test.ts — v426hashstream: the
// fingerprint streams its canonical identity bytes instead of
// materialising a sortDeep copy + one giant string (simverifyspread
// §4.4 envelope memory). Byte-identical for every input that
// previously returned; deep nesting that threw RangeError in the
// recursive sortDeep/JSON.stringify now hashes.

import { describe, test, expect } from "bun:test";
import { createHash } from "node:crypto";
import { toolpathsSha256, toolpathsIdentityBytes } from "./toolpaths_hash.ts";

function oracle(section: Record<string, unknown>): string {
  return createHash("sha256").update(toolpathsIdentityBytes(section), "utf-8").digest("hex");
}

describe("toolpathsSha256 streaming", () => {
  test("matches the identity-bytes oracle across shapes", () => {
    const shapes: Record<string, unknown>[] = [
      {},
      { a: 1 },
      { b: [1, "x\ny\"\\", null, { d: 2, c: [true, false] }], a: -0 },
      { empty_obj: {}, empty_arr: [], nested: [[[]], { x: {} }] },
      { nan: NaN, inf: Infinity, ninf: -Infinity, big: 1e308, tiny: 5e-324 },
      { dropped: undefined, kept: [undefined, 1] },
      { motion_time_s: 9, operations: [{ moves: [{ t: "feed", x: 1.5 }] }] },
      { unicode: "é\ud800 lone", keys: { "": 1, "10": 2, "2": 3 } },
    ];
    for (const s of shapes) expect(toolpathsSha256(s)).toBe(oracle(s));
  });

  test("wide section matches the oracle", () => {
    const ops = Array.from({ length: 20000 }, (_, i) => ({
      operation: "pocket", layer: "L1", moves: [{ t: "feed", x: i, y: 1, z: 2 }],
    }));
    const section = { operations: ops };
    expect(toolpathsSha256(section)).toBe(oracle(section));
  });

  test("25k-deep nesting hashes instead of RangeError", () => {
    const depth = 25000;
    let v: unknown = 1;
    for (let i = 0; i < depth; i++) v = { a: v };
    // Analytic oracle: canonical bytes of {a:{a:...1}} built
    // iteratively and hashed in chunks (indent is quadratic).
    const h = createHash("sha256");
    const spaces = " ".repeat(2 * depth);
    for (let i = 0; i < depth; i++) {
      h.update(spaces.slice(0, 2 * i)); h.update("{\n");
      h.update(spaces.slice(0, 2 * i + 2)); h.update('"a": ');
    }
    h.update("1");
    for (let i = depth - 1; i >= 0; i--) { h.update("\n"); h.update(spaces.slice(0, 2 * i)); h.update("}"); }
    h.update("\n");
    expect(toolpathsSha256(v)).toBe(h.digest("hex"));
  }, 300000);
});
