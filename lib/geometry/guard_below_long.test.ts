// v426guardbelowlong — segments.ts gouge-guard mirrors,
// below-64 / long-entry forms (guardringgrid §4.1;
// fallbacks shuffled-rest median split / poly-outward
// bracket not needed; scanner-cache is a parallel distinct
// line on the offset raw guards). guardringgrid
// (60400910) is unmerged: on this cohort-G base
// joinArcGouges (roundJoinDMax), kinkJoinWindows' and
// kinkJoinWindowsOut's gougeRefused, and the roundJoinsOut
// outward guard still full-scan the rest of the boundary
// per arc sample — guardD = min over every rest seg/chord,
// although only the verdict guardD < threshold is read.
// Census on base 7d3a5768 (CPU-ms min-batch, loadavg
// ~20-35; hashes byte-identical base vs guardringgrid
// form on all 17 forms): below-64 blob48 8.491 (guardring
// bbox-scan form 4.772), star24/48seg 29.675 (15.304),
// blob16 2.492 (3.021 — prepared overhead loses at tiny
// n); long-entry longChord256 146.280 (22.023),
// hugeArc256 141.424 (25.326; one r=5000 shallow arc whose
// c±|r| bbox inflates every tree ancestor and whose
// full-circle support defeats the bracket cap), comb64
// 374.198 (58.354; 240-long spine edges fatten ancestors).
// Fix shape: exact threshold scan over a shared prepared
// rest (guardringgrid form: bbox tree best-first +
// support-bound bracket cap, all four mirrors) with the
// §4.1 deltas — bbox tree below 64 entries, tight arc
// bbox (exact arc extent, not c±|r|), long-entry side
// list kept out of the tree, exact arc support bound;
// early exit on dist < threshold; non-finite/unbounded
// rest, sample, or threshold falls back to the verbatim
// full-min scan (a NaN dist poisons Math.min to NaN and
// the sample never refuses — the generator verdict,
// preserved bit-for-bit). Verdict pins below pass on
// base; CPU budgets fail on base.
import { describe, expect, test } from "bun:test";
import { contourFactors, type ClassSeg } from "./segments.ts";

type Pt = { x: number; y: number };

const line = (x1: number, y1: number, x2: number, y2: number): ClassSeg => ({
  kind: "line",
  p1: { x: x1, y: y1 },
  p2: { x: x2, y: y2 },
});

function blob(n: number, r = 60, wob = 0.15): ClassSeg[] {
  const pts: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    const rr = r * (1 + wob * Math.sin(3 * a + 1));
    pts.push({ x: rr * Math.cos(a), y: rr * Math.sin(a) });
  }
  return pts.map((p, i) => line(p.x, p.y, pts[(i + 1) % n]!.x, pts[(i + 1) % n]!.y));
}

function star(n: number, r1 = 60, r2 = 45): ClassSeg[] {
  const pts: Pt[] = [];
  for (let i = 0; i < 2 * n; i++) {
    const a = (Math.PI * i) / n;
    const rr = i % 2 ? r2 : r1;
    pts.push({ x: rr * Math.cos(a), y: rr * Math.sin(a) });
  }
  return pts.map((p, i) =>
    line(p.x, p.y, pts[(i + 1) % pts.length]!.x, pts[(i + 1) % pts.length]!.y),
  );
}

// Wiggly chain closed by ONE long straight edge: the long
// entry's bbox spans the whole shape.
function longChord(n: number): ClassSeg[] {
  const pts: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const a = Math.PI * (1 - i / n);
    const rr = 60 * (1 + 0.12 * Math.sin(9 * a));
    pts.push({ x: rr * Math.cos(a), y: rr * Math.sin(a) });
  }
  const segs: ClassSeg[] = [];
  for (let i = 0; i < n; i++) segs.push(line(pts[i]!.x, pts[i]!.y, pts[i + 1]!.x, pts[i + 1]!.y));
  segs.push(line(pts[n]!.x, pts[n]!.y, pts[0]!.x, pts[0]!.y));
  return segs;
}

// Same chain closed by ONE shallow huge-radius arc
// (r=5000, chord ~120): c±|r| bbox is 10000 wide although
// the arc itself hugs the chord.
function hugeArc(n: number): ClassSeg[] {
  const pts: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const a = Math.PI * (1 - i / n);
    const rr = 60 * (1 + 0.12 * Math.sin(9 * a));
    pts.push({ x: rr * Math.cos(a), y: rr * Math.sin(a) });
  }
  const segs: ClassSeg[] = [];
  for (let i = 0; i < n; i++) segs.push(line(pts[i]!.x, pts[i]!.y, pts[i + 1]!.x, pts[i + 1]!.y));
  const r = 5000;
  const cy = Math.sqrt(r * r - 3600);
  const a0 = (Math.atan2(pts[n]!.y - cy, pts[n]!.x) * 180) / Math.PI;
  const a1 = (Math.atan2(pts[0]!.y - cy, pts[0]!.x) * 180) / Math.PI;
  segs.push({ kind: "arc", c: { x: 0, y: cy }, r, a0, a1 });
  return segs;
}

// Comb: many small teeth on 240-long spine edges.
function comb(teeth: number): ClassSeg[] {
  const pts: Pt[] = [{ x: 0, y: 0 }];
  const w = 240 / teeth;
  for (let i = 0; i < teeth; i++) {
    const x = i * w;
    pts.push(
      { x: x + w * 0.25, y: 0 },
      { x: x + w * 0.25, y: 30 },
      { x: x + w * 0.75, y: 30 },
      { x: x + w * 0.75, y: 0 },
    );
  }
  pts.push({ x: 240, y: 0 }, { x: 240, y: -20 }, { x: 0, y: -20 });
  return pts.map((p, i) => {
    const q = pts[(i + 1) % pts.length]!;
    return line(p.x, p.y, q.x, q.y);
  });
}

function densify(s: ClassSeg, k: number): ClassSeg[] {
  if (s.kind !== "line") return [s];
  const out: ClassSeg[] = [];
  for (let i = 0; i < k; i++) {
    out.push(
      line(
        s.p1.x + ((s.p2.x - s.p1.x) * i) / k,
        s.p1.y + ((s.p2.y - s.p1.y) * i) / k,
        s.p1.x + ((s.p2.x - s.p1.x) * (i + 1)) / k,
        s.p1.y + ((s.p2.y - s.p1.y) * (i + 1)) / k,
      ),
    );
  }
  return out;
}

// kinkstub probe shape, lines densified x64 so the kink
// guards scan a ~255-seg rest / ~256 chords.
function kinkDensified(d: number): ClassSeg[] {
  const t = Math.tan((d * Math.PI) / 180);
  const shape: ClassSeg[] = [
    line(0, 36 * t, 36, 0),
    { kind: "arc", c: { x: 36, y: 4 }, r: 4, a0: -90, a1: 0 },
    line(40, 4, 40 - 36 * t, 40),
    line(40 - 36 * t, 40, 0, 40),
    line(0, 40, 0, 36 * t),
  ];
  return shape.flatMap((s) => densify(s, 64));
}

// Steady-state CPU-ms: warmup + min over batches. The M1
// form (1 warmup, 5 small batches) measured JIT warmup,
// not the guard — blob48 read 4.08 in-test vs 2.1-3.0
// steady-state, hugeArc256 22.9 vs 13.1 — while base
// (8.5/29.7/141.4/374.2) fails every budget at any batch
// size, so RED discrimination is unchanged. Budgets
// unchanged (stabbing_index best-of-k precedent).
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

describe("guard below-64/long verdict pins (v426guardbelowlong)", () => {
  test("blob48 roundJoins exact (below-64 rest)", () => {
    const f = contourFactors(blob(48));
    expect(f.sharp).toBe(6.3125798979465815);
    expect(f.roundJoins.length).toBe(36);
    expect(f.roundJoins[0]).toEqual([0.2806624648143556, 16.578587965520285]);
    expect(f.roundJoins[35]).toEqual([0.2614477113696026, 17.764685881354886]);
    expect(f.roundJoinsOut).toEqual([]);
    expect(f.kinkJoins).toEqual([]);
    expect(f.kinkJoinsOut).toEqual([]);
  }, 120000);

  test("star24 roundJoins + roundJoinsOut exact (48 segs, below-64)", () => {
    const f = contourFactors(star(24));
    expect(f.roundJoins.length).toBe(24);
    expect(f.roundJoins[0]).toEqual([2.412189615160187, 6.914581298828125]);
    expect(f.roundJoinsOut.length).toBe(24);
    expect(f.roundJoinsOut[0]).toEqual([2.412189615160187, 8.9357666015625]);
  }, 120000);

  test("longChord256 roundJoins exact (one long entry)", () => {
    const f = contourFactors(longChord(256));
    expect(f.sharp).toBe(6.362793874745481);
    expect(f.roundJoins.length).toBe(169);
    expect(f.roundJoins[0]).toEqual([0.02487000334837392, 2.738742065429688]);
    expect(f.roundJoins[168]).toEqual([0.7573991195858347, 0.845379638671875]);
    expect(f.roundJoinsOut).toEqual([]);
  }, 120000);

  test("hugeArc256 roundJoins + roundJoinsOut exact (r=5000 arc)", () => {
    const f = contourFactors(hugeArc(256));
    expect(f.sharp).toBe(-5.459741938279582);
    expect(f.roundJoins.length).toBe(167);
    expect(f.roundJoins[0]).toEqual([0.02487000334837392, 11.825798034667969]);
    expect(f.roundJoinsOut.length).toBe(30);
    expect(f.roundJoinsOut[0]).toEqual([0.02487000334837392, 0.45777282714843753]);
  }, 120000);

  test("densified kink12.5 windows exact (kink + kinkOut guards)", () => {
    const f = contourFactors(kinkDensified(12.5));
    expect(f.kinkJoins).toEqual([
      [0.21816615649929116, 1.3685153792612255, 2.205105781555176],
      [0.21816615649929263, 1.3685153792612255, 2.205105781555176],
    ]);
    expect(f.kinkJoinsOut).toEqual([
      [0.21816615649929116, 2.0900224754586816, 9999],
      [0.21816615649929263, 2.0900224754586816, 9999],
    ]);
  }, 120000);

  test("hostile/degenerate: NaN seg, huge rect, empty, lone line", () => {
    const nanForm: ClassSeg[] = [
      line(0, 0, 100, 0),
      line(100, 0, 100, 60),
      line(NaN, 60, 0, 60),
      line(0, 60, 0, 0),
    ];
    expect(contourFactors(nanForm).sharp).toBe(2 * Math.PI);
    expect(contourFactors(nanForm).roundJoins).toEqual([]);
    const huge: ClassSeg[] = [
      line(0, 0, 1e6, 0),
      line(1e6, 0, 1e6, 6e5),
      line(1e6, 6e5, 0, 6e5),
      line(0, 6e5, 0, 0),
    ];
    expect(contourFactors(huge).roundJoins).toEqual([
      [Math.PI / 2, 300000.1],
      [Math.PI / 2, 300000.1],
      [Math.PI / 2, 300000.1],
      [Math.PI / 2, 300000.1],
    ]);
    expect(contourFactors([]).sharp).toBe(0);
    expect(contourFactors([line(0, 0, 10, 0)]).roundJoins).toEqual([]);
  });

  test("cross-shift: repeat byte-identical, input unmutated", () => {
    const segs = hugeArc(64);
    const before = JSON.stringify(segs);
    const a = contourFactors(segs);
    const b = contourFactors(segs);
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    expect(JSON.stringify(segs)).toBe(before);
    expect(a.roundJoins[0]![1]).toBe(9.689524841308595);
  }, 120000);
});

describe("guard below-64/long CPU budgets (v426guardbelowlong)", () => {
  test("star24 contourFactors < 8 CPU-ms (base 29.7, below-64)", () => {
    const segs = star(24);
    expect(cpuMs(() => contourFactors(segs), 10)).toBeLessThan(8);
  }, 120000);

  test("blob48 contourFactors < 3.5 CPU-ms (base 8.5, below-64)", () => {
    const segs = blob(48);
    expect(cpuMs(() => contourFactors(segs), 20)).toBeLessThan(3.5);
  }, 120000);

  test("hugeArc256 contourFactors < 20 CPU-ms (base 141.4, long entry)", () => {
    const segs = hugeArc(256);
    expect(cpuMs(() => contourFactors(segs), 5)).toBeLessThan(20);
  }, 120000);

  test("comb64 contourFactors < 40 CPU-ms (base 374.2, long spine)", () => {
    const segs = comb(64);
    expect(cpuMs(() => contourFactors(segs), 3)).toBeLessThan(40);
  }, 120000);
});
