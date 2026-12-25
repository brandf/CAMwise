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

// Split a closed chain at a repeated vertex: two lobes
// touching at one point (pinch/tangent, no proper crossing)
// chain straightest-through the junction into a figure-eight
// whose lobe areas cancel, and the zero-area filter below
// would drop the whole outline. Each lobe between repeated
// vertices is a loop in its own right. Returns null when the
// chain has no repeated vertex (the ordinary case, untouched).
// A split is only proven when BOTH lobes survive the sliver
// filter below (|area| > 1e-6 on loopPoints, the filter's own
// measure): a hairline strip's inner and outer corners sit
// within the 0.01 tolerance of each other (the notch L island,
// 0.001 thick, corners 0.0014 apart) without being a pinch —
// splitting there made a 2-segment rest lobe of area 0 that
// the filter dropped, mutilating the island to its vertical
// strip and gouging the finish contour into the notch wall
// (batch4 fullpass: notch finish 36 -> 30 moves). A degenerate
// candidate pair is skipped and the search continues, so a
// true pinch elsewhere in the chain still splits.
// The expand-both-sides search is exponential when many
// vertices repeat and no split survives (a hairline strip
// retraced, or near-coincident outlines chained out-and-back
// — fresh kookabus GUIDE_SIDE_B hung assemble >600 s,
// v428kookabuschecka). A shared work budget bounds it:
// exhausting the budget returns null (chain unsplit, the
// sliver filter still applies) instead of hanging. Genuine
// pinch chains split within a few dozen expansions.
function splitPinchedChain(
  chain: Seg[],
  budget: { left: number } = { left: 8192 },
): Seg[][] | null {
  if (budget.left <= 0) return null;
  const verts = chain.map((s) => segStart(s));
  const survives = (segs: Seg[]): boolean =>
    Math.abs(areaOf(loopPoints({ segs }))) > 1e-6;
  for (let i = 0; i < verts.length; i++) {
    for (let j = i + 2; j < verts.length; j++) {
      if (i === 0 && j === verts.length - 1) continue;
      if (!Number.isFinite(verts[i]!.x + verts[i]!.y)) continue;
      if (dist(verts[i]!, verts[j]!) >= 0.01) continue;
      if (--budget.left < 0) return null;
      const lobe = chain.slice(i, j);
      const rest = [...chain.slice(j), ...chain.slice(0, i)];
      // Expand first: a side holding further pinches has
      // cancelling signed area (three corner-touching squares)
      // yet every expanded lobe survives.
      const expand = (c: Seg[]): Seg[][] => splitPinchedChain(c, budget) ?? [c];
      const lobes = [...expand(lobe), ...expand(rest)];
      if (!lobes.every(survives)) continue;
      return lobes;
    }
  }
  return null;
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
 * proper crossing is a bowtie, and a chain revisiting a
 * vertex is point-touching lobes: split and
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
  // Crossed chains: >=2 proper crossings subdivide into
  // odd-winding faces (v426multicrossassemble); exactly-one
  // crossing splits into its two lobes (v426bowtieassemble).
  const split = new Set<Loop>();
  const expanded: Loop[] = [];
  const faces: { pts: Pt[]; probe: Pt }[] = [];
  for (const loop of loops) {
    const multi = loop.closed ? splitMultiCrossed(loop.segs) : null;
    if (multi) {
      for (const pts of multi) faces.push({ pts, probe: faceProbe(pts) });
      continue;
    }
    const lobes = loop.closed ? (splitPinchedChain(loop.segs) ?? splitCrossedChain(loop.segs)) : null;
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
    ).length + faces.filter((fc) => lobeInsideLoop(pts, fc.pts)).length;
    const area = areaOf(pts);
    if ((depth % 2 === 0 && area < 0) || (depth % 2 === 1 && area > 0)) {
      lobe.segs = [...lobe.segs].reverse().map((sg) => segReverse(sg));
    }
  }
  for (const fc of faces) {
    let depth = 0;
    for (const l of kept) if (pointInLoop(fc.probe, l)) depth++;
    for (const g of faces) {
      if (g !== fc && pointInPolygon(fc.probe, g.pts)) depth++;
    }
    const pts = depth % 2 ? [...fc.pts].reverse() : fc.pts;
    kept.push({
      layer: "",
      closed: true,
      segs: pts.map((p, j) => ({ kind: "line" as const, p1: p, p2: pts[(j + 1) % pts.length]! })),
    });
  }
  return kept;
}

/** Odd-winding faces (CCW point cycles) of a closed all-line
 * chain with >= 2 proper crossings, or null to leave the
 * chain exactly as chained. Edges split at the crossings,
 * faces walk the half-edge graph keeping the face on the
 * left, and winding numbers BFS outward from the outer face
 * across each original-direction sub-edge (left face winds
 * one more than right). Even-winding faces are holes in the
 * even-odd reading and drop out. */
function splitMultiCrossed(segs: Seg[]): Pt[][] | null {
  const n = segs.length;
  if (n < 5 || segs.some((s) => s.kind !== "line")) return null;
  const v: Pt[] = segs.map((s) => (s as { p1: Pt }).p1);
  if (v.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y))) return null;
  const edge = (i: number): [Pt, Pt] => [v[i]!, v[(i + 1) % n]!];
  const nodes: Pt[] = [...v];
  const splits: { t: number; node: number }[][] = v.map(() => []);
  const crossings: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const [a, b] = edge(i);
    if (dist(a, b) < 1e-9) return null;
    for (let j = i + 1; j < n; j++) {
      if (j === i + 1 || (i === 0 && j === n - 1)) continue;
      const [c, d] = edge(j);
      if (
        Math.max(a.x, b.x) < Math.min(c.x, d.x) ||
        Math.max(c.x, d.x) < Math.min(a.x, b.x) ||
        Math.max(a.y, b.y) < Math.min(c.y, d.y) ||
        Math.max(c.y, d.y) < Math.min(a.y, b.y)
      ) {
        continue;
      }
      const r = { x: b.x - a.x, y: b.y - a.y };
      const s = { x: d.x - c.x, y: d.y - c.y };
      const den = r.x * s.y - r.y * s.x;
      if (Math.abs(den) < 1e-12) {
        // Parallel: collinear overlap/touch is degenerate.
        const off = (c.x - a.x) * r.y - (c.y - a.y) * r.x;
        if (Math.abs(off) >= 1e-9) continue;
        const len2 = r.x * r.x + r.y * r.y;
        const tc = ((c.x - a.x) * r.x + (c.y - a.y) * r.y) / len2;
        const td = ((d.x - a.x) * r.x + (d.y - a.y) * r.y) / len2;
        if (Math.max(tc, td) >= 0 && Math.min(tc, td) <= 1) return null;
        continue;
      }
      const t = ((c.x - a.x) * s.y - (c.y - a.y) * s.x) / den;
      const u = ((c.x - a.x) * r.y - (c.y - a.y) * r.x) / den;
      if (t < 0 || t > 1 || u < 0 || u > 1) continue;
      // Touching at an endpoint, or a crossing within the
      // chaining tolerance of a vertex: not a proper crossing.
      if (t * dist(a, b) < 0.01 || (1 - t) * dist(a, b) < 0.01) return null;
      if (u * dist(c, d) < 0.01 || (1 - u) * dist(c, d) < 0.01) return null;
      const p = { x: a.x + t * r.x, y: a.y + t * r.y };
      if (crossings.some((q) => dist(p, q) < 0.01)) return null; // concurrent
      crossings.push(p);
      const node = nodes.length;
      nodes.push(p);
      splits[i]!.push({ t, node });
      splits[j]!.push({ t: u, node });
    }
  }
  if (crossings.length < 2) return null;
  // No vertex may repeat or sit on/near a nonadjacent edge.
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (j === i || j === (i + 1) % n || i === (j + 1) % n) continue;
      const [c, d] = edge(j);
      if (
        v[i]!.x < Math.min(c.x, d.x) - 0.01 ||
        v[i]!.x > Math.max(c.x, d.x) + 0.01 ||
        v[i]!.y < Math.min(c.y, d.y) - 0.01 ||
        v[i]!.y > Math.max(c.y, d.y) + 0.01
      ) {
        continue;
      }
      if (pointSegDist(v[i]!, c, d) < 0.01) return null;
    }
  }
  // Sub-edges in original chain direction.
  const sub: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const seq = [i, ...splits[i]!.sort((p, q) => p.t - q.t).map((s) => s.node), (i + 1) % n];
    for (let k = 0; k + 1 < seq.length; k++) sub.push([seq[k]!, seq[k + 1]!]);
  }
  const out = new Map<number, number[]>();
  for (const [a, b] of sub) {
    out.set(a, [...(out.get(a) ?? []), b]);
    out.set(b, [...(out.get(b) ?? []), a]);
  }
  for (const [a, bs] of out) {
    bs.sort(
      (p, q) =>
        Math.atan2(nodes[p]!.y - nodes[a]!.y, nodes[p]!.x - nodes[a]!.x) -
        Math.atan2(nodes[q]!.y - nodes[a]!.y, nodes[q]!.x - nodes[a]!.x),
    );
  }
  // Face on the left: at each node take the outgoing edge
  // preceding the reverse edge in CCW angular order.
  const faces: number[][] = [];
  const leftFace = new Map<string, number>();
  const seen = new Set<string>();
  for (const [a, b] of sub) {
    for (const start of [
      [a, b],
      [b, a],
    ] as [number, number][]) {
      if (seen.has(`${start[0]}>${start[1]}`)) continue;
      const cyc: number[] = [];
      let cur = start;
      while (!seen.has(`${cur[0]}>${cur[1]}`)) {
        seen.add(`${cur[0]}>${cur[1]}`);
        leftFace.set(`${cur[0]}>${cur[1]}`, faces.length);
        cyc.push(cur[0]);
        const bs = out.get(cur[1])!;
        cur = [cur[1], bs[(bs.indexOf(cur[0]) - 1 + bs.length) % bs.length]!];
        if (cyc.length > sub.length * 2) return null;
      }
      faces.push(cyc);
    }
  }
  const areas = faces.map((cyc) => areaOf(cyc.map((i) => nodes[i]!)));
  const outer = areas.indexOf(Math.min(...areas));
  if (areas[outer]! >= 0) return null;
  const wind: (number | null)[] = faces.map(() => null);
  wind[outer] = 0;
  const queue = [outer];
  const adj: [number, number][][] = faces.map(() => []);
  for (const [a, b] of sub) {
    const lf = leftFace.get(`${a}>${b}`)!;
    const rf = leftFace.get(`${b}>${a}`)!;
    adj[lf]!.push([rf, -1]);
    adj[rf]!.push([lf, 1]);
  }
  while (queue.length) {
    const f = queue.pop()!;
    for (const [g, d] of adj[f]!) {
      if (wind[g] === null) {
        wind[g] = wind[f]! + d;
        queue.push(g);
      }
    }
  }
  if (wind.some((w) => w === null)) return null;
  const odd: Pt[][] = [];
  faces.forEach((cyc, fi) => {
    if (Math.abs(wind[fi]!) % 2 !== 1 || areas[fi]! <= 1e-6) return;
    // Start at an original vertex when the face has one:
    // downstream nesting probes the first point, and a
    // crossing lies on a sibling face's boundary.
    const rot = cyc.findIndex((i) => i < n);
    const seq = rot > 0 ? [...cyc.slice(rot), ...cyc.slice(0, rot)] : cyc;
    odd.push(seq.map((i) => nodes[i]!));
  });
  return odd.length ? odd : null;
}

function pointSegDist(p: Pt, a: Pt, b: Pt): number {
  const r = { x: b.x - a.x, y: b.y - a.y };
  const len2 = r.x * r.x + r.y * r.y;
  const t = len2 ? Math.max(0, Math.min(1, ((p.x - a.x) * r.x + (p.y - a.y) * r.y) / len2)) : 0;
  return Math.hypot(p.x - (a.x + t * r.x), p.y - (a.y + t * r.y));
}

/** A point strictly inside a CCW face cycle (ear centroid). */
function faceProbe(pts: Pt[]): Pt {
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    const c = pts[(i + 2) % pts.length]!;
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (cross <= 0) continue;
    const probe = { x: (a.x + b.x + c.x) / 3, y: (a.y + b.y + c.y) / 3 };
    if (pointInPolygon(probe, pts)) return probe;
  }
  return pts[0]!;
}

function pointInPolygon(p: Pt, pts: Pt[]): boolean {
  for (let i = 0; i < pts.length; i++) {
    if (pointSegDist(p, pts[i]!, pts[(i + 1) % pts.length]!) < 1e-9) return false;
  }
  let inside = false;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

function pointInLoop(p: Pt, loop: Loop): boolean {
  return pointInPolygon(p, loopPoints(loop));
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
