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
import { distToLoop, nestingDepth, pointInLoop } from "./offset.ts";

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
        pts[i]![0] &&
        pointInLoop(pts[i]![0]!, o.pts) &&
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

interface PreparedRegion {
  region: StepDeeperRegion;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

const preparedCache = new WeakMap<StepDeeperRegion, PreparedRegion>();

function prepareRegion(region: StepDeeperRegion): PreparedRegion {
  let prepared = preparedCache.get(region);
  if (prepared) return prepared;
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
  prepared = { region, minX, minY, maxX, maxY };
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
  for (const pr of prepared) {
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
function stepExtent(
  p: Pt,
  n: Pt,
  deeper: PreparedRegion[],
  toolR: number,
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
    const onBoundary =
      distToLoop(p, region.pts) <= STEP_OVERCUT_TOL_MM ||
      islands.some((isl) => distToLoop(p, isl) <= STEP_OVERCUT_TOL_MM);
    if (!onBoundary) continue;
    const inRegion = (q: Pt): boolean => {
      if (!pointInLoop(q, region.pts) && distToLoop(q, region.pts) > STEP_OVERCUT_TOL_MM) {
        return false;
      }
      return !islands.some(
        (isl) => pointInLoop(q, isl) && distToLoop(q, isl) > STEP_OVERCUT_TOL_MM,
      );
    };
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
  const prepared = deeper.map(prepareRegion);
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
      if (minExt > STEP_OVERCUT_TOL_MM) {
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
    for (let c = 0; c + 1 < cuts.length; c++) {
      const t0 = cuts[c]!, t1 = cuts[c + 1]!;
      if ((t1 - t0) * L < 0.05) {
        outSegs.push(lineAt(t0, t1));
        outDepth.push(Infinity);
        continue;
      }
      const midT = (t0 + t1) / 2;
      const em = stepExtent(pointAt(midT), stepOutwardAt(s, pointAt(midT)), prepared, toolR);
      if (em.extent <= STEP_OVERCUT_TOL_MM) {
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
