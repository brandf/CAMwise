// geometry/loops.ts — 2D loops: the shape language every
// 2.5D stage speaks.
//
// A part's cut geometry is a set of closed loops of line and
// arc segments (ts/offset.ts Pt/Seg/Loop, carried over
// verbatim). The classifier produces loops from faces; the
// planner sizes tools against them; the toolpath generator
// offsets them; the DXF writer draws them. One definition here
// means a loop means the same thing in every stage.
//
// Orientation: loops are counter-clockwise for outer contours
// and clockwise for holes (the DXF writer and the offsetter
// both rely on it — see writeDxf / the V4.9 offset port).
// Angles are radians, measured from +X, counter-clockwise;
// an arc's a0 → a1 runs in the ccw direction when ccw is true.

export interface Pt {
  x: number;
  y: number;
}

export type Seg =
  | { kind: "line"; p1: Pt; p2: Pt }
  | { kind: "arc"; c: Pt; r: number; a0: number; a1: number; ccw: boolean };

/** One closed loop on a named layer. */
export interface Loop {
  layer: string;
  segs: Seg[];
  closed: boolean;
}

export const TAU = Math.PI * 2;

/** Angle normalised to [0, 2π). */
export function norm(a: number): number {
  let x = a % TAU;
  if (x < 0) x += TAU;
  return x;
}

export function dist(a: Pt, b: Pt): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** A segment's start point (in its stored direction). */
export function segStart(s: Seg): Pt {
  return s.kind === "line"
    ? s.p1
    : { x: s.c.x + s.r * Math.cos(s.a0), y: s.c.y + s.r * Math.sin(s.a0) };
}

/** A segment's end point (in its stored direction). */
export function segEnd(s: Seg): Pt {
  return s.kind === "line"
    ? s.p2
    : { x: s.c.x + s.r * Math.cos(s.a1), y: s.c.y + s.r * Math.sin(s.a1) };
}

/** The same segment traversed the other way. */
export function segReverse(s: Seg): Seg {
  if (s.kind === "line") return { kind: "line", p1: s.p2, p2: s.p1 };
  return { kind: "arc", c: s.c, r: s.r, a0: s.a1, a1: s.a0, ccw: !s.ccw };
}

// Direction of travel at a segment's start / end (unit tangent).
export function segDirStart(s: Seg): Pt {
  if (s.kind === "line") {
    const L = Math.hypot(s.p2.x - s.p1.x, s.p2.y - s.p1.y);
    return { x: (s.p2.x - s.p1.x) / L, y: (s.p2.y - s.p1.y) / L };
  }
  const a = s.a0 + (s.ccw ? 1 : -1) * 0.001;
  return { x: -Math.sin(a) * (s.ccw ? 1 : -1), y: Math.cos(a) * (s.ccw ? 1 : -1) };
}

export function segDirEnd(s: Seg): Pt {
  if (s.kind === "line") {
    const L = Math.hypot(s.p2.x - s.p1.x, s.p2.y - s.p1.y);
    return { x: (s.p2.x - s.p1.x) / L, y: (s.p2.y - s.p1.y) / L };
  }
  const a = s.a1 - (s.ccw ? 1 : -1) * 0.001;
  return { x: -Math.sin(a) * (s.ccw ? 1 : -1), y: Math.cos(a) * (s.ccw ? 1 : -1) };
}

/** Sampled points along a segment (arcs at 5° steps). */
export function segPoints(s: Seg, maxStepDeg = 5): Pt[] {
  if (s.kind === "line") return [s.p1, s.p2];
  const span = s.ccw ? norm(s.a1 - s.a0) || TAU : -(norm(s.a0 - s.a1) || TAU);
  const n = Math.max(2, Math.ceil(Math.abs(span) / ((maxStepDeg * Math.PI) / 180)));
  const pts: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const a = s.a0 + (span * i) / n;
    pts.push({ x: s.c.x + s.r * Math.cos(a), y: s.c.y + s.r * Math.sin(a) });
  }
  return pts;
}

/** Sampled points along a loop (segment joints once each). */
export function loopPoints(loop: { segs: Seg[] }): Pt[] {
  const pts: Pt[] = [];
  for (const s of loop.segs) {
    const p = segPoints(s);
    pts.push(...p.slice(0, -1));
  }
  return pts;
}

/** Signed shoelace area of a point list (positive = CCW). */
export function areaOf(pts: Pt[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    const q = pts[(i + 1) % pts.length]!;
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

/** Signed area of a loop (positive = CCW). */
export function loopArea(loop: Loop): number {
  return areaOf(loopPoints(loop));
}

/** True when a loop winds counter-clockwise. */
export function loopIsCcw(loop: Loop): boolean {
  return loopArea(loop) > 0;
}

// Split a closed chain at its one proper crossing: a bowtie
// outline's crossing is interior to both segments, so endpoint
// chaining never sees a junction and the chain stays a single
// self-crossing loop whose signed area is the difference of
// the lobes — a symmetric bowtie cancels to zero and the
// sliver filter below would drop the whole outline. Each lobe
// between the crossing's two passes is a loop in its own
// right. Exactly one proper line-line crossing only: a
// multi-crossing chain (pentagram) needs planar subdivision —
// naive recursive splitting overlaps — and an arc-involved
// crossing needs arc intersection; both return null and stay
// unchanged. A crossing within the 0.01 chaining tolerance of
// a vertex is not proven proper (point-touch territory).
function splitCrossedChain(chain: Seg[]): Seg[][] | null {
  const n = chain.length;
  let found: { i: number; j: number; x: Pt } | null = null;
  for (let i = 0; i < n; i++) {
    const a = chain[i]!;
    if (a.kind !== "line") continue;
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const b = chain[j]!;
      if (b.kind !== "line") continue;
      // bbox reject before the intersection solve
      if (
        Math.max(a.p1.x, a.p2.x) < Math.min(b.p1.x, b.p2.x) ||
        Math.max(b.p1.x, b.p2.x) < Math.min(a.p1.x, a.p2.x) ||
        Math.max(a.p1.y, a.p2.y) < Math.min(b.p1.y, b.p2.y) ||
        Math.max(b.p1.y, b.p2.y) < Math.min(a.p1.y, a.p2.y)
      ) {
        continue;
      }
      const rx = a.p2.x - a.p1.x;
      const ry = a.p2.y - a.p1.y;
      const sx = b.p2.x - b.p1.x;
      const sy = b.p2.y - b.p1.y;
      const den = rx * sy - ry * sx;
      if (!Number.isFinite(den) || den === 0) continue;
      const t = ((b.p1.x - a.p1.x) * sy - (b.p1.y - a.p1.y) * sx) / den;
      const u = ((b.p1.x - a.p1.x) * ry - (b.p1.y - a.p1.y) * rx) / den;
      if (!(t > 0 && t < 1 && u > 0 && u < 1)) continue;
      const x = { x: a.p1.x + t * rx, y: a.p1.y + t * ry };
      if (
        dist(x, a.p1) < 0.01 ||
        dist(x, a.p2) < 0.01 ||
        dist(x, b.p1) < 0.01 ||
        dist(x, b.p2) < 0.01
      ) {
        continue;
      }
      if (found) return null;
      found = { i, j, x };
    }
  }
  if (!found) return null;
  const { i, j, x } = found;
  const si = chain[i] as Extract<Seg, { kind: "line" }>;
  const sj = chain[j] as Extract<Seg, { kind: "line" }>;
  // Rotated to start at an original vertex, not the crossing:
  // downstream nesting probes a loop's first point, and the
  // crossing lies on the sibling lobe's boundary, where ray
  // casting counts it inside and the lobe groups as an island
  // of its sibling.
  const lobeA: Seg[] = [
    ...chain.slice(i + 1, j),
    { kind: "line", p1: sj.p1, p2: x },
    { kind: "line", p1: x, p2: si.p2 },
  ];
  const lobeB: Seg[] = [
    ...chain.slice(j + 1),
    ...chain.slice(0, i),
    { kind: "line", p1: si.p1, p2: x },
    { kind: "line", p1: x, p2: sj.p2 },
  ];
  return [lobeA, lobeB];
}

// Ray casting with a boundary-aware probe: the first sampled
// point not on the other loop's boundary decides containment
// (a split lobe's first point is the crossing, which lies on
// its sibling lobe's boundary, where ray casting is
// arbitrary). Local to the assembler — offset.ts owns the
// shared nesting probe.
function lobeInsideLoop(pts: Pt[], poly: Pt[]): boolean {
  const onBoundary = (p: Pt): boolean =>
    poly.some((a, k) => {
      const b = poly[(k + 1) % poly.length]!;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const l2 = dx * dx + dy * dy;
      const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
      return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy)) < 0.01;
    });
  const p = pts.find((q) => !onBoundary(q)) ?? pts[0]!;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

/** Chain a layer's segments into loops (the toolpath
 * generator's loop assembly). At a junction (degree > 2) the
 * straightest continuation wins — a slot's two walls meet at
 * the end cap, and the first-match choice turns back along the
 * other wall (sliver loop). A closed chain enclosing no area
 * is not a feature: a duplicated segment builds an out-and-back
 * sliver (eight_parts P07 pocket's y=30 midline appears twice
 * in the DXF) — dropped here. A closed chain with exactly one
 * proper crossing is a bowtie: split at the crossing and
 * orient each lobe by nesting parity (even depth CCW outer,
 * odd depth CW island — the convention at the top of this
 * file), since the chain traverses one lobe against the
 * other's winding. The returned loops carry layer "" — the
 * caller stamps the layer name on. */
export function assemble(segs: Seg[]): Loop[] {
  const loops: Loop[] = [];
  // Candidate generation (v426assemblegrid): the historical
  // per-step scan of every unused segment (plus shift/splice
  // removals) is O(n^2) per layer. A segment is a candidate
  // iff an endpoint lies within 0.01 of the chain end, so a
  // uniform endpoint grid (cell 0.02 > 0.01: any endpoint
  // within 0.01 sits in the 3x3 cells around the chain end)
  // is a candidate superset; the exact dist filter, family
  // (original-index) candidate order, straightest sort and
  // first-unused chain order are verbatim, so the loops are
  // identical. Small / non-finite / huge-coordinate inputs
  // keep the verbatim scan (NaN poison semantics included).
  const starts = segs.map(segStart);
  const ends = segs.map(segEnd);
  const gridOk = segs.length > 64 && starts.every((p, i) =>
    Number.isFinite(p.x) && Number.isFinite(p.y) &&
    Number.isFinite(ends[i]!.x) && Number.isFinite(ends[i]!.y) &&
    Math.abs(p.x) <= 1e7 && Math.abs(p.y) <= 1e7 &&
    Math.abs(ends[i]!.x) <= 1e7 && Math.abs(ends[i]!.y) <= 1e7);
  const cell = 0.02;
  const buckets = new Map<string, number[]>();
  if (gridOk) {
    const put = (p: Pt, i: number): void => {
      const k = `${Math.floor(p.x / cell)},${Math.floor(p.y / cell)}`;
      const b = buckets.get(k);
      if (b) b.push(i); else buckets.set(k, [i]);
    };
    for (let i = 0; i < segs.length; i++) { put(starts[i]!, i); put(ends[i]!, i); }
  }
  const used = new Array<boolean>(segs.length).fill(false);
  const seen = new Int32Array(segs.length);
  let seenStamp = 0;
  let remaining = segs.length;
  let firstUnused = 0;
  const assembleCandidates = (end: Pt): number[] => {
    const cands: number[] = [];
    if (!gridOk) {
      for (let i = 0; i < segs.length; i++) {
        if (!used[i] && (dist(starts[i]!, end) < 0.01 || dist(ends[i]!, end) < 0.01)) cands.push(i);
      }
      return cands;
    }
    seenStamp++;
    const cx = Math.floor(end.x / cell), cy = Math.floor(end.y / cell);
    for (let i = cx - 1; i <= cx + 1; i++) {
      for (let j = cy - 1; j <= cy + 1; j++) {
        for (const idx of buckets.get(`${i},${j}`) ?? []) {
          if (used[idx] || seen[idx] === seenStamp) continue;
          seen[idx] = seenStamp;
          if (dist(starts[idx]!, end) < 0.01 || dist(ends[idx]!, end) < 0.01) cands.push(idx);
        }
      }
    }
    cands.sort((a, b) => a - b);
    return cands;
  };
  while (remaining > 0) {
    while (used[firstUnused]) firstUnused++;
    const firstIdx = firstUnused;
    used[firstIdx] = true;
    remaining--;
    const chain: Seg[] = [segs[firstIdx]!];
    let closed = false;
    for (let guard = 0; guard < 10000; guard++) {
      const end = segEnd(chain[chain.length - 1]!);
      if (dist(end, segStart(chain[0]!)) < 0.01) {
        closed = true;
        break;
      }
      const cands = assembleCandidates(end);
      if (!cands.length) break;
      const dir = segDirEnd(chain[chain.length - 1]!);
      cands.sort((a, b) => {
        const sa = segs[a]!;
        const sb = segs[b]!;
        const da = dist(starts[a]!, end) < 0.01 ? segDirStart(sa) : { x: -segDirEnd(sa).x, y: -segDirEnd(sa).y };
        const db = dist(starts[b]!, end) < 0.01 ? segDirStart(sb) : { x: -segDirEnd(sb).x, y: -segDirEnd(sb).y };
        // straightest = largest dot product with current direction
        return db.x * dir.x + db.y * dir.y - (da.x * dir.x + da.y * dir.y);
      });
      const pick = cands[0]!;
      used[pick] = true;
      remaining--;
      const s = segs[pick]!;
      chain.push(dist(starts[pick]!, end) < 0.01 ? s : segReverse(s));
    }
    loops.push({ layer: "", segs: chain, closed });
  }
  const split = new Set<Loop>();
  const expanded: Loop[] = [];
  for (const loop of loops) {
    const lobes = loop.closed ? splitCrossedChain(loop.segs) : null;
    if (!lobes) {
      expanded.push(loop);
      continue;
    }
    for (const segs of lobes) {
      const lobe: Loop = { layer: "", segs, closed: true };
      split.add(lobe);
      expanded.push(lobe);
    }
  }
  const kept = expanded.filter((l) => !l.closed || Math.abs(areaOf(loopPoints(l))) > 1e-6);
  for (const lobe of kept) {
    if (!split.has(lobe)) continue;
    const pts = loopPoints(lobe);
    const depth = kept.filter(
      (other) => other !== lobe && other.closed && lobeInsideLoop(pts, loopPoints(other)),
    ).length;
    const area = areaOf(pts);
    if ((depth % 2 === 0 && area < 0) || (depth % 2 === 1 && area > 0)) {
      lobe.segs = [...lobe.segs].reverse().map((s) => segReverse(s));
    }
  }
  return kept;
}

// The loop helpers (signed area, winding, offsetting, the
// classifier's loop builder) land with the ports that own them:
// loopArea / loopIsCcw, the segment helpers, and the loop
// assembler landed with the DXF reader + signature (V4.9); the
// offsetter lands with the toolpath port (V4.10). This file is
// the shape plus the helpers every stage shares.
//
// The assembler is a faithful port of ts/offset.ts (the V3.1
// toolpath generator's loop assembly): the same 0.01 mm chaining
// tolerance and sliver filter — so a loop assembled here is the
// loop the generator assembled there. The downstream ARC-span
// repair was retired in V4.26: current classifier DXFs carry true
// ARC spans, and the five bench jobs need zero repairs. The only
// other difference is the debug trace (ts/offset.ts reads
// process.env.TOOLPATHS_DEBUG); the library has no tracing
// hook — a future port can add diagnostics if it needs them.
