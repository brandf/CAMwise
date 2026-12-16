// dxf_read incident() endpoint census (assemblegrid e92bc422
// neighbour, base 5327669e): appendLwplSegs decides each closed
// LWPOLYLINE's closing chord by filtering the layer's WHOLE
// endpoint list per endpoint (2 queries x ends, hypot each) —
// quadratic in closed polylines. Census on base (best-of-3,
// loaded): closed rects 500/1000/2000/4000 = 1086/898/5690/
// 20881 ms, open rects same counts 0.2/0.8/0.6/1.6 ms (no
// incident queries), closed ngon64 x100 = 116 ms. The fix is a
// per-layer endpoint grid (cell 0.02, 3x3 candidate superset,
// exact hypot < 0.01 filter, exact count; verbatim scan for
// ends <= 64, non-finite/huge ends or query) so the chord
// decision is byte-identical on every input.
// Run: bun test lib/geometry/dxf_incident_grid.test.ts
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { appendLwplSegs } from "./dxf_read.ts";
import type { Pt, Seg } from "./loops.ts";

type Pl = { layer: string; pts: Pt[]; closed: boolean; bulges?: number[] };
const pt = (x: number, y: number): Pt => ({ x, y });
const rect = (x = 0, y = 0, s = 10): Pt[] =>
  [pt(x, y), pt(x + s, y), pt(x + s, y + s), pt(x, y + s)];
const run = (pls: Pl[], byLayer = new Map<string, Seg[]>()): Map<string, Seg[]> => {
  appendLwplSegs(byLayer, pls);
  return byLayer;
};
const canon = (m: Map<string, Seg[]>): string =>
  JSON.stringify([...m.entries()], (_k, v) =>
    typeof v === "number" && (Number.isNaN(v) || Object.is(v, -0)) ? String(v) : v);
const lineSeg = (x1: number, y1: number, x2: number, y2: number): Seg =>
  ({ kind: "line", p1: pt(x1, y1), p2: pt(x2, y2) });

describe("appendLwplSegs incident census pins", () => {
  test("lone closed rect unrepeated gets closing chord; repeated/open/short do not", () => {
    const lone = run([{ layer: "L", pts: rect(), closed: true }]);
    expect(lone.get("L")!.length).toBe(4);
    expect(lone.get("L")![3]).toEqual(lineSeg(0, 10, 0, 0));
    const repeated = run([{ layer: "L", pts: [...rect(), pt(0, 0)], closed: true }]);
    expect(repeated.get("L")!.length).toBe(4);
    expect(repeated.get("L")![3]).toEqual(lineSeg(0, 10, 0, 0));
    expect(run([{ layer: "L", pts: rect(), closed: false }]).get("L")!.length).toBe(3);
    expect(run([{ layer: "L", pts: [pt(0, 0), pt(10, 0)], closed: true }]).get("L")!.length).toBe(1);
    expect(run([{ layer: "L", pts: [pt(0, 0)], closed: true }]).get("L")!.length).toBe(0);
    expect(run([{ layer: "L", pts: [], closed: true }]).get("L")!.length).toBe(0);
    expect(run([]).size).toBe(0);
  });

  test("joined closed chains (degree 2 at both ends) get no chord", () => {
    const out = run([
      { layer: "L", pts: [pt(0, 0), pt(10, 0), pt(10, 10)], closed: true },
      { layer: "L", pts: [pt(10, 10), pt(0, 10), pt(0, 0)], closed: true },
    ]);
    expect(out.get("L")!.length).toBe(4);
  });

  test("neighbour within 0.009 suppresses, 0.011 and exactly 0.01 do not", () => {
    // Closed triangle-ish chain; byLayer line ends sit near both
    // chain endpoints, lifting each incident count 1 -> 2 iff
    // the offset is < 0.01 (strict).
    const mk = (off: number) => run(
      [{ layer: "L", pts: [pt(0, 0), pt(10, 0), pt(10, 10)], closed: true }],
      new Map([["L", [lineSeg(off, 0, 50, 50), lineSeg(10 + off, 10, 60, 60)]]]),
    ).get("L")!.length;
    expect(mk(0.009)).toBe(4); // 2 byLayer + 2 chain, no chord
    expect(mk(0.011)).toBe(5); // chord added
    expect(mk(0.01)).toBe(5); // strict < 0.01
    expect(mk(0)).toBe(4);
    // Diagonal neighbour: hypot(0.005,0.005) < 0.01 counts,
    // hypot(0.008,0.008) > 0.01 does not.
    const diag = (d: number) => run(
      [{ layer: "L", pts: [pt(0, 0), pt(10, 0), pt(10, 10)], closed: true }],
      new Map([["L", [lineSeg(d, d, 50, 50), lineSeg(10 + d, 10 + d, 60, 60)]]]),
    ).get("L")!.length;
    expect(diag(0.005)).toBe(4);
    expect(diag(0.008)).toBe(5);
  });

  test("layer isolation and arc endpoints count", () => {
    const other = run(
      [{ layer: "L", pts: [pt(0, 0), pt(10, 0), pt(10, 10)], closed: true }],
      new Map([["M", [lineSeg(0, 0, 50, 50), lineSeg(10, 10, 60, 60)]]]),
    );
    expect(other.get("L")!.length).toBe(3); // chord: M ends do not count
    expect(other.get("M")!.length).toBe(2);
    // Arc from angle 0..pi/2 centre (10,0) r10: start (20,0),
    // end (10,10) — the end lifts the chain's last endpoint.
    const arc: Seg = { kind: "arc", c: pt(10, 0), r: 10, a0: 0, a1: Math.PI / 2, ccw: true };
    const withArc = run(
      [{ layer: "L", pts: [pt(20, 0), pt(30, 0), pt(10, 10)], closed: true }],
      new Map([["L", [arc]]]),
    );
    expect(withArc.get("L")!.length).toBe(3); // arc + 2 chain, no chord
  });

  test("closing chord carries last vertex bulge (arc)", () => {
    const out = run([{ layer: "L", pts: rect(), closed: true, bulges: [0, 0, 0, 1] }]);
    expect(out.get("L")!.length).toBe(4);
    expect(out.get("L")![3]!.kind).toBe("arc");
  });

  test("grid path: 200 closed rects chord, 200 repeated do not, mixed near-gap", () => {
    const rects: Pl[] = [];
    for (let i = 0; i < 200; i++)
      rects.push({ layer: "L", pts: rect((i % 20) * 20, Math.floor(i / 20) * 20), closed: true });
    expect(run(rects).get("L")!.length).toBe(800);
    const repeated: Pl[] = rects.map((r) => ({ ...r, pts: [...r.pts, r.pts[0]!] }));
    expect(run(repeated).get("L")!.length).toBe(800);
    // 100 joined pairs on the grid path: no chords at all.
    const pairs: Pl[] = [];
    for (let i = 0; i < 100; i++) {
      const x = (i % 10) * 30, y = Math.floor(i / 10) * 30;
      pairs.push({ layer: "L", pts: [pt(x, y), pt(x + 10, y), pt(x + 10, y + 10)], closed: true });
      pairs.push({ layer: "L", pts: [pt(x + 10, y + 10), pt(x, y + 10), pt(x, y)], closed: true });
    }
    expect(run(pairs).get("L")!.length).toBe(400);
  });

  test("hostile: NaN/Inf endpoints chord, huge repeated does not, huge lone chords", () => {
    const nan = run([{ layer: "L", pts: [pt(NaN, 0), pt(10, 0), pt(10, 10)], closed: true }]);
    expect(nan.get("L")!.length).toBe(3); // 2 chain + chord (NaN counts 0)
    const inf = run([{ layer: "L", pts: [pt(Infinity, 0), pt(10, 0), pt(10, 10)], closed: true }]);
    expect(inf.get("L")!.length).toBe(3);
    const H = 1e308;
    const hugeRep = run([{ layer: "L", pts: [pt(H, 0), pt(H, 10), pt(0, 10), pt(H, 0)], closed: true }]);
    expect(hugeRep.get("L")!.length).toBe(3); // incident(H,0)=2 exactly
    const hugeLone = run([{ layer: "L", pts: [pt(H, 0), pt(H, 10), pt(0, 10)], closed: true }]);
    expect(hugeLone.get("L")!.length).toBe(3); // 2 chain + chord
    // Grid-path hostile: 100 rects + one NaN closed chain.
    const many: Pl[] = [];
    for (let i = 0; i < 100; i++)
      many.push({ layer: "L", pts: rect((i % 10) * 20, Math.floor(i / 10) * 20), closed: true });
    many.push({ layer: "L", pts: [pt(NaN, 0), pt(500, 0), pt(500, 10)], closed: true });
    expect(run(many).get("L")!.length).toBe(403);
  });

  test("cross-shift: translated/reversed/repeat identical, input unmutated", () => {
    const base: Pl[] = [
      { layer: "L", pts: rect(), closed: true },
      { layer: "L", pts: [pt(30, 0), pt(40, 0), pt(40, 10)], closed: true },
      { layer: "M", pts: rect(0, 30), closed: true },
    ];
    const snapshot = JSON.stringify(base);
    const a = canon(run(base));
    expect(canon(run(base))).toBe(a); // repeat
    expect(JSON.stringify(base)).toBe(snapshot); // unmutated
    const moved: Pl[] = base.map((l) => ({
      ...l, pts: l.pts.map((p) => pt(p.x + 1000, p.y - 500)),
    }));
    const movedOut = run(moved);
    expect(movedOut.get("L")!.length).toBe(run(base).get("L")!.length);
    expect(movedOut.get("M")!.length).toBe(4);
    const reversed: Pl[] = base.map((l) => ({ ...l, pts: [...l.pts].reverse() }));
    const revOut = run(reversed);
    expect(revOut.get("L")!.length).toBe(run(base).get("L")!.length);
    expect(revOut.get("M")!.length).toBe(4);
  });

  test("source pin: incident census is grid-indexed, not a whole-list filter", () => {
    const src = readFileSync(new URL("./dxf_read.ts", import.meta.url), "utf8");
    expect(src).toContain("incidentGrid");
    expect(src).not.toContain(".filter((q) => Math.hypot(q.x - p.x, q.y - p.y) < 0.01)");
  });
});
