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

/** Chain a layer's segments into loops (the toolpath
 * generator's loop assembly). At a junction (degree > 2) the
 * straightest continuation wins — a slot's two walls meet at
 * the end cap, and the first-match choice turns back along the
 * other wall (sliver loop). A closed chain enclosing no area
 * is not a feature: a duplicated segment builds an out-and-back
 * sliver (eight_parts P07 pocket's y=30 midline appears twice
 * in the DXF) — dropped here. The returned loops carry
 * layer "" — the caller stamps the layer name on. */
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
  return loops.filter((l) => !l.closed || Math.abs(areaOf(loopPoints(l))) > 1e-6);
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
