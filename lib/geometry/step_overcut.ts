// geometry/step_overcut.ts — F13 step-boundary overcut geometry.
//
// A pocket edge shared with a deeper removal region (a deeper
// pocket or a through-cut profile) is overcut: the pocket's
// cutting loop extends across that edge by up to the tool radius,
// so the tool's cutting edge sweeps the step corner clean instead
// of leaving the round tool's fillet (Brandon, live use Dec 1,
// 2026: staircase pockets left a fillet at the top stair's edge
// that he had to sand off). NEVER into solid part material: the
// overcut region must be a subset of a region a deeper operation
// removes — the extension is capped by the deeper region's extent
// along the edge's outward normal, so the tool disc never crosses
// the deeper region's far wall. Distinct from B24's overcut (a
// too-big tool in a narrow pocket to avoid a tool change, capped
// 1.0 mm/side): F13 is a BOUNDARY overcut, up to one tool radius,
// into an adjacent deeper region. Both are reported, never silent.
//
// The annular case is the island rule: the shared boundary (the
// blue circle of test/f13_step_circles.step) is the deeper
// annular pocket's ISLAND loop, so a deeper pocket contributes
// its outer loop AND its island loops as boundaries, and
// containment is outer-minus-islands. The march stops at the
// annulus's far wall (the orange circle), never past it.
//
// This module is the one implementation shared by the toolpath
// generator (lib/execution/toolpaths.ts, which applies it to the
// k=0 ring) and the planner's manifest mirror
// (lib/pipeline/toolplan.ts, which carries it to the VCarve
// gadget as `# overcut:` lines) — the V3 Python mirror is not
// duplicated here.

import {
  TAU,
  areaOf,
  dist,
  loopPoints,
  norm,
  segReverse,
  type Loop,
  type Pt,
  type Seg,
} from "./loops.ts";
import { distToLoop, loopInsideLoop, nestingDepth, pointInLoop } from "./offset.ts";

/** One deeper removal region: a pocket outer loop with its island
 * loops (containment is outer-minus-islands), or one closed
 * profile loop (no islands — a profile's inner slots are removal
 * regions in their own right). Points are sampled loop outlines. */
export type StepDeeperRegion = { name: string; pts: Pt[]; islands?: Pt[][] };

export interface StepOvercutResult {
  /** The loop re-split at shared-interval boundaries (CCW). */
  segs: Seg[];
  /** Per segment, the ring's inward distance from that edge:
   * min(wallOff, overcutDepth) is the k=0 ring offset there;
   * Infinity means no overcut on that segment. */
  overcutDepth: number[];
  /** Names of the deeper regions actually overcut into. */
  into: string[];
}

/** Group a layer's loops into outer loops (even nesting depth)
 * with their islands (odd depth), by containment — the same
 * grouping the generator's pocketGeometry uses, shared here so
 * the generator and the manifest mirror build identical deeper
 * regions from the same outlines. Open loops and orphan islands
 * contribute nothing. */
export function groupLoopsByNesting(
  loops: Loop[],
): { loop: Loop; pts: Pt[]; islands: { loop: Loop; pts: Pt[] }[] }[] {
  const pts = loops.map((l) => loopPoints(l));
  const depths = nestingDepth(loops, pts);
  const outers: { loop: Loop; pts: Pt[]; islands: { loop: Loop; pts: Pt[] }[] }[] = [];
  loops.forEach((loop, i) => {
    if (loop.closed && depths[i]! % 2 === 0) outers.push({ loop, pts: pts[i]!, islands: [] });
  });
  loops.forEach((loop, i) => {
    if (!loop.closed || depths[i]! % 2 === 0) return;
    let parent: (typeof outers)[number] | null = null;
    for (const o of outers) {
      if (
        loopInsideLoop(pts[i]!, o.pts) &&
        (!parent || Math.abs(areaOf(o.pts)) < Math.abs(areaOf(parent.pts)))
      ) {
        parent = o;
      }
    }
    if (parent) parent.islands.push({ loop, pts: pts[i]! });
  });
  return outers;
}

/** The deeper removal regions one layer contributes: a deeper
 * pocket contributes each outer loop with its islands; a profile
 * contributes ALL its closed loops (its inner slots are removal
 * regions too, unlike pocket islands). */
export function stepDeeperRegions(
  name: string,
  loops: Loop[],
  operation: "pocket" | "profile",
): StepDeeperRegion[] {
  if (operation === "profile") {
    return loops
      .filter((l) => l.closed)
      .map((l) => ({ name, pts: loopPoints(l) }));
  }
  return groupLoopsByNesting(loops).map((outer) => ({
    name,
    pts: outer.pts,
    islands: outer.islands.map((isl) => isl.pts),
  }));
}

// A sample counts as lying on a deeper region's boundary within
// this; extents are marched in steps of this size, and shared
// intervals are split at crossings bisected to ~0.05 mm.
const STEP_OVERCUT_TOL_MM = 0.02;
const STEP_OVERCUT_SAMPLE_MM = 1.0;
const STEP_OVERCUT_MARCH_MM = 0.02;

// Keep-all edge grid over one sampled polygon outline
// (v426stepextentindex): stepExtent only ever asks threshold /
// boolean questions of an outline — distToLoop(p, pts) <= tol
// (or > tol) and pointInLoop(p, pts) — but answered them with
// exact scans over every point, per sample x region x march
// step. The grid answers the same booleans from candidate
// edges only, replicating the exact per-edge arithmetic, so
// results are byte-identical. Only dense outlines are indexed
// (>= 64 pts, all coords finite within +-1e6); anything else
// returns null and the caller keeps the exact base scan on the
// live points, so hostile NaN/inf/extreme behaviour is
// verbatim. Edges covering > 64 cells go to a big list scanned
// on every query — keep-all, nothing dropped.
interface StepExtentIndex {
  // Edge j snapshot: pts[j] -> pts[(j + 1) % n] (distToLoop
  // orientation), [x1, y1, x2, y2] per edge.
  coords: Float64Array;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  nx: number;
  ny: number;
  cellW: number;
  cellH: number;
  // CSR cell lists of edge indices (near queries).
  cellStart: Int32Array;
  cellEdges: Int32Array;
  big: number[];
  // Separate CSR for ray-cast (inside) queries: an edge can
  // toggle only for p.y in [minY, maxY), so horizontal edges
  // are excluded and y-ranges are unexpanded — a subdivided
  // rectangle's long horizontal sides then cost nothing per
  // march step instead of filling every row cell.
  insideCellStart: Int32Array;
  insideCellEdges: Int32Array;
  bigInside: number[];
  stamp: Int32Array;
  stampCur: number;
}

const STEP_EXTENT_INDEX_MIN_PTS = 64;
const STEP_EXTENT_INDEX_CAP = 1e6;

function stepExtentIndex(pts: Pt[]): StepExtentIndex | null {
  const n = pts.length;
  if (n < STEP_EXTENT_INDEX_MIN_PTS) return null;
  const coords = new Float64Array(n * 4);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let j = 0; j < n; j++) {
    const a = pts[j]!, b = pts[(j + 1) % n]!;
    if (
      !Number.isFinite(a.x) || !Number.isFinite(a.y) ||
      Math.abs(a.x) > STEP_EXTENT_INDEX_CAP || Math.abs(a.y) > STEP_EXTENT_INDEX_CAP
    ) {
      return null;
    }
    coords[j * 4] = a.x;
    coords[j * 4 + 1] = a.y;
    coords[j * 4 + 2] = b.x;
    coords[j * 4 + 3] = b.y;
    if (a.x < minX) minX = a.x;
    if (a.y < minY) minY = a.y;
    if (a.x > maxX) maxX = a.x;
    if (a.y > maxY) maxY = a.y;
  }
  const w = maxX - minX, h = maxY - minY;
  const target = Math.min(n, 16384);
  const aspect = w > 0 && h > 0 ? w / h : 1;
  const nx = Math.max(1, Math.min(512, Math.round(Math.sqrt(target * aspect))));
  const ny = Math.max(1, Math.min(512, Math.round(target / nx)));
  const cellW = w > 0 ? w / nx : 1;
  const cellH = h > 0 ? h / ny : 1;
  // Insertion expands each edge AABB by the boundary tolerance
  // (plus slack): a point within tol of the edge then lies in a
  // cell the edge was inserted into, and a ray-cast straddling
  // edge is in the query row at a column >= the query column.
  const exp = STEP_OVERCUT_TOL_MM + 1e-6;
  const colOf = (x: number): number =>
    Math.max(0, Math.min(nx - 1, Math.floor((x - minX) / cellW)));
  const rowOf = (y: number): number =>
    Math.max(0, Math.min(ny - 1, Math.floor((y - minY) / cellH)));
  const big: number[] = [];
  const ranges = new Int32Array(n * 4);
  for (let j = 0; j < n; j++) {
    const x1 = coords[j * 4]!, y1 = coords[j * 4 + 1]!;
    const x2 = coords[j * 4 + 2]!, y2 = coords[j * 4 + 3]!;
    const c0 = colOf(Math.min(x1, x2) - exp), c1 = colOf(Math.max(x1, x2) + exp);
    const r0 = rowOf(Math.min(y1, y2) - exp), r1 = rowOf(Math.max(y1, y2) + exp);
    if ((c1 - c0 + 1) * (r1 - r0 + 1) > 64) {
      big.push(j);
      ranges[j * 4] = -1;
      continue;
    }
    ranges[j * 4] = c0;
    ranges[j * 4 + 1] = r0;
    ranges[j * 4 + 2] = c1;
    ranges[j * 4 + 3] = r1;
  }
  const buildCsr = (
    edgeRanges: Int32Array,
  ): { start: Int32Array; edges: Int32Array } => {
    const cnt = new Int32Array(nx * ny);
    for (let j = 0; j < n; j++) {
      const c0 = edgeRanges[j * 4]!;
      if (c0 < 0) continue;
      const r0 = edgeRanges[j * 4 + 1]!, c1 = edgeRanges[j * 4 + 2]!, r1 = edgeRanges[j * 4 + 3]!;
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) cnt[r * nx + c]!++;
      }
    }
    const start = new Int32Array(nx * ny + 1);
    for (let i = 0; i < nx * ny; i++) start[i + 1] = start[i]! + cnt[i]!;
    const edges = new Int32Array(start[nx * ny]!);
    const fill = Int32Array.from(start.subarray(0, nx * ny));
    for (let j = 0; j < n; j++) {
      const c0 = edgeRanges[j * 4]!;
      if (c0 < 0) continue;
      const r0 = edgeRanges[j * 4 + 1]!, c1 = edgeRanges[j * 4 + 2]!, r1 = edgeRanges[j * 4 + 3]!;
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) edges[fill[r * nx + c]!++] = j;
      }
    }
    return { start, edges };
  };
  const nearCsr = buildCsr(ranges);
  const insideRanges = new Int32Array(n * 4);
  const bigInside: number[] = [];
  for (let j = 0; j < n; j++) {
    const x1 = coords[j * 4]!, y1 = coords[j * 4 + 1]!;
    const x2 = coords[j * 4 + 2]!, y2 = coords[j * 4 + 3]!;
    if (y1 === y2) {
      insideRanges[j * 4] = -1;
      continue;
    }
    const c0 = colOf(Math.min(x1, x2)), c1 = colOf(Math.max(x1, x2));
    const r0 = rowOf(Math.min(y1, y2)), r1 = rowOf(Math.max(y1, y2));
    if ((c1 - c0 + 1) * (r1 - r0 + 1) > 64) {
      bigInside.push(j);
      insideRanges[j * 4] = -1;
      continue;
    }
    insideRanges[j * 4] = c0;
    insideRanges[j * 4 + 1] = r0;
    insideRanges[j * 4 + 2] = c1;
    insideRanges[j * 4 + 3] = r1;
  }
  const insideCsr = buildCsr(insideRanges);
  return {
    coords, minX, minY, maxX, maxY, nx, ny, cellW, cellH,
    cellStart: nearCsr.start, cellEdges: nearCsr.edges, big,
    insideCellStart: insideCsr.start, insideCellEdges: insideCsr.edges, bigInside,
    stamp: new Int32Array(n), stampCur: 0,
  };
}

// distToLoop(p, pts) <= STEP_OVERCUT_TOL_MM via the index, or
// null when the query point is outside the indexed magnitude
// cap (caller falls back to the exact scan). Per-candidate
// arithmetic replicates offset.ts distToSeg verbatim.
function stepExtentNear(idx: StepExtentIndex, p: Pt): boolean | null {
  if (
    !Number.isFinite(p.x) || !Number.isFinite(p.y) ||
    Math.abs(p.x) > STEP_EXTENT_INDEX_CAP || Math.abs(p.y) > STEP_EXTENT_INDEX_CAP
  ) {
    return null;
  }
  const nearEdge = (j: number): boolean => {
    const ax = idx.coords[j * 4]!, ay = idx.coords[j * 4 + 1]!;
    const bx = idx.coords[j * 4 + 2]!, by = idx.coords[j * 4 + 3]!;
    const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
    let t = L2 ? ((p.x - ax) * dx + (p.y - ay) * dy) / L2 : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(p.x - (ax + t * dx), p.y - (ay + t * dy)) <= STEP_OVERCUT_TOL_MM;
  };
  for (const j of idx.big) if (nearEdge(j)) return true;
  const c = Math.max(0, Math.min(idx.nx - 1, Math.floor((p.x - idx.minX) / idx.cellW)));
  const r = Math.max(0, Math.min(idx.ny - 1, Math.floor((p.y - idx.minY) / idx.cellH)));
  const cell = r * idx.nx + c;
  for (let k = idx.cellStart[cell]!; k < idx.cellStart[cell + 1]!; k++) {
    if (nearEdge(idx.cellEdges[k]!)) return true;
  }
  return false;
}

// pointInLoop(p, pts) via the index, or null over the cap.
// Candidates are the query row's cells from the query column
// rightward plus the big list, stamp-deduped; the predicate
// replicates offset.ts pointInLoop with its a=pts[j+1],
// b=pts[j] orientation, and parity XOR is order-free.
function stepExtentInside(idx: StepExtentIndex, p: Pt): boolean | null {
  if (
    !Number.isFinite(p.x) || !Number.isFinite(p.y) ||
    Math.abs(p.x) > STEP_EXTENT_INDEX_CAP || Math.abs(p.y) > STEP_EXTENT_INDEX_CAP
  ) {
    return null;
  }
  // Outside the y-range (or right of every intersection) the
  // base ray cast toggles nothing.
  if (p.y < idx.minY || p.y >= idx.maxY || p.x > idx.maxX) return false;
  let inside = false;
  const testEdge = (j: number): void => {
    const bx = idx.coords[j * 4]!, by = idx.coords[j * 4 + 1]!;
    const ax = idx.coords[j * 4 + 2]!, ay = idx.coords[j * 4 + 3]!;
    if (ay > p.y !== by > p.y && p.x < ((bx - ax) * (p.y - ay)) / (by - ay) + ax) {
      inside = !inside;
    }
  };
  for (const j of idx.bigInside) testEdge(j);
  if (++idx.stampCur > 2_000_000_000) {
    idx.stamp.fill(0);
    idx.stampCur = 1;
  }
  const cur = idx.stampCur;
  const c0 = Math.max(0, Math.min(idx.nx - 1, Math.floor((p.x - idx.minX) / idx.cellW)));
  const r = Math.max(0, Math.min(idx.ny - 1, Math.floor((p.y - idx.minY) / idx.cellH)));
  for (let c = c0; c < idx.nx; c++) {
    const cell = r * idx.nx + c;
    for (let k = idx.insideCellStart[cell]!; k < idx.insideCellStart[cell + 1]!; k++) {
      const j = idx.insideCellEdges[k]!;
      if (idx.stamp[j] === cur) continue;
      idx.stamp[j] = cur;
      testEdge(j);
    }
  }
  return inside;
}

interface PreparedRegion {
  region: StepDeeperRegion;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  // Snapshot sources the indexes were built from, for the
  // cross-shift refresh in prepareRegion.
  srcPts: Pt[];
  srcIslands: Pt[][] | undefined;
  outerIndex: StepExtentIndex | null;
  islandIndexes: (StepExtentIndex | null)[];
}

const preparedCache = new WeakMap<StepDeeperRegion, PreparedRegion>();

function buildPrepared(region: StepDeeperRegion): PreparedRegion {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const eat = (pts: Pt[]): void => {
    for (const p of pts) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  };
  eat(region.pts);
  for (const isl of region.islands ?? []) eat(isl);
  return {
    region, minX, minY, maxX, maxY,
    srcPts: region.pts,
    srcIslands: region.islands,
    outerIndex: stepExtentIndex(region.pts),
    islandIndexes: (region.islands ?? []).map((isl) => stepExtentIndex(isl)),
  };
}

// True when a snapshot index still matches the live points
// (in-place coord mutation check; unindexed outlines are read
// live by the exact scan and always match).
function indexMatches(idx: StepExtentIndex | null, pts: Pt[]): boolean {
  if (!idx) return true;
  if (pts.length * 4 !== idx.coords.length) return false;
  for (let j = 0; j < pts.length; j++) {
    if (pts[j]!.x !== idx.coords[j * 4] || pts[j]!.y !== idx.coords[j * 4 + 1]) return false;
  }
  return true;
}

// `near` bounds (the pocket loop's bounds expanded by the tool
// radius, when known) gate the O(pts) in-place-mutation
// validation: only a region already adjacent to the loop can
// have its extent read, and base honours in-place mutation
// there; a far region mutated into adjacency stays under the
// pre-existing stale-bbox contract (base skips it too). Array
// replacement / length change always rebuilds (cheap check).
function prepareRegion(
  region: StepDeeperRegion,
  near?: { minX: number; minY: number; maxX: number; maxY: number },
): PreparedRegion {
  let prepared = preparedCache.get(region);
  if (prepared) {
    const islands = region.islands ?? [];
    const srcIslands = prepared.srcIslands ?? [];
    let stale =
      region.pts !== prepared.srcPts ||
      region.pts.length !== prepared.srcPts.length ||
      region.islands !== prepared.srcIslands ||
      islands.length !== srcIslands.length ||
      islands.some((isl, i) => isl !== srcIslands[i] || isl.length !== srcIslands[i]!.length);
    if (
      !stale && near &&
      prepared.maxX >= near.minX && prepared.minX <= near.maxX &&
      prepared.maxY >= near.minY && prepared.minY <= near.maxY
    ) {
      stale =
        !indexMatches(prepared.outerIndex, region.pts) ||
        islands.some((isl, i) => !indexMatches(prepared!.islandIndexes[i]!, isl));
    }
    if (!stale) return prepared;
  }
  prepared = buildPrepared(region);
  preparedCache.set(region, prepared);
  return prepared;
}

// Dense samples along a segment, at most maxStepMm apart, each
// with t = its fraction along the segment (0..1). Lines are
// sampled by length, arcs by sweep.
function stepSamples(s: Seg, maxStepMm: number): { p: Pt; t: number }[] {
  if (s.kind === "line") {
    const L = dist(s.p1, s.p2);
    const n = Math.max(1, Math.ceil(L / maxStepMm));
    const out: { p: Pt; t: number }[] = [];
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      out.push({ p: { x: s.p1.x + (s.p2.x - s.p1.x) * t, y: s.p1.y + (s.p2.y - s.p1.y) * t }, t });
    }
    return out;
  }
  const span = s.ccw ? norm(s.a1 - s.a0) || TAU : -(norm(s.a0 - s.a1) || TAU);
  const n = Math.max(1, Math.ceil((Math.abs(span) * s.r) / maxStepMm));
  const out: { p: Pt; t: number }[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const a = s.a0 + span * t;
    out.push({ p: { x: s.c.x + s.r * Math.cos(a), y: s.c.y + s.r * Math.sin(a) }, t });
  }
  return out;
}

// The outward unit normal at a point on a segment of a CCW loop
// (interior on the left): a line's right normal; an arc's radial
// direction — away from the centre for a CCW arc (interior toward
// the centre), toward the centre for a CW arc (interior away from
// the centre).
function stepOutwardAt(s: Seg, p: Pt): Pt {
  if (s.kind === "line") {
    const L = dist(s.p1, s.p2);
    return { x: (s.p2.y - s.p1.y) / L, y: -(s.p2.x - s.p1.x) / L };
  }
  const dx = p.x - s.c.x, dy = p.y - s.c.y, L = Math.hypot(dx, dy) || 1;
  const sgn = s.ccw ? 1 : -1;
  return { x: (dx / L) * sgn, y: (dy / L) * sgn };
}

// Critical samples beside the 1 mm grid (v426genstepextent, the
// generator half of v426stepextentsample): extent along a segment
// is piecewise-linear between deeper-region vertex projections, so
// its minimum over a sub-segment is at a sub-segment end or just
// inside a vertex projection. Two offsets per side: 1e-4 mm and
// 0.025 mm — the march rides a boundary within the 0.02 tolerance,
// so a sample 1e-4 inside a notch vertex still rides the notch
// edge and reads full extent; the 0.025 sample is past the
// tolerance and caps at the notch face, while the 1e-4 sample
// catches shallow apex forms the wider offset steps over. Vertices
// on the shared boundary itself (outward distance within the
// tolerance) are excluded: they only mark shared-interval ends,
// which the grid + bisection already splits, and a sub-sample
// shared interval is shorter than two tool radii and cannot
// overcut — excluding them keeps dense boundary wires (sampled
// circles/splines) at grid cost. A narrow notch island between grid
// samples (0.18 mm wide at y[50.06,50.24], samples at y=50/51)
// otherwise reads full extent and the ring flies to the edge,
// gouging the notch. Sample just inside each projection (±1e-4 mm
// along the segment) for vertices in the extent band (outward
// distance in [-tol, toolR] — a far wall past toolR cannot cap the
// overcut), thinned to ~512 over the segment for dense
// spline-approximated wires. The grid stays as backstop for
// multi-region extent crossings between critical points.
// Non-finite vertices project to NaN and are filtered by the range
// checks.
function criticalSamples(
  s: Seg,
  prepared: PreparedRegion[],
  toolR: number,
): { p: Pt; t: number }[] {
  const ts: number[] = [];
  const eat = (v: Pt): void => {
    if (s.kind === "line") {
      const L = dist(s.p1, s.p2);
      if (!(L > 0)) return;
      const ux = (s.p2.x - s.p1.x) / L, uy = (s.p2.y - s.p1.y) / L;
      const dx = v.x - s.p1.x, dy = v.y - s.p1.y;
      const sv = dx * ux + dy * uy;
      const d = dx * uy - dy * ux; // outward (right) normal component
      if (!(sv > 0 && sv < L && d > STEP_OVERCUT_TOL_MM && d <= toolR)) return;
      for (const off of [1e-4, 0.025]) {
        ts.push(sv / L - off / L, sv / L + off / L);
      }
    } else {
      const span = s.ccw ? norm(s.a1 - s.a0) || TAU : -(norm(s.a0 - s.a1) || TAU);
      const dx = v.x - s.c.x, dy = v.y - s.c.y;
      const rad = Math.hypot(dx, dy);
      const d = s.ccw ? rad - s.r : s.r - rad;
      if (!(d > STEP_OVERCUT_TOL_MM && d <= toolR)) return;
      const a = Math.atan2(dy, dx);
      const rel = s.ccw ? norm(a - s.a0) : -norm(s.a0 - a);
      const t = rel / span;
      if (!(t > 0 && t < 1)) return;
      for (const off of [1e-4, 0.025]) {
        const eps = off / Math.max(1e-9, s.r * Math.abs(span));
        ts.push(t - eps, t + eps);
      }
    }
  };
  // Bbox guard: a vertex passing eat() lies within toolR of the
  // segment, so a region whose bbox is disjoint from the
  // segment bounds expanded by toolR contributes nothing. NaN
  // bounds never skip (comparisons are false).
  const segMinX = s.kind === "line"
    ? Math.min(s.p1.x, s.p2.x) - toolR
    : s.c.x - Math.abs(s.r) - toolR;
  const segMaxX = s.kind === "line"
    ? Math.max(s.p1.x, s.p2.x) + toolR
    : s.c.x + Math.abs(s.r) + toolR;
  const segMinY = s.kind === "line"
    ? Math.min(s.p1.y, s.p2.y) - toolR
    : s.c.y - Math.abs(s.r) - toolR;
  const segMaxY = s.kind === "line"
    ? Math.max(s.p1.y, s.p2.y) + toolR
    : s.c.y + Math.abs(s.r) + toolR;
  for (const pr of prepared) {
    if (pr.maxX < segMinX || pr.minX > segMaxX || pr.maxY < segMinY || pr.minY > segMaxY) {
      continue;
    }
    for (const v of pr.region.pts) eat(v);
    for (const isl of pr.region.islands ?? []) for (const v of isl) eat(v);
  }
  const inRange = ts.filter((t) => t > 0 && t < 1).sort((a, b) => a - b);
  const stride = Math.max(1, Math.ceil(inRange.length / 512));
  const out: { p: Pt; t: number }[] = [];
  for (let i = 0; i < inRange.length; i += stride) {
    const t = inRange[i]!;
    if (s.kind === "line") {
      out.push({ p: { x: s.p1.x + (s.p2.x - s.p1.x) * t, y: s.p1.y + (s.p2.y - s.p1.y) * t }, t });
    } else {
      const span = s.ccw ? norm(s.a1 - s.a0) || TAU : -(norm(s.a0 - s.a1) || TAU);
      const a = s.a0 + span * t;
      out.push({ p: { x: s.c.x + s.r * Math.cos(a), y: s.c.y + s.r * Math.sin(a) }, t });
    }
  }
  return out;
}

// How far the deeper region extends past a sample point along the
// outward normal (0 when the sample is not on any deeper region's
// boundary). The march rides the boundary (a point on it counts as
// inside), so the extent is the distance to the region's far wall;
// an extent reaching within one march step of the tool radius
// counts as the full radius. `into` names the regions attaining
// the best extent. The extent is sampled at ~1 mm spacing plus
// vertex-projection critical samples (above) and the minimum over
// a sub-segment is taken.
//
// Boundary-riding alone creates no shared interval
// (v426tangentialmarch): a sample whose outward march runs
// tangentially along the deeper boundary — the notch corner of a
// full-height sibling, a corner-touch region, a tangent disc —
// never enters the region, yet the boundary-counts-as-inside
// march measured full extent and invented a shared interval that
// split the segment (a 0.0156 mm piece beside the corner,
// offsetLoop null, the finish skipped whole). With
// `strictEntryGate`, a march attains extent only if it enters the
// region's strict interior — inside the outer loop, outside every
// island, off every boundary — within the on-boundary tolerance
// plus one march step (a sample may sit up to the tolerance
// outside the region, so entry can take that long; a tangential
// march is still on the boundary then, and a shallow exit never
// enters). The gate is an existence check per shared interval /
// arc, not a per-sample extent: the endpoints of a genuine shared
// interval are themselves tangential (the corner sample marches
// along the region's perpendicular edge), so gating every sample
// would truncate genuine intervals at their corners and split
// them instead. Interval bounds, extents and depths keep the
// ungated measurement byte-identical; an interval in which no
// march strictly enters is not shared at all.
function stepExtent(
  p: Pt,
  n: Pt,
  deeper: PreparedRegion[],
  toolR: number,
  strictEntryGate = false,
): { extent: number; into: string[] } {
  const per: { extent: number; name: string }[] = [];
  for (const prepared of deeper) {
    const region = prepared.region;
    // A sample can only lie on this region's boundary inside its
    // bounding box (islands included); skip the distance work for
    // the many non-adjacent regions a job carries.
    if (
      p.x < prepared.minX - STEP_OVERCUT_TOL_MM ||
      p.x > prepared.maxX + STEP_OVERCUT_TOL_MM ||
      p.y < prepared.minY - STEP_OVERCUT_TOL_MM ||
      p.y > prepared.maxY + STEP_OVERCUT_TOL_MM
    ) {
      continue;
    }
    // A sample lies on a deeper region's boundary when it is on the
    // outer loop OR on any island loop (F13 circles: the blue circle
    // is the deeper annular pocket's island, and the annulus
    // surrounds it — the island's boundary IS adjacent to the
    // removal region). The march counts a point as inside the
    // removal region when it is inside the outer polygon (or on its
    // boundary) and NOT strictly inside any island polygon — outer
    // minus islands. A point on an island boundary counts as inside
    // (the march rides it); the island's interior is solid, so a
    // march heading into it stops within one march step, which is
    // below the shared tolerance and cannot fire an overcut.
    const islands = region.islands ?? [];
    const nearOf = (idx: StepExtentIndex | null, pts: Pt[], q: Pt): boolean =>
      (idx ? stepExtentNear(idx, q) : null) ?? distToLoop(q, pts) <= STEP_OVERCUT_TOL_MM;
    // distToLoop > tol is NOT !nearOf on the exact path: a NaN
    // vertex poisons distToLoop's min to NaN, and both
    // comparisons are false. Indexed outlines are finite/capped
    // so their distance is finite and negation is exact there.
    const farOf = (idx: StepExtentIndex | null, pts: Pt[], q: Pt): boolean => {
      const near = idx ? stepExtentNear(idx, q) : null;
      return near !== null ? !near : distToLoop(q, pts) > STEP_OVERCUT_TOL_MM;
    };
    const insideOf = (idx: StepExtentIndex | null, pts: Pt[], q: Pt): boolean =>
      (idx ? stepExtentInside(idx, q) : null) ?? pointInLoop(q, pts);
    const onBoundary =
      nearOf(prepared.outerIndex, region.pts, p) ||
      islands.some((isl, i) => nearOf(prepared.islandIndexes[i]!, isl, p));
    if (!onBoundary) continue;
    const inRegion = (q: Pt): boolean => {
      if (!insideOf(prepared.outerIndex, region.pts, q) && farOf(prepared.outerIndex, region.pts, q)) {
        return false;
      }
      return !islands.some(
        (isl, i) =>
          insideOf(prepared.islandIndexes[i]!, isl, q) &&
          farOf(prepared.islandIndexes[i]!, isl, q),
      );
    };
    // Strict-interior entry gate (see the header comment): within
    // tolerance + one march step the march must be strictly inside
    // the removal region — off every boundary, not merely riding
    // one. The epsilon only separates exact boundary contact
    // (distance ~0) from a genuine shallow entry.
    const strictEntry = !strictEntryGate ||
      [STEP_OVERCUT_MARCH_MM, STEP_OVERCUT_TOL_MM + STEP_OVERCUT_MARCH_MM]
        .some((d) => {
          const q = { x: p.x + n.x * d, y: p.y + n.y * d };
          // !(dist <= eps), not dist > eps: a NaN-poisoned
          // distance (hostile island) must stay verbatim —
          // the ungated march invents nothing there, so the
          // gate must not invent an unshared interval either.
          return (
            pointInLoop(q, region.pts) &&
            !(distToLoop(q, region.pts) <= 1e-9) &&
            islands.every((isl) => !pointInLoop(q, isl) && !(distToLoop(q, isl) <= 1e-9))
          );
        });
    if (!strictEntry) {
      per.push({ extent: 0, name: region.name });
      continue;
    }
    let t = 0;
    for (let d = STEP_OVERCUT_MARCH_MM; d <= toolR + 1e-9; d += STEP_OVERCUT_MARCH_MM) {
      const q = { x: p.x + n.x * d, y: p.y + n.y * d };
      if (!inRegion(q)) break;
      t = d;
    }
    if (t >= toolR - STEP_OVERCUT_MARCH_MM) t = toolR;
    per.push({ extent: t, name: region.name });
  }
  const best = Math.max(0, ...per.map((e) => e.extent));
  return {
    extent: best,
    into: per.filter((e) => e.extent >= best - 1e-9 && e.extent > 0).map((e) => e.name),
  };
}

/** Per-segment step overcut for one pocket loop against the deeper
 * removal regions adjacent to it. See StepOvercutResult.
 *
 * A shared interval is shortened by the tool radius at each end:
 * the tool disc, centred on the edge at the interval's end, would
 * reach one radius past it — into solid material past the deeper
 * region's side wall (a gouge). Shortening keeps the disc inside
 * the deeper region; an interval shorter than two radii cannot be
 * overcut at all (its corner fillet must remain — no centre on
 * the edge can both cover the corner and stay clear of the side
 * walls). The ring steps from the wall offset to the edge at the
 * shortened interval's ends (a perpendicular step, built by
 * offsetLoop's collinear join). Arcs are never split: a whole arc
 * overcuts only when every sample is shared, else not at all — a
 * partial arc overcut would swing the disc past the deeper
 * region's boundary. */
export function stepOvercutOffsets(
  loop: Loop,
  deeper: StepDeeperRegion[],
  toolR: number,
): StepOvercutResult {
  // Normalise to CCW so the outward normal is the right normal.
  const ccw = areaOf(loopPoints(loop)) >= 0;
  const segs = ccw ? loop.segs : [...loop.segs].reverse().map(segReverse);
  const noCut = (): StepOvercutResult => ({
    segs,
    overcutDepth: segs.map(() => Infinity),
    into: [],
  });
  if (!deeper.length || !(toolR > 0) || !Number.isFinite(toolR)) return noCut();
  let loopMinX = Infinity, loopMinY = Infinity, loopMaxX = -Infinity, loopMaxY = -Infinity;
  for (const s of segs) {
    if (s.kind === "line") {
      loopMinX = Math.min(loopMinX, s.p1.x, s.p2.x);
      loopMaxX = Math.max(loopMaxX, s.p1.x, s.p2.x);
      loopMinY = Math.min(loopMinY, s.p1.y, s.p2.y);
      loopMaxY = Math.max(loopMaxY, s.p1.y, s.p2.y);
    } else {
      loopMinX = Math.min(loopMinX, s.c.x - Math.abs(s.r));
      loopMaxX = Math.max(loopMaxX, s.c.x + Math.abs(s.r));
      loopMinY = Math.min(loopMinY, s.c.y - Math.abs(s.r));
      loopMaxY = Math.max(loopMaxY, s.c.y + Math.abs(s.r));
    }
  }
  const near = {
    minX: loopMinX - toolR - STEP_OVERCUT_TOL_MM,
    minY: loopMinY - toolR - STEP_OVERCUT_TOL_MM,
    maxX: loopMaxX + toolR + STEP_OVERCUT_TOL_MM,
    maxY: loopMaxY + toolR + STEP_OVERCUT_TOL_MM,
  };
  const prepared = deeper.map((region) => prepareRegion(region, near));
  const outSegs: Seg[] = [];
  const outDepth: number[] = [];
  const intoSet = new Set<string>();
  for (const s of segs) {
    const samples = [
      ...stepSamples(s, STEP_OVERCUT_SAMPLE_MM),
      ...criticalSamples(s, prepared, toolR),
    ].sort((a, b) => a.t - b.t);
    const ext = samples.map((sm) => stepExtent(sm.p, stepOutwardAt(s, sm.p), prepared, toolR));
    if (s.kind === "arc") {
      const minExt = Math.min(...ext.map((e) => e.extent));
      outSegs.push(s);
      // A tangential arc (every march riding the boundary) is not
      // shared: some sample must strictly enter (see stepExtent).
      const strictSomewhere = minExt > STEP_OVERCUT_TOL_MM &&
        samples.some((sm) =>
          stepExtent(sm.p, stepOutwardAt(s, sm.p), prepared, toolR, true).extent >
            STEP_OVERCUT_TOL_MM
        );
      if (strictSomewhere) {
        outDepth.push(Math.max(0, toolR - minExt));
        ext.forEach((e) => e.into.forEach((name) => intoSet.add(name)));
      } else {
        outDepth.push(Infinity);
      }
      continue;
    }
    // Line: shared intervals from consecutive shared samples, split
    // at the crossings (bisected to ~0.05 mm).
    const shared = ext.map((e) => e.extent > STEP_OVERCUT_TOL_MM);
    const bounds: number[] = [];
    for (let i = 0; i + 1 < samples.length; i++) {
      if (shared[i] === shared[i + 1]) continue;
      let lo = samples[i]!.t, hi = samples[i + 1]!.t;
      for (let it = 0; it < 5; it++) {
        const mid = (lo + hi) / 2;
        const pm = { x: s.p1.x + (s.p2.x - s.p1.x) * mid, y: s.p1.y + (s.p2.y - s.p1.y) * mid };
        const em = stepExtent(pm, stepOutwardAt(s, pm), prepared, toolR);
        if ((em.extent > STEP_OVERCUT_TOL_MM) === shared[i + 1]) hi = mid;
        else lo = mid;
      }
      bounds.push((lo + hi) / 2);
    }
    const L = dist(s.p1, s.p2);
    const pointAt = (t: number): Pt => ({
      x: s.p1.x + (s.p2.x - s.p1.x) * t,
      y: s.p1.y + (s.p2.y - s.p1.y) * t,
    });
    const lineAt = (a: number, b: number): Seg => ({ kind: "line", p1: pointAt(a), p2: pointAt(b) });
    const cuts = [0, ...bounds, 1];
    // Classify each cut interval: shared only when some march in
    // it strictly enters the deeper region (see stepExtent) — a
    // tangential-only interval (notch corner, corner-touch,
    // tangent disc) is unshared and merges with its unshared
    // neighbours instead of splitting the segment. A sub-0.05 mm
    // interval merges the same way: it can never overcut (the
    // shortening below needs two radii), and the on-boundary
    // tolerance invents such pieces at corners whose sample sits
    // inside the region (overlap sibling ends). Genuine intervals
    // keep their ungated bounds exactly.
    const strictIn = (t0: number, t1: number): boolean => {
      const midT = (t0 + t1) / 2;
      if (
        stepExtent(pointAt(midT), stepOutwardAt(s, pointAt(midT)), prepared, toolR, true)
          .extent > STEP_OVERCUT_TOL_MM
      ) {
        return true;
      }
      return samples.some((sm) =>
        sm.t > t0 && sm.t < t1 &&
        stepExtent(sm.p, stepOutwardAt(s, sm.p), prepared, toolR, true).extent >
          STEP_OVERCUT_TOL_MM
      );
    };
    const keptShared: boolean[] = [];
    for (let c = 0; c + 1 < cuts.length; c++) {
      const t0 = cuts[c]!, t1 = cuts[c + 1]!;
      const midT = (t0 + t1) / 2;
      const em = stepExtent(pointAt(midT), stepOutwardAt(s, pointAt(midT)), prepared, toolR);
      keptShared.push(
        (t1 - t0) * L >= 0.05 && em.extent > STEP_OVERCUT_TOL_MM && strictIn(t0, t1),
      );
    }
    for (let c = 0; c + 1 < cuts.length; c++) {
      const t0 = cuts[c]!, t1 = cuts[c + 1]!;
      if (!keptShared[c]) {
        // Merge a run of unshared intervals into one piece.
        let end = t1;
        while (c + 2 < cuts.length && !keptShared[c + 1]) {
          c++;
          end = cuts[c + 1]!;
        }
        outSegs.push(lineAt(t0, end));
        outDepth.push(Infinity);
        continue;
      }
      if ((t1 - t0) * L < 0.05) {
        outSegs.push(lineAt(t0, t1));
        outDepth.push(Infinity);
        continue;
      }
      // Shared: shorten by the tool radius at each end (see the
      // header comment), then emit the unshared shoulders and the
      // overcut middle. The depth is capped by the smallest
      // extent over the middle, endpoints included.
      const s0 = t0 + toolR / L, s1 = t1 - toolR / L;
      if ((s1 - s0) * L < 0.05) {
        outSegs.push(lineAt(t0, t1));
        outDepth.push(Infinity);
        continue;
      }
      outSegs.push(lineAt(t0, s0));
      outDepth.push(Infinity);
      const e0 = stepExtent(pointAt(s0), stepOutwardAt(s, pointAt(s0)), prepared, toolR);
      const e1 = stepExtent(pointAt(s1), stepOutwardAt(s, pointAt(s1)), prepared, toolR);
      let minExt = Math.min(e0.extent, e1.extent);
      for (let i = 0; i < samples.length; i++) {
        if (samples[i]!.t > s0 && samples[i]!.t < s1) minExt = Math.min(minExt, ext[i]!.extent);
      }
      outSegs.push(lineAt(s0, s1));
      outDepth.push(Math.max(0, toolR - minExt));
      e0.into.forEach((name) => intoSet.add(name));
      e1.into.forEach((name) => intoSet.add(name));
      ext.forEach((e, i) => {
        if (samples[i]!.t > s0 && samples[i]!.t < s1) {
          e.into.forEach((name) => intoSet.add(name));
        }
      });
      outSegs.push(lineAt(s1, t1));
      outDepth.push(Infinity);
    }
  }
  return { segs: outSegs, overcutDepth: outDepth, into: [...intoSet] };
}
