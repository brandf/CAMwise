// v426momentbalanceindex: momentBalance samples x contacts
// precomputed per-pivot/per-clamp index, byte-identical.
// Run: bun test lib/pipeline/moment_balance_index.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { momentBalance, type Contact, type CutSample } from "./guides.ts";

const samples: CutSample[] = [
  { x: 120.345, y: 80.678, tx: 0.6, ty: 0.8, force: 25.5, layer: "P01" },
  { x: 40, y: 160, tx: -1, ty: 0, force: 40, layer: "P02" },
  { x: 200, y: 30, tx: 0, ty: -1, force: 12.25, layer: "P01" },
  { x: 90, y: 90, tx: 0.28, ty: -0.96, force: 0, layer: "P03" },
];
const contacts: [number, Contact][] = [
  [0, { kind: "hold_down", x: 20.0004, y: 20, capacity_n: 500 }],
  [0, { kind: "friction", x: 20.0004, y: 20, capacity_n: 100, mu: 0.25 }],
  [1, { kind: "hold_down", x: 220, y: 180, capacity_n: null }],
  [1, { kind: "friction", x: 220, y: 180, capacity_n: null }],
  [2, { kind: "pin", x: 220, y: 20, capacity_n: 300 }],
  [3, { kind: "edge_push", x: 120, y: 0, normal: [0, 1], capacity_n: 150 }],
  [4, { kind: "edge_push", x: 0, y: 100, normal: [1, 0], capacity_n: null }],
  [5, { kind: "hold_down", x: 20.00049, y: 180, capacity_n: 250 }],
];

describe("momentBalance index: exact pins", () => {
  test("rich fixture zTop=18 exact", () => {
    const r = momentBalance(samples, contacts, 18);
    expect(r.verdict).toBe("unproven");
    expect(r.worstCut).toEqual({ x_mm: 40, y_mm: 160, layer: "P02", force_n: 40, tangent: [-1, 0], sense: 1 });
    expect(r.requiredHoldDownMaxN).toBe(16000000);
    expect(r.perClamp["0"]).toEqual({ required_hold_down_n: 16000000, required_lateral_n: 125.51, hold_down_rated_n: 500 });
    expect(r.perClamp["1"]).toEqual({ required_hold_down_n: 350, required_lateral_n: 70, hold_down_rated_n: null });
    expect(r.perClamp["5"]).toEqual({ required_hold_down_n: 16000000, required_lateral_n: 0, hold_down_rated_n: 250 });
    expect(r.perPivot.length).toBe(6);
    expect(r.perPivot[0]).toEqual({ pivot_x_mm: 20, pivot_y_mm: 20, yaw_moment_n_mm: 5600, yaw_known_capacity_n_mm: 59999.88, yaw_unknown: true, tip_moment_n_mm: 720, tip_known_capacity_n_mm: 0.02, tip_unknown: true });
    expect(r.perPivot[4]).toEqual({ pivot_x_mm: 0, pivot_y_mm: 100, yaw_moment_n_mm: 2400, yaw_known_capacity_n_mm: 78474.42, yaw_unknown: true, tip_moment_n_mm: 720, tip_known_capacity_n_mm: 15000.32, tip_unknown: true });
  });
  test("rich fixture zTop=null exact", () => {
    const r = momentBalance(samples, contacts, null);
    expect(r.verdict).toBe("proven");
    expect(r.requiredHoldDownMaxN).toBe(502.06);
    expect(r.perClamp["0"]!.required_hold_down_n).toBe(502.06);
    expect(r.perPivot.every((p) => p.tip_moment_n_mm === 0 && p.tip_known_capacity_n_mm === 0 && !p.tip_unknown)).toBe(true);
  });
  test("rounded-tie worst stays first sample", () => {
    const tieS: CutSample[] = [
      { x: 100, y: 100, tx: 1, ty: 0, force: 10, layer: "A" },
      { x: 100.0001, y: 100, tx: 1, ty: 0, force: 10, layer: "B" },
    ];
    const tieC: [number, Contact][] = [
      [0, { kind: "hold_down", x: 0, y: 0, capacity_n: 1000 }],
      [0, { kind: "friction", x: 0, y: 0, capacity_n: 200, mu: 0.2 }],
      [1, { kind: "hold_down", x: 200, y: 0, capacity_n: 1000 }],
      [1, { kind: "friction", x: 200, y: 0, capacity_n: 200, mu: 0.2 }],
    ];
    const r = momentBalance(tieS, tieC, 10);
    expect(r.worstCut!.layer).toBe("A");
    expect(r.requiredHoldDownMaxN).toBe(50);
    // reversed: B first, A raw-lower-or-equal rounded tie keeps B
    const r2 = momentBalance([tieS[1]!, tieS[0]!], tieC, 10);
    expect(r2.worstCut!.layer).toBe("B");
  });
});

describe("momentBalance index: hostile + cross-shift", () => {
  test("missing edge normal: zero-force single pivot returns, force throws", () => {
    const c: [number, Contact][] = [[0, { kind: "edge_push", x: 5, y: 5, capacity_n: 10 }]];
    const r = momentBalance([{ x: 1, y: 1, tx: 1, ty: 0, force: 0, layer: "A" }], c, 10);
    expect(r.verdict).toBe("proven");
    expect(r.requiredHoldDownMaxN).toBeNull();
    expect(r.perClamp["0"]!.required_hold_down_n).toBeNull();
    expect(() => momentBalance([{ x: 1, y: 1, tx: 1, ty: 0, force: 5, layer: "A" }], c, 10)).toThrow(TypeError);
  });
  test("NaN sample and undefined capacity verbatim", () => {
    const tieC: [number, Contact][] = [
      [0, { kind: "hold_down", x: 0, y: 0, capacity_n: 1000 }],
      [0, { kind: "friction", x: 0, y: 0, capacity_n: 200, mu: 0.2 }],
      [1, { kind: "hold_down", x: 200, y: 0, capacity_n: 1000 }],
      [1, { kind: "friction", x: 200, y: 0, capacity_n: 200, mu: 0.2 }],
    ];
    const r = momentBalance([{ x: NaN, y: 1, tx: 1, ty: 0, force: 5, layer: "A" }], tieC, 10);
    expect(r.verdict).toBe("insufficient");
    expect(Number.isNaN(r.worstCut!.x_mm)).toBe(true);
    expect(Number.isNaN(r.perPivot[0]!.yaw_moment_n_mm)).toBe(true);
    expect(r.requiredHoldDownMaxN).toBe(0);
    const u = momentBalance(samples.slice(0, 1), [
      [0, { kind: "friction", x: 0, y: 0, capacity_n: undefined as never }],
      [1, { kind: "hold_down", x: 200, y: 0, capacity_n: 100 }],
    ], 10);
    expect(u.verdict).toBe("insufficient");
    expect(Number.isNaN(u.perPivot[1]!.yaw_known_capacity_n_mm)).toBe(true);
    expect(u.requiredHoldDownMaxN).toBe(142.97);
  });
  test("cross-shift: mutate/push/round-trip honoured per call", () => {
    const s: CutSample[] = samples.map((v) => ({ ...v }));
    const c: [number, Contact][] = contacts.map(([i, v]) => [i, { ...v }]);
    const a = momentBalance(s, c, 18);
    const b = momentBalance(JSON.parse(JSON.stringify(s)), JSON.parse(JSON.stringify(c)), 18);
    expect(b).toEqual(a);
    c[0]![1].capacity_n = 5;
    const d = momentBalance(s, c, 18);
    expect(d.perClamp["0"]!.hold_down_rated_n).toBe(5);
    s.push({ x: 40, y: 160, tx: -1, ty: 0, force: 400, layer: "BIG" });
    const e = momentBalance(s, c, 18);
    expect(e.worstCut!.layer).toBe("BIG");
    expect(e.requiredHoldDownMaxN).toBeGreaterThan(a.requiredHoldDownMaxN!);
  });
});

describe("momentBalance index: source + perf RED", () => {
  test("source pins: per-pivot index, no atPivot in sample loop", () => {
    const src = readFileSync(new URL("./guides.ts", import.meta.url), "utf8");
    const body = src.slice(src.indexOf("export function momentBalance"));
    const fn = body.slice(0, body.indexOf("// ---------------------------------------------------------------- main compute"));
    expect(fn).toContain("momentBalanceIndex");
    expect(fn).not.toContain("atPivot(c,");
  });
  test("perf: 2000 samples x 9 contacts under bound, exact result", () => {
    const many: CutSample[] = [];
    for (let i = 0; i < 2000; i++) {
      const a = i * 0.618;
      many.push({ x: 300 + 280 * Math.cos(a * 7), y: 200 + 180 * Math.sin(a * 7), tx: Math.cos(a), ty: Math.sin(a), force: 5 + (i % 13), layer: "P" });
    }
    const mc: [number, Contact][] = [];
    for (let i = 0; i < 4; i++) {
      const x = 40 + i * 70, y = i % 2 ? 380 : 20;
      mc.push([i, { kind: "hold_down", x, y, capacity_n: 400 }]);
      mc.push([i, { kind: "friction", x, y, capacity_n: 80, mu: 0.2 }]);
    }
    mc.push([4, { kind: "edge_push", x: 300, y: 0, normal: [0, 1], capacity_n: 100 }]);
    const t0 = performance.now();
    const r = momentBalance(many, mc, 18);
    const dt = performance.now() - t0;
    expect(r.verdict).toBe("proven");
    expect(r.requiredHoldDownMaxN).toBe(101268);
    expect(r.worstCut).toEqual({ x_mm: 43.77, y_mm: 127.43, layer: "P", force_n: 11, tangent: [0.164, 0.986], sense: 1 });
    expect(dt).toBeLessThan(3000);
  });
});
