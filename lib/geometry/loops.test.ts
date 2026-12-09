// ARC-span repair retirement: current classifier DXFs carry true
// ARC spans, so loop assembly must not expose or apply the old
// downstream frame-mirror repair.

import { describe, expect, test } from "bun:test";
import * as geometry from "./index.ts";
import { assemble, type Seg } from "./loops.ts";

describe("ARC-span repair retirement", () => {
  test("the geometry API no longer exports repairArcsInLayer", () => {
    expect("repairArcsInLayer" in geometry).toBe(false);
  });

  test("assemble closes a true-span arc loop without mutating the arc", () => {
    const arc: Seg = {
      kind: "arc",
      c: { x: 10, y: 10 },
      r: 10,
      a0: 0,
      a1: Math.PI / 2,
      ccw: true,
    };
    const segs: Seg[] = [
      { kind: "line", p1: { x: 0, y: 0 }, p2: { x: 20, y: 0 } },
      { kind: "line", p1: { x: 20, y: 0 }, p2: { x: 20, y: 10 } },
      arc,
      { kind: "line", p1: { x: 10, y: 20 }, p2: { x: 0, y: 20 } },
      { kind: "line", p1: { x: 0, y: 20 }, p2: { x: 0, y: 0 } },
    ];

    const loops = assemble(segs);

    expect(loops).toHaveLength(1);
    expect(loops[0]!.closed).toBe(true);
    expect(arc).toEqual({
      kind: "arc",
      c: { x: 10, y: 10 },
      r: 10,
      a0: 0,
      a1: Math.PI / 2,
      ccw: true,
    });
  });
});
