// v426swingrestunify — swing guard rest unified onto the
// prepared-rest threshold scan (guardbelowlong §4.3;
// fallbacks shuffled-rest median split / guardringgrid §4 /
// scannercache §4 not needed if primary builds). Neither
// guardbelowlong (aa8522f2) nor swingrestbbox (f1d06083)
// is on this cohort-G base: the four guard mirrors still
// full-scan (guard_below_long.test.ts, carried from
// guardbelowlong M1) and swingArcGouges keeps its own
// prepared rest — arc bbox c±r (no |r|, not tight), no
// non-finite fallback, every sample bbox-scanning every
// rest seg, rest re-prepared per arc. Census on base
// 7d3a5768 (CPU-ms min-batch, loadavg ~20-25; hashes
// byte-identical base vs guardbelowlong form): filleted64
// (64 arcs / 128 segs, shadowed swing bisection) 135.1
// base / 133.0 guardbelow form — the swing scan is the
// floor the guard mirrors no longer are; rect40dens256
// (4 arcs, 1028 segs) 21.6 / 25.6 (load noise),
// rect11dens64 8.9 / 12.5, fillet32 4.9 / 6.1. Fix shape:
// guardbelowlong prepared-rest exact threshold scan built
// on this base with the swing guard unified onto the same
// shared prepared rest (three incident-index skips,
// swingPrepareRest/SwingRestSeg deleted), carrying the
// swingrestbbox exactness (finite/bounded flag + verbatim
// full-min fallback, NaN poison, negative-r c±|r| bbox).
// Verdict pins pass on base; direct hostile cases, the
// huge-circle form, and CPU budgets fail on base.
import { describe, expect, test } from "bun:test";
import {
  contourFactors,
  swingArcGouges,
  guardPrepareSegs,
  type ClassSeg,
} from "./segments.ts";

type Pt = { x: number; y: number };

const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
  kind: "line",
  p1: { x: x1, y: y1 },
  p2: { x: x2, y: y2 },
});

// Swing arc of the 40x11 rounded rect's bottom-right
// corner: centre (36,4), r4, entry end (36,0) so u0=(0,1);
// at d=6 the top sample is (36,6), 5mm from the y=11 wall.
const C = { x: 36, y: 4 };
const U0 = { x: 0, y: 1 };
const wall = line(30, 11, 42, 11);
const gouges = (rest: ClassSeg[]): boolean =>
  swingArcGouges(C, 4, Math.PI / 2, U0, 6, guardPrepareSegs(rest), -1, -1, -1);

const roundedRect = (H: number): ClassSeg[] => [
  line(4, 0, 36, 0),
  { kind: "arc", c: { x: 36, y: 4 }, r: 4, a0: -90, a1: 0 },
  line(40, 4, 40, H - 4),
  { kind: "arc", c: { x: 36, y: H - 4 }, r: 4, a0: 0, a1: 90 },
  line(36, H, 4, H),
  { kind: "arc", c: { x: 4, y: H - 4 }, r: 4, a0: 90, a1: 180 },
  line(0, H - 4, 0, 4),
  { kind: "arc", c: { x: 4, y: 4 }, r: 4, a0: 180, a1: 270 },
];

function roundedRectDens(H: number, k: number): ClassSeg[] {
  const segs: ClassSeg[] = [];
  const side = (a: Pt, b: Pt): void => {
    for (let i = 0; i < k; i++) {
      segs.push(
        line(
          a.x + ((b.x - a.x) * i) / k,
          a.y + ((b.y - a.y) * i) / k,
          a.x + ((b.x - a.x) * (i + 1)) / k,
          a.y + ((b.y - a.y) * (i + 1)) / k,
        ),
      );
    }
  };
  side({ x: 4, y: 0 }, { x: 36, y: 0 });
  segs.push({ kind: "arc", c: { x: 36, y: 4 }, r: 4, a0: -90, a1: 0 });
  side({ x: 40, y: 4 }, { x: 40, y: H - 4 });
  segs.push({ kind: "arc", c: { x: 36, y: H - 4 }, r: 4, a0: 0, a1: 90 });
  side({ x: 36, y: H }, { x: 4, y: H });
  segs.push({ kind: "arc", c: { x: 4, y: H - 4 }, r: 4, a0: 90, a1: 180 });
  side({ x: 0, y: H - 4 }, { x: 0, y: 4 });
  segs.push({ kind: "arc", c: { x: 4, y: 4 }, r: 4, a0: 180, a1: 270 });
  return segs;
}

// Filleted regular n-gon: vertices on R=80, fillet radius
// rf; tangent line neighbours, so every arc takes the
// swing fast path and only the guard cap is owed.
function filleted(n: number, rf = 4, R = 80): ClassSeg[] {
  const V: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    V.push({ x: R * Math.cos(a), y: R * Math.sin(a) });
  }
  const interior = (Math.PI * (n - 2)) / n;
  const t = rf / Math.tan(interior / 2);
  const arcs: { seg: ClassSeg; pIn: Pt; pOut: Pt }[] = [];
  for (let i = 0; i < n; i++) {
    const v = V[i]!;
    const prev = V[(i + n - 1) % n]!;
    const next = V[(i + 1) % n]!;
    const u1 = { x: prev.x - v.x, y: prev.y - v.y };
    const u2 = { x: next.x - v.x, y: next.y - v.y };
    const l1 = Math.hypot(u1.x, u1.y);
    const l2 = Math.hypot(u2.x, u2.y);
    const pIn = { x: v.x + (u1.x / l1) * t, y: v.y + (u1.y / l1) * t };
    const pOut = { x: v.x + (u2.x / l2) * t, y: v.y + (u2.y / l2) * t };
    const e = { x: (v.x - prev.x) / l1, y: (v.y - prev.y) / l1 };
    const c = { x: pIn.x - rf * e.y, y: pIn.y + rf * e.x };
    arcs.push({
      seg: {
        kind: "arc",
        c,
        r: rf,
        a0: (Math.atan2(pIn.y - c.y, pIn.x - c.x) * 180) / Math.PI,
        a1: (Math.atan2(pOut.y - c.y, pOut.x - c.x) * 180) / Math.PI,
      },
      pIn,
      pOut,
    });
  }
  const out: ClassSeg[] = [];
  for (let i = 0; i < n; i++) {
    const arc = arcs[i]!;
    const nxt = arcs[(i + 1) % n]!;
    out.push(arc.seg);
    out.push(line(arc.pOut.x, arc.pOut.y, nxt.pIn.x, nxt.pIn.y));
  }
  return out;
}

// Steady-state CPU-ms: warmup + min over batches
// (guard_below_long precedent).
function cpuMs(fn: () => unknown, reps: number): number {
  for (let i = 0; i < reps * 2; i++) fn();
  let best = Infinity;
  for (let b = 0; b < 9; b++) {
    const t0 = process.cpuUsage();
    for (let i = 0; i < reps; i++) fn();
    const t = process.cpuUsage(t0);
    best = Math.min(best, (t.user + t.system) / 1000 / reps);
  }
  return best;
}

describe("swing rest verdict pins (v426swingrestunify)", () => {
  test("controls: gouging wall refuses, far wall and empty rest do not", () => {
    expect(gouges([wall])).toBe(true);
    expect(gouges([line(30, 40, 42, 40)])).toBe(false);
    expect(gouges([])).toBe(false);
  });

  test("legit shadowed/free rounded rect exact", () => {
    for (const arc of contourFactors(roundedRect(11)).arcs) {
      expect(arc).toEqual([Math.PI / 2, 4, 4.525061517953873]);
    }
    expect(contourFactors(roundedRect(40)).arcs).toEqual([
      [Math.PI / 2, 4],
      [Math.PI / 2, 4],
      [Math.PI / 2, 4],
      [Math.PI / 2, 4],
    ]);
  });

  test("filleted32 free / filleted64 shadowed arcs exact", () => {
    const f32 = contourFactors(filleted(32));
    expect(f32.arcs.length).toBe(32);
    expect(f32.arcs[0]).toEqual([0.19634954084936207, 4]);
    const f64 = contourFactors(filleted(64));
    expect(f64.arcs.length).toBe(64);
    expect(f64.arcs[0]).toEqual([0.09817477042468103, 4, 6.25640869140625]);
    expect(f64.arcs[32]).toEqual([0.09817477042468103, 4, 6.25640869140625]);
  }, 120000);

  test("cross-shift: repeat byte-identical, input unmutated", () => {
    const form = filleted(32);
    const snapshot = JSON.stringify(form);
    const first = contourFactors(form);
    const second = contourFactors(form);
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    expect(JSON.stringify(form)).toBe(snapshot);
  }, 120000);
});

describe("swing rest hostile exactness (v426swingrestunify)", () => {
  test("NaN rest seg poisons the verbatim min: never refuses", () => {
    expect(gouges([wall, { kind: "circle", c: { x: NaN, y: NaN }, r: 1 }])).toBe(false);
    expect(gouges([wall, line(NaN, 0, 20, 0)])).toBe(false);
  });

  test("negative-r rest arc/circle: bbox must not skip the gouge", () => {
    expect(gouges([{ kind: "arc", c: { x: 36, y: 6 }, r: -5, a0: 0, a1: 180 }])).toBe(true);
    expect(gouges([{ kind: "circle", c: { x: 36, y: 6 }, r: -5 }])).toBe(true);
  });

  test("overflow scale: squared bbox test must not skip the gouge", () => {
    const rest: ClassSeg[] = [{ kind: "circle", c: { x: 0, y: 1.2e200 }, r: 1 }];
    expect(
      swingArcGouges({ x: 0, y: 0 }, 1e200, Math.PI / 2, U0, 1.5e200, guardPrepareSegs(rest), -1, -1, -1),
    ).toBe(true);
  });

  test("huge rest circle in wire order: verbatim refuses throughout", () => {
    const base = roundedRect(11);
    const form: ClassSeg[] = [
      base[0]!,
      { kind: "circle", c: { x: 36 - 1e200, y: 0 }, r: 1e200 },
      ...base.slice(1),
    ];
    expect(contourFactors(form).arcs).toEqual([
      [2 * Math.PI, 1e200],
      [Math.PI / 2, 4, 4],
      [Math.PI / 2, 4, 4],
      [Math.PI / 2, 4, 4],
      [Math.PI / 2, 4, 4],
    ]);
  });
});

describe("swing rest CPU budgets (v426swingrestunify)", () => {
  test("filleted64 contourFactors < 40 CPU-ms (base ~135, swing floor)", () => {
    const segs = filleted(64);
    expect(cpuMs(() => contourFactors(segs), 3)).toBeLessThan(40);
  }, 120000);

  test("rect40dens256 contourFactors < 10 CPU-ms (base ~21.6)", () => {
    const segs = roundedRectDens(40, 256);
    expect(cpuMs(() => contourFactors(segs), 5)).toBeLessThan(10);
  }, 120000);
});
