// geometry/offset.ts — the exact offsetter + distance queries
// (re-homed from ts/offset.ts in V4.10, no logic change).
//
// The loop primitives (Pt/Seg/Loop, segPoints, loopPoints,
// areaOf, assemble) live in ./loops.ts and
// the DXF parsing (parseDxf, entitiesToSegs, parseLwpl) in
// ./dxf_read.ts — this file is only the offset + the queries
// the generator and the sim ask about loops: point-in-polygon,
// point-to-segment/loop distance, the exact offsetter
// (offsetLoop, Candidate B — see docs-v3/offset_spike.md) and
// its trimming/splitting form (offsetLoopAll, V4.14 follow-up —
// a pinched offset splits into lobes instead of returning null),
// and nesting depth. The toolpath generator (execution/) is
// the only consumer of offsetLoop / offsetLoopAll.

import {
  TAU,
  areaOf,
  dist,
  loopPoints,
  norm,
  segDirEnd,
  segDirStart,
  segEnd,
  segPoints,
  segReverse,
  segStart,
  type Loop,
  type Pt,
  type Seg,
} from "./loops.ts";

const fmtTrace = (n: number) => (Math.round(n * 1000) / 1000).toString();

/** Hostile tool-radius/step guard (v426vcarvehostiletoolr): a
 * non-positive or non-finite toolR/step/inset is not a tool —
 * the vcarve stats/contour seams below price/emit the
 * absent-field zero instead of inventing feed, plunges and
 * lines from an outward offset (rect 40x60 at toolR -6
 * invented feed 37020.267 / 60 plunges / 259 lines; toolR
 * Infinity and step Infinity never returned). Legit radii
 * (tool.dia_mm / 2 behind makeVBit's checkDiameter throw, the
 * fixture's literal 6) are untouched. */
const vcarvePlausibleMm = (v: number): boolean =>
  typeof v === "number" && Number.isFinite(v) && v > 0;

/** Ray casting: is the point inside the (sampled) loop? */
function pointInLoop(p: Pt, poly: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Repeated-query form of pointInLoop for the dense offset guards
 * (v426pointinloopgrid): a y-band index over the sampled edges,
 * built once and queried per guard sample instead of an O(pts)
 * ray-cast scan per sample. An edge toggles parity only when
 * min(a.y,b.y) <= p.y < max(a.y,b.y) (horizontal edges never), so
 * inserting each edge into every band from band(min) to band(max)
 * inclusive and querying band(p.y) cannot miss a toggling edge:
 * bandOf is monotone (subtract, divide by a positive, floor,
 * clamp), hence band(min) <= band(p.y) <= band(max) whenever
 * min <= p.y < max. Candidates are filtered by the verbatim
 * predicate and parity is order-free, so the boolean is identical
 * for every input. Edges spanning more than a quarter of the
 * bands sit in an always-scanned list, bounding insertion blow-up
 * on tall-toothed loops. Small polys, non-finite points and a
 * zero/non-finite y extent keep the verbatim scan. */
function pointInLoopIndexed(poly: Pt[]): (p: Pt) => boolean {
  const n = poly.length;
  if (n <= 32) return (p) => pointInLoop(p, poly);
  let yMin = Infinity, yMax = -Infinity;
  for (const q of poly) {
    if (!Number.isFinite(q.x) || !Number.isFinite(q.y)) return (p) => pointInLoop(p, poly);
    if (q.y < yMin) yMin = q.y;
    if (q.y > yMax) yMax = q.y;
  }
  const extent = yMax - yMin;
  if (!(extent > 0) || !Number.isFinite(extent)) return (p) => pointInLoop(p, poly);
  const nb = Math.max(1, Math.ceil(Math.sqrt(n)));
  const bandH = extent / nb;
  if (!(bandH > 0) || !Number.isFinite(bandH)) return (p) => pointInLoop(p, poly);
  const bandOf = (y: number): number =>
    Math.max(0, Math.min(nb - 1, Math.floor((y - yMin) / bandH)));
  const bands: number[][] = Array.from({ length: nb }, () => []);
  const tall: number[] = [];
  for (let i = 0; i < n; i++) {
    // Endpoint order matches pointInLoop's (i, i-1) pairing: the
    // intersection x rounds differently swapped, which flips
    // parity for query points exactly on a vertex/edge.
    const a = poly[i]!, b = poly[(i + n - 1) % n]!;
    const lo = Math.min(a.y, b.y), hi = Math.max(a.y, b.y);
    if (lo === hi) continue;
    const b0 = bandOf(lo), b1 = bandOf(hi);
    if (b1 - b0 > nb / 4) tall.push(i);
    else for (let k = b0; k <= b1; k++) bands[k]!.push(i);
  }
  return (p) => {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return pointInLoop(p, poly);
    let inside = false;
    const test = (i: number): void => {
      const a = poly[i]!, b = poly[(i + n - 1) % n]!;
      if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
    };
    for (const i of bands[bandOf(p.y)]!) test(i);
    for (const i of tall) test(i);
    return inside;
  };
}

/** Ray casting against the loop's TRUE segments (arcs honoured):
 * the sampled-polygon pointInLoop flips side inside the chord
 * sagitta crescent (r60 at 5-degree sampling: 0.057 mm), so a
 * shallow offset midpoint truly inside at full |d| clearance can
 * read outside. Arcs split at their y-extrema into y-monotonic
 * pieces and each piece takes pointInLoop's half-open vertex
 * convention, so a vertex on the ray counts once and a tangent
 * extremum counts no crossing. */
function pointInLoopExact(p: Pt, loop: Loop): boolean {
  let inside = false;
  for (const s of loop.segs) {
    if (s.kind === "line") {
      const a = s.p1, b = s.p2;
      if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
      continue;
    }
    const span = norm(s.ccw ? s.a1 - s.a0 : s.a0 - s.a1) || TAU;
    const aEnd = s.ccw ? s.a0 + span : s.a0 - span;
    const lo = Math.min(s.a0, aEnd), hi = Math.max(s.a0, aEnd);
    const cuts = [lo];
    for (const base of [Math.PI / 2, (3 * Math.PI) / 2]) {
      for (let k = Math.ceil((lo - base) / TAU); base + k * TAU < hi; k++) {
        if (base + k * TAU > lo) cuts.push(base + k * TAU);
      }
    }
    cuts.push(hi);
    cuts.sort((x, y) => x - y);
    const t = Math.max(-1, Math.min(1, (p.y - s.c.y) / s.r));
    // Snap sin at multiples of pi: sin(2pi) = -2.4e-16 puts a
    // full circle's joint a hair below its true height and the
    // half-open rule then misses the crossing at ray height.
    const sinSnap = (a: number): number => {
      const v = Math.sin(a);
      return Math.abs(v) < 1e-15 ? 0 : v;
    };
    for (let i = 0; i + 1 < cuts.length; i++) {
      const y0 = s.c.y + s.r * sinSnap(cuts[i]!), y1 = s.c.y + s.r * sinSnap(cuts[i + 1]!);
      if (y0 > p.y === y1 > p.y) continue;
      for (const cand of [Math.asin(t), Math.PI - Math.asin(t)]) {
        const a = cand + TAU * Math.round(((cuts[i]! + cuts[i + 1]!) / 2 - cand) / TAU);
        if (a < cuts[i]! - 1e-12 || a > cuts[i + 1]! + 1e-12) continue;
        if (p.x < s.c.x + s.r * Math.cos(a)) inside = !inside;
        break;
      }
    }
  }
  return inside;
}
function distToSeg(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x, dy = b.y - a.y, L2 = dx * dx + dy * dy;
  let t = L2 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}
function distToLoop(p: Pt, loopPts: Pt[]): number {
  // Exact min; the per-edge bbox distance is a lower bound on
  // the true segment distance, so an edge whose bbox already
  // sits at/above the running min cannot lower it and its
  // exact distToSeg is skipped (v426polybandscancost: the
  // guard calls this per offset sample, ~512 x 256 edges at
  // the poly chord cap). NaN comparisons fall through to the
  // exact test, preserving NaN propagation.
  let md = Infinity;
  for (let j = 0; j < loopPts.length; j++) {
    const a = loopPts[j]!, b = loopPts[(j + 1) % loopPts.length]!;
    // Skip thresholds inflated by 1e-12 relative so a float
    // rounding ulp in the bbox bound can never skip an edge
    // whose true distance ties/beats the running min.
    const dx = Math.max(Math.min(a.x, b.x) - p.x, 0, p.x - Math.max(a.x, b.x));
    if (dx > md * (1 + 1e-12)) continue;
    const dy = Math.max(Math.min(a.y, b.y) - p.y, 0, p.y - Math.max(a.y, b.y));
    if (dy > md * (1 + 1e-12) || dx * dx + dy * dy > md * md * (1 + 1e-12)) continue;
    md = Math.min(md, distToSeg(p, a, b));
  }
  return md;
}

/** Repeated-query form of distToLoop for the midpoint guards
 * (v426midpointsdisttree): an AABB tree over the sampled
 * edges, built once and queried per segment midpoint instead
 * of an O(pts) hypot scan per midpoint. A node's bbox
 * distance lower-bounds the distance to every edge in it, so
 * branch-and-bound pruning a node only when that bound is at
 * least best + 1e-7 + 1e-9*best (a rounding margin over the
 * bound's own error at the admitted coordinate scale) cannot
 * skip an edge that would lower the minimum. Candidates go
 * through the verbatim distToSeg and the min is order-free,
 * so the returned distance is identical for every input.
 * Small loops, few queries, non-finite or huge (>1e7)
 * points and non-finite queries keep the verbatim scan. */
function midpointDistTree(pts: Pt[], queries: number): (p: Pt) => number {
  const n = pts.length;
  if (n <= 64 || queries < 16) return (p) => distToLoop(p, pts);
  for (const q of pts) {
    if (!Number.isFinite(q.x) || !Number.isFinite(q.y) ||
        Math.abs(q.x) > 1e7 || Math.abs(q.y) > 1e7) {
      return (p) => distToLoop(p, pts);
    }
  }
  type Node = {
    minX: number; minY: number; maxX: number; maxY: number;
    left: Node | null; right: Node | null; edges: number[] | null;
  };
  const build = (edges: number[]): Node => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const e of edges) {
      const a = pts[e]!, b = pts[(e + 1) % n]!;
      minX = Math.min(minX, a.x, b.x); maxX = Math.max(maxX, a.x, b.x);
      minY = Math.min(minY, a.y, b.y); maxY = Math.max(maxY, a.y, b.y);
    }
    if (edges.length <= 8) {
      return { minX, minY, maxX, maxY, left: null, right: null, edges };
    }
    const axisX = maxX - minX >= maxY - minY;
    const centroid = (e: number): number => axisX
      ? pts[e]!.x + pts[(e + 1) % n]!.x
      : pts[e]!.y + pts[(e + 1) % n]!.y;
    const sorted = [...edges].sort((e1, e2) => centroid(e1) - centroid(e2));
    const mid = sorted.length >> 1;
    return {
      minX, minY, maxX, maxY,
      left: build(sorted.slice(0, mid)),
      right: build(sorted.slice(mid)),
      edges: null,
    };
  };
  const root = build(Array.from({ length: n }, (_, i) => i));
  return (p) => {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return distToLoop(p, pts);
    const bound = (node: Node): number => Math.hypot(
      Math.max(node.minX - p.x, 0, p.x - node.maxX),
      Math.max(node.minY - p.y, 0, p.y - node.maxY),
    );
    let best = Infinity;
    const stack: [Node, number][] = [[root, bound(root)]];
    while (stack.length) {
      const [node, lb] = stack.pop()!;
      if (lb >= best + 1e-7 + best * 1e-9) continue;
      if (node.edges) {
        for (const e of node.edges) {
          best = Math.min(best, distToSeg(p, pts[e]!, pts[(e + 1) % n]!));
        }
      } else {
        const l = node.left!, r = node.right!;
        const bl = bound(l), br = bound(r);
        // Nearer child last: it pops first and tightens best.
        if (bl <= br) stack.push([r, br], [l, bl]);
        else stack.push([l, bl], [r, br]);
      }
    }
    return best;
  };
}

/** Distance from a point to one segment's TRUE shape (lines and
 * arcs honoured — the radial foot when the projection falls inside
 * the span, else the nearer endpoint). */
function distToSegFull(p: Pt, s: Seg): number {
  if (s.kind === "line") return distToSeg(p, s.p1, s.p2);
  const a = Math.atan2(p.y - s.c.y, p.x - s.c.x);
  const span = norm(s.ccw ? s.a1 - s.a0 : s.a0 - s.a1) || TAU;
  const rel = s.ccw ? norm(a - s.a0) : norm(s.a0 - a);
  if (rel <= span + 1e-9) return Math.abs(dist(p, s.c) - s.r);
  return Math.min(dist(p, segStart(s)), dist(p, segEnd(s)));
}

/** Exact swing-arc gouge predicate (v426swingarcgougeexact):
 * does the swing arc of radius `rho` centred at `c`, sweeping
 * CCW from `a0` through `span` (the generator's clockwise
 * sweep 2pi - theta, re-based), come within `thr` = R - 0.05
 * of the rest of the boundary (`rest`, incident segs and the
 * dropped arc already excluded)? The 5deg-sampled guard this
 * replaces missed a mid-sample wall approach (spike Rq=109.95
 * r40: sampled dMax 75.024490 vs exact 75.000, swing emitted
 * at R=75.01 with exact min 74.940 < thr 74.960), so exacting
 * it only refuses more swings. Candidate-complete, mirroring
 * segments.ts swingArcGouges: at an interior minimum the
 * connecting line is radial to `c` and perpendicular to the
 * boundary tangent, so the candidates are the swing-arc ends,
 * the boundary endpoints (direction from `c`), the interior
 * stationary pairs (radius perpendicular to a line; c /
 * arc-point / centre collinear for an arc), concentric-arc
 * span angles, and direct arc-seg intersections (distance
 * 0). thr <= 0 or non-finite never refuses, as sampled;
 * rho = 0 reads the centre point, as sampled. */
function swingArcGougesExact(c: Pt, a0: number, spanIn: number, rho: number, thr: number, rest: Seg[]): boolean {
  if (!(thr > 0) || !Number.isFinite(rho)) return false;
  const radius = Math.abs(rho);
  const span = Math.min(Math.max(spanIn, 0), TAU);
  const inSpan = (theta: number): number | null => {
    const rel = norm(theta - a0);
    if (rel <= span + 1e-12) return a0 + Math.min(rel, span);
    if (rel >= TAU - 1e-12) return a0;
    return null;
  };
  const pEnds: Pt[] = [a0, a0 + span].map((theta) => ({
    x: c.x + radius * Math.cos(theta), y: c.y + radius * Math.sin(theta),
  }));
  for (const s of rest) {
    // Quick reject: min arc-to-seg >= dist(c, seg) - radius.
    if (distToSegFull(c, s) > radius + thr + 1e-9) continue;
    const cand: Pt[] = [...pEnds];
    const addDir = (q: Pt): void => {
      const tt = inSpan(Math.atan2(q.y - c.y, q.x - c.x));
      if (tt !== null) {
        const dq = dist(q, c);
        cand.push(dq > 0
          ? { x: c.x + (radius * (q.x - c.x)) / dq, y: c.y + (radius * (q.y - c.y)) / dq }
          : { x: c.x + radius * Math.cos(tt), y: c.y + radius * Math.sin(tt) });
      }
    };
    const addTheta = (theta: number): void => {
      const tt = inSpan(theta);
      if (tt !== null) cand.push({ x: c.x + radius * Math.cos(tt), y: c.y + radius * Math.sin(tt) });
    };
    if (s.kind === "line") {
      addDir(s.p1);
      addDir(s.p2);
      const dx = s.p2.x - s.p1.x, dy = s.p2.y - s.p1.y;
      const nTheta = Math.atan2(dx, -dy);
      addTheta(nTheta);
      addTheta(nTheta + Math.PI);
      const fx = s.p1.x - c.x, fy = s.p1.y - c.y;
      const qa = dx * dx + dy * dy;
      if (qa > 0) {
        const qb = 2 * (fx * dx + fy * dy);
        const qc = fx * fx + fy * fy - radius * radius;
        const disc = qb * qb - 4 * qa * qc;
        if (disc >= 0) {
          const sq = Math.sqrt(disc);
          for (const tt of [(-qb - sq) / (2 * qa), (-qb + sq) / (2 * qa)]) {
            if (tt < 0 || tt > 1) continue;
            const q = { x: s.p1.x + tt * dx, y: s.p1.y + tt * dy };
            if (inSpan(Math.atan2(q.y - c.y, q.x - c.x)) !== null) return true;
          }
        }
      }
    } else {
      addDir(segStart(s));
      addDir(segEnd(s));
      const dcx = s.c.x - c.x, dcy = s.c.y - c.y;
      const dc = Math.hypot(dcx, dcy);
      if (dc < 1e-12) {
        addTheta(s.a0);
        addTheta(s.a1);
      } else {
        const cTheta = Math.atan2(dcy, dcx);
        addTheta(cTheta);
        addTheta(cTheta + Math.PI);
        if (dc <= radius + s.r && dc >= Math.abs(radius - s.r)) {
          const a = (radius * radius - s.r * s.r + dc * dc) / (2 * dc);
          const h2 = radius * radius - a * a;
          if (h2 >= 0) {
            const h = Math.sqrt(h2);
            const mx = c.x + (a * dcx) / dc, my = c.y + (a * dcy) / dc;
            for (const sgn of [1, -1]) {
              const q = { x: mx - (sgn * h * dcy) / dc, y: my + (sgn * h * dcx) / dc };
              if (
                inSpan(Math.atan2(q.y - c.y, q.x - c.x)) !== null &&
                distToSegFull(q, s) < 1e-9
              ) return true;
            }
          }
        }
      }
    }
    for (const pt of cand) {
      if (distToSegFull(pt, s) < thr) return true;
    }
  }
  return false;
}

/** Exact distance from a point to a loop's TRUE segments (lines and
 * arcs honoured — the radial foot when the projection falls inside
 * the span, else the nearer endpoint). The sampled-polygon distToLoop
 * above is cheaper per call but its chord error (~0.01 mm on arcs)
 * is a systematic bias; the verifiers and the V-carve centerline
 * use this form so the checked surface is the generated surface. */
function distToLoopExact(p: Pt, loop: Loop): number {
  let md = Infinity;
  for (const s of loop.segs) md = Math.min(md, distToSegFull(p, s));
  return md;
}

/** Guard distance (v426rrectcorneroffsetempty): the offset
 * guards measure a sample against the 5° chord polyline
 * (loopPoints), whose sagitta r(1-cos2.5°) passes the guard
 * tolerances (0.05 min-dist, 0.02 midpoint/piece) at corner
 * r > ~52.5 / ~21 — a plain rounded-rect pocket r60/80 then
 * read offset-empty at standard tool radii (sample/chord
 * lattice alignment picks which radii fail) while its raw
 * offset is exact and every sample's true distance is |d|.
 * When the chord distance fails the guard threshold, recheck
 * against the TRUE segments and keep the larger reading:
 * a chord-deficit sample on a large convex arc is rescued,
 * and no previously-accepted sample is newly rejected (the
 * concave-arc chord reads long, and max() keeps it). The
 * exact pass runs only on chord failures, so the common
 * guard cost is unchanged. */
function guardDist(p: Pt, pts: Pt[], threshold: number, loop?: Loop): number {
  const dd = distToLoop(p, pts);
  if (dd >= threshold || !loop) return dd;
  return Math.max(dd, distToLoopExact(p, loop));
}

/** Segment length (verbatim port of execution/toolpaths.ts's
 * segLength): a line is its chord, an arc is radius x sweep. */
function segLength(s: Seg): number {
  if (s.kind === "line") return dist(s.p1, s.p2);
  const span = norm(s.ccw ? s.a1 - s.a0 : s.a0 - s.a1) || TAU;
  return s.r * span;
}

/** Length contourMoves actually flies around one lobe
 * (v426vcarvefeedsegsum): a gapped seg list — the guarded
 * whole-loop offset of a convex arc with r < d keeps a join arc
 * whose end does not meet the next seg — is flown as the chord
 * to a gapped line's end / the shifted-centre arc to a gapped
 * arc's end (centre = prev end + c - seg start, radius |r|,
 * sweep in the seg's direction, full circle when the end is
 * the current point — moves.ts semantics), so the seg-sum
 * under-reads the pass (bump r5 at d=6: 173.517 seg-sum vs
 * 178.549 flown; the healed erosion contour, 152, is offsetter
 * territory and is not priced here). Continuous segs (gap
 * <= 1e-9 mm) read segLength, so gapless lobes — every
 * offsetLoopAll / split / strip lobe in the §0 census — are
 * byte-identical. The closing gap is not flown (contourMoves
 * stops at the last seg's end; the entry rapids back to the
 * start) and is not counted. NaN gaps propagate as NaN, as
 * the seg-sum did. */
function flownLength(segs: Seg[]): number {
  let total = 0;
  let prev: Pt | undefined;
  for (const s of segs) {
    const start = segStart(s);
    if (prev === undefined || dist(prev, start) <= 1e-9) {
      total += segLength(s);
    } else if (s.kind === "line") {
      total += dist(prev, s.p2);
    } else {
      const end = segEnd(s);
      const c = { x: prev.x + s.c.x - start.x, y: prev.y + s.c.y - start.y };
      const a0 = Math.atan2(prev.y - c.y, prev.x - c.x);
      const a1 = Math.atan2(end.y - c.y, end.x - c.x);
      const sweep = dist(prev, end) < 1e-9 ? TAU : s.ccw ? norm(a1 - a0) : norm(a0 - a1);
      total += Math.abs(s.r) * sweep;
    }
    prev = segEnd(s);
  }
  return total;
}

/** Pass/line cap for the ridge-step families (v426vcarvetinystep,
 * battery log §0/§2): the step is ridge-derived,
 * 0.1*tan(angle/2), and a validated angle near 0 (or a direct
 * hostile call) makes it arbitrarily small, so span/step insets,
 * supplement lines and raster lines walk without bound (strip and
 * raster had no cap; the fallback family's 100000-inset cap still
 * leaves the supplement's h/step lines and the greedy ordering's
 * O(n^2) unbounded in practice). The decision: each family floors
 * its effective step at span/2000, capping insets/lines at 2000
 * (lobes multiply contours, as before). This is a pricing
 * decision, not just a guard — where the cap binds, adjacent
 * paths sit wider than the ridge step and the ridge between them
 * exceeds the 0.05 mm bound (ridge = effStep/(2*tan(angle/2)),
 * continuous from 0.05 at the bind threshold span =
 * 200*tan(angle/2)); the estimator prices the flown family
 * exactly because generator and stats share these functions, so
 * the wider spacing is priced honestly, never hidden. Where the
 * cap does not bind the step is untouched and output is
 * byte-identical: at 90° that is contour span <= 200 mm /
 * supplement height <= 200 mm, at 15° span <= 26.3 mm (the rect
 * census: 1064 contours, unmoved), and the strip band
 * (<= flat endmill radius) binds only below step ~0.003.
 * Non-finite or non-positive steps are unusable everywhere: they
 * invent no geometry (fallback step Infinity previously hung in
 * lobesAt(Inf); raster NaN/Infinity invented boundary lines). */
const VCARVE_STEP_PASS_CAP = 2000;
function usableVcarveStep(step: number): boolean {
  return step > 0 && Number.isFinite(step);
}
function cappedVcarveStep(step: number, spanMm: number): number {
  return spanMm > 0 ? Math.max(step, spanMm / VCARVE_STEP_PASS_CAP) : step;
}

/** Contour-parallel strip passes for one V-carve loop (V4.25 F4):
 * the band {toolR <= clearance <= maxInsetMm} the flat endmill
 * cannot reach, cleared by tip paths parallel to the boundary at
 * clearance toolR+step, toolR+2*step, ..., maxInsetMm — one ridge
 * step apart in the clearance direction, so the ridge between
 * adjacent paths is the same <= 0.05 mm bound the raster's step
 * guarantees, but the feed is band area / step and the pass count
 * is band / step, independent of the flat's height (passes link at
 * depth — see vcarveContourTraversal — so entries are ~one per
 * lobe, not one per pass). (The F1 strip
 * RASTER it replaces put runs on every ridge line — the side bands
 * — and fed at depth across the interior between them: 481 lines /
 * 18,768.6 mm feed on a 40x60 rect, identical to the pre-F1 full
 * raster.) The boundary pass at clearance toolR is the first
 * contour and is emitted/priced separately; these start one step
 * inside it and end exactly at maxInsetMm (the endmill's centre
 * region edge), so no ridge wider than the step is left against
 * either neighbour. Each inset's lobes come from offsetLoopAll —
 * the identical call the boundary pass makes — so a pinched band
 * splits into lobes instead of vanishing. Shared by buildVCarve
 * (emission) and vcarveFlatStats maxInset mode (the estimator
 * mirror): mirror by construction.
 *
 * Move count (V4.26 F4 §4, battery_v426f4stripmoves §0): one feed
 * per contour seg plus rapid+plunge+retract per pass, so a
 * many-seg outline flies more moves than the raster it replaces
 * (fixture taper 2122 vs 684) — but the segs are arc chords
 * (zero collinear pairs on the taper and on a 120-gon circle),
 * irreducible without changing geometry, and flown/estimated
 * time still wins (taper 189.499 s vs raster 376.132 s at the est
 * rates; 360-gon circle strip 380.63 s / 17424 moves vs raster
 * 2112.22 s / 2724 moves), with the estimator pricing the flown
 * path exactly (stats secs == move-by-move flown secs). The one
 * reducible case is a split-edge outline — collinear vertices
 * along a straight edge inherit into every contour (40x60 rect
 * split 10x per edge: 1420 contour segs / 1564 moves, identical
 * geometry/feed/time to the 4-seg rect's 192 / 336) — so adjacent
 * collinear line segs coalesce here, in the shared computation:
 * perimeter, pass starts, plunges and across are unchanged, the
 * estimator price is untouched, and only the flown move count
 * drops. No wrap merge: the lobe's start point (the pass entry,
 * priced in across/firstPt) stays exactly where offsetLoopAll
 * put it.
 *
 * Pass order (V4.26 pass-linking, battery_v426passlink §0): greedy
 * nearest-start, the fallback family's construction. Inset-major
 * order interleaves a pinched band's lobes (dumbbell strip across
 * 7469.217 mm, zero linkable neighbours); grouped by lobe the
 * passes nest, link at depth, and across collapses to the one
 * lobe jump (75.519 mm). Single-lobe order is unchanged (identity
 * on the fixture taper and the rect — first/last pass exact). */
export function vcarveStripContours(
  loop: Loop, toolR: number, maxInsetMm: number, step: number,
): Seg[][] {
  const contours: Seg[][] = [];
  if (!vcarvePlausibleMm(toolR) || !vcarvePlausibleMm(step) || !Number.isFinite(maxInsetMm)) return contours;
  if (!usableVcarveStep(step) || !(maxInsetMm > toolR)) return contours;
  // Insets past the loop's inradius bound vanish; cap the walk
  // there so a hostile huge maxInsetMm cannot allocate an
  // unbounded inset list (1e9 at step 0.1 OOM-killed the probe).
  // Legit maxInsetMm = toolR + flatR sits inside the cap or its
  // extra insets were empty anyway — contours unchanged.
  const pts = loopPoints(loop);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const p of pts) {
    x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
    y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
  }
  const cap = Math.min(maxInsetMm, Math.min(x1 - x0, y1 - y0) / 2 + Math.max(step, 1));
  if (!(cap > toolR)) return contours;
  const effStep = cappedVcarveStep(step, cap - toolR);
  const insets: number[] = [];
  for (let d = toolR + effStep; d < cap - 1e-9; d += effStep) insets.push(d);
  insets.push(cap);
  for (const d of insets) {
    for (const lobe of offsetLoopAll(loop, -d)) contours.push(coalesceCollinear(lobe));
  }
  return orderContoursGreedy(contours);
}

/** Greedy nearest-start pass order (deterministic, ties by family
 * order): a multi-lobe family interleaved by inset ping-pongs
 * between lobes; grouped, consecutive passes nest and link at
 * depth (vcarveContourTraversal). Shared by the strip and the
 * fallback family.
 *
 * Cost bound (v426contourorderbound, offsetloopguard §4.4): the
 * direct scan is O(C^2) dist() in contour count C (~15 ns/pair
 * measured; a 10000-contour strip spent ~1.5 CPU-s ordering).
 * Large finite families use an exact kd-tree nearest-unused-start
 * search instead: branch-and-bound on node bboxes (a node is
 * pruned only when its bbox lower-bound distance exceeds the best
 * found beyond a rounding margin, or — the coincident-start case —
 * the best distance is exactly 0 and every unused index in the
 * node loses the family-order tie), candidates compared by the
 * same dist() with ties to the lowest family index, so the order
 * is byte-identical to the scan. Small families and non-finite or
 * overflow-scale starts keep the direct scan, preserving its
 * degenerate behaviour exactly. */
function orderContoursGreedy(contours: Seg[][]): Seg[][] {
  if (contours.length <= 1) return contours;
  const starts = contours.map((lobe) => segStart(lobe[0]!));
  const used = new Array<boolean>(contours.length).fill(false);
  const ordered: Seg[][] = [contours[0]!];
  used[0] = true;
  let cur = 0;
  const indexed = contours.length > 128 && starts.every(
    (p) => Number.isFinite(p.x) && Number.isFinite(p.y) &&
      Math.abs(p.x) <= 1e150 && Math.abs(p.y) <= 1e150,
  );
  if (!indexed) {
    for (let n = 1; n < contours.length; n++) {
      let best = -1, bestD = Infinity;
      for (let i = 0; i < contours.length; i++) {
        if (used[i]) continue;
        const dd = dist(starts[cur]!, starts[i]!);
        if (dd < bestD) { bestD = dd; best = i; }
      }
      used[best] = true;
      ordered.push(contours[best]!);
      cur = best;
    }
    return ordered;
  }
  type Node = {
    i: number;
    minX: number; maxX: number; minY: number; maxY: number;
    minUnused: number;
    left: Node | null; right: Node | null; parent: Node | null;
  };
  const nodes = new Array<Node>(contours.length);
  const build = (idx: number[], parent: Node | null): Node | null => {
    if (!idx.length) return null;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const i of idx) {
      const p = starts[i]!;
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const axis = maxX - minX >= maxY - minY ? "x" : "y";
    idx.sort((a, b) => starts[a]![axis] - starts[b]![axis] || a - b);
    const mid = idx.length >> 1;
    const node: Node = {
      i: idx[mid]!, minX, maxX, minY, maxY,
      minUnused: Infinity, left: null, right: null, parent,
    };
    nodes[node.i] = node;
    node.left = build(idx.slice(0, mid), node);
    node.right = build(idx.slice(mid + 1), node);
    node.minUnused = Math.min(
      used[node.i] ? Infinity : node.i,
      node.left?.minUnused ?? Infinity,
      node.right?.minUnused ?? Infinity,
    );
    return node;
  };
  const root = build(starts.map((_, i) => i), null)!;
  const markUsed = (i: number) => {
    used[i] = true;
    for (let n: Node | null = nodes[i]!; n; n = n.parent) {
      n.minUnused = Math.min(
        used[n.i] ? Infinity : n.i,
        n.left?.minUnused ?? Infinity,
        n.right?.minUnused ?? Infinity,
      );
    }
  };
  const lowerBound = (node: Node, from: Pt): number => {
    const dx = from.x < node.minX ? node.minX - from.x
      : from.x > node.maxX ? from.x - node.maxX : 0;
    const dy = from.y < node.minY ? node.minY - from.y
      : from.y > node.maxY ? from.y - node.maxY : 0;
    return Math.hypot(dx, dy);
  };
  const nearest = (from: Pt): number => {
    let best = -1, bestD = Infinity;
    const stack: { node: Node; lb: number }[] = [{ node: root, lb: 0 }];
    while (stack.length) {
      const { node, lb } = stack.pop()!;
      if (best >= 0) {
        if (lb > bestD * (1 + 1e-12) + 1e-12) continue;
        if (bestD === 0 && lb === 0 && node.minUnused > best) continue;
      }
      if (!used[node.i]) {
        const dd = dist(from, starts[node.i]!);
        if (dd < bestD || (dd === bestD && node.i < best)) {
          bestD = dd; best = node.i;
        }
      }
      const kids: { node: Node; lb: number }[] = [];
      if (node.left) kids.push({ node: node.left, lb: lowerBound(node.left, from) });
      if (node.right) kids.push({ node: node.right, lb: lowerBound(node.right, from) });
      kids.sort((a, b) => b.lb - a.lb);
      stack.push(...kids);
    }
    return best;
  };
  for (let n = 1; n < contours.length; n++) {
    const best = nearest(starts[cur]!);
    markUsed(best);
    ordered.push(contours[best]!);
    cur = best;
  }
  return ordered;
}

// Offset connect index (v426offsetconnectindex): the two
// connectSafe sites below (vcarveContourTraversal,
// vcarveFlatStats raster flatConnectSafe) pay pointInLoop
// O(pts) + distToLoopExact O(segs) per connect sample.
// Traversal links PASS their samples (passing-sample form:
// samples = sum(ceil(link/0.5)+1) — strip step0.1 94,
// nested340 678, long-link x100 13700), flatStats raster
// connects fail at sample i=0 (samples = connects), so
// the dense rescan is samples x items either way. These
// two helpers index each half at these sites only, built
// once per call and reused across every connect, with the
// verbatim leaf/fallback so every verdict is identical:
// dist needs only the boolean distToLoopExact < T (AABB
// tree, prune only past T + margin, verbatim leaf), inside
// is parity over y-bucket edges (verbatim toggle). Gate:
// estSamples >= 64 and items > 64 per half per loop,
// else the verbatim scan (few/small dead). Guard grids /
// facing keep / replication / execution connect sites
// keep-all/keep-one at stack; this wiring is disjoint
// (offset connect only, supplement residual).
function offsetConnectDistIndex(
  loop: Loop,
  estSamples: number,
  threshold: number,
): (x: number, y: number) => boolean {
  const verbatim = (x: number, y: number) =>
    distToLoopExact({ x, y }, loop) < threshold;
  if (!(estSamples >= 64) || !(threshold > 0)) return verbatim;
  const ok = (v: number) => Number.isFinite(v) && Math.abs(v) <= 1e7;
  type Item = {
    seg: Seg;
    minX: number; minY: number; maxX: number; maxY: number;
  };
  const items: Item[] = [];
  for (const sg of loop.segs) {
    if (sg.kind === "line") {
      if (!ok(sg.p1.x) || !ok(sg.p1.y) || !ok(sg.p2.x) || !ok(sg.p2.y)) return verbatim;
      items.push({
        seg: sg,
        minX: Math.min(sg.p1.x, sg.p2.x), minY: Math.min(sg.p1.y, sg.p2.y),
        maxX: Math.max(sg.p1.x, sg.p2.x), maxY: Math.max(sg.p1.y, sg.p2.y),
      });
    } else {
      if (!ok(sg.c.x) || !ok(sg.c.y) || !ok(sg.r) || sg.r < 0 || !ok(sg.a0) || !ok(sg.a1)) return verbatim;
      const pad = 1e-7 + 1e-9 * sg.r;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      const eat = (x: number, y: number) => {
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      };
      const e0 = segStart(sg), e1 = segEnd(sg);
      eat(e0.x, e0.y); eat(e1.x, e1.y);
      const span = norm(sg.ccw ? sg.a1 - sg.a0 : sg.a0 - sg.a1) || TAU;
      const cardinals: [number, number, number][] = [
        [0, sg.c.x + sg.r, sg.c.y], [Math.PI / 2, sg.c.x, sg.c.y + sg.r],
        [Math.PI, sg.c.x - sg.r, sg.c.y], [(3 * Math.PI) / 2, sg.c.x, sg.c.y - sg.r],
      ];
      for (const [a, x, y] of cardinals) {
        const rel = sg.ccw ? norm(a - sg.a0) : norm(sg.a0 - a);
        if (rel <= span) eat(x, y);
      }
      items.push({ seg: sg, minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad });
    }
  }
  if (items.length <= 64) return verbatim;
  type Node = {
    minX: number; minY: number; maxX: number; maxY: number;
    leaf: Item[] | null; left: Node | null; right: Node | null;
  };
  const build = (lo: number, hi: number): Node => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    let cMinX = Infinity, cMinY = Infinity, cMaxX = -Infinity, cMaxY = -Infinity;
    for (let i = lo; i < hi; i++) {
      const it = items[i]!;
      minX = Math.min(minX, it.minX); maxX = Math.max(maxX, it.maxX);
      minY = Math.min(minY, it.minY); maxY = Math.max(maxY, it.maxY);
      const cx = (it.minX + it.maxX) / 2, cy = (it.minY + it.maxY) / 2;
      cMinX = Math.min(cMinX, cx); cMaxX = Math.max(cMaxX, cx);
      cMinY = Math.min(cMinY, cy); cMaxY = Math.max(cMaxY, cy);
    }
    if (hi - lo <= 8) return { minX, minY, maxX, maxY, leaf: items.slice(lo, hi), left: null, right: null };
    const mid = (lo + hi) >> 1;
    if (cMaxX > cMinX || cMaxY > cMinY) {
      const byX = cMaxX - cMinX >= cMaxY - cMinY;
      const part = items.slice(lo, hi).sort((a, b) => byX
        ? (a.minX + a.maxX) - (b.minX + b.maxX)
        : (a.minY + a.maxY) - (b.minY + b.maxY));
      for (let i = 0; i < part.length; i++) items[lo + i] = part[i]!;
    }
    return { minX, minY, maxX, maxY, leaf: null, left: build(lo, mid), right: build(mid, hi) };
  };
  const root = build(0, items.length);
  const leafDist = (x: number, y: number, sg: Seg): number => {
    // Verbatim distToSegFull leaf (above).
    const p = { x, y };
    if (sg.kind === "line") return distToSeg(p, sg.p1, sg.p2);
    const a = Math.atan2(p.y - sg.c.y, p.x - sg.c.x);
    const span = norm(sg.ccw ? sg.a1 - sg.a0 : sg.a0 - sg.a1) || TAU;
    const rel = sg.ccw ? norm(a - sg.a0) : norm(sg.a0 - a);
    if (rel <= span + 1e-9) return Math.abs(dist(p, sg.c) - sg.r);
    return Math.min(dist(p, segStart(sg)), dist(p, segEnd(sg)));
  };
  const pruneAt = threshold + 1e-7 + 1e-9 * Math.abs(threshold);
  const stack: Node[] = [];
  return (x: number, y: number) => {
    if (!ok(x) || !ok(y)) return verbatim(x, y);
    stack.length = 0;
    stack.push(root);
    while (stack.length) {
      const node = stack.pop()!;
      const dx = Math.max(node.minX - x, 0, x - node.maxX);
      const dy = Math.max(node.minY - y, 0, y - node.maxY);
      if (Math.hypot(dx, dy) >= pruneAt) continue;
      if (node.leaf) {
        for (const it of node.leaf) {
          if (leafDist(x, y, it.seg) < threshold) return true;
        }
      } else {
        stack.push(node.right!, node.left!);
      }
    }
    return false;
  };
}

function offsetConnectInsideIndex(
  pts: Pt[],
  estSamples: number,
): (x: number, y: number) => boolean {
  const verbatim = (x: number, y: number) => pointInLoop({ x, y }, pts);
  if (!(estSamples >= 64) || pts.length <= 64) return verbatim;
  const ok = (v: number) => Number.isFinite(v) && Math.abs(v) <= 1e7;
  let y0 = Infinity, y1 = -Infinity;
  for (const pt of pts) {
    if (!ok(pt.x) || !ok(pt.y)) return verbatim;
    y0 = Math.min(y0, pt.y);
    y1 = Math.max(y1, pt.y);
  }
  if (!(y1 > y0)) return verbatim;
  const nb = Math.min(256, Math.max(16, Math.ceil(Math.sqrt(pts.length) * 4)));
  const h = (y1 - y0) / nb;
  const buckets: number[][] = Array.from({ length: nb }, () => []);
  const always: number[] = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const yi = pts[i]!.y;
    const yj = pts[(i + n - 1) % n]!.y;
    const lo = Math.min(yi, yj), hi = Math.max(yi, yj);
    if (!(hi > lo)) continue;
    if (hi - lo > (y1 - y0) / 2) { always.push(i); continue; }
    const first = Math.max(0, Math.min(nb - 1, Math.floor((lo - y0) / h)));
    const last = Math.max(0, Math.min(nb - 1, Math.floor((hi - y0) / h)));
    for (let b = first; b <= last; b++) buckets[b]!.push(i);
  }
  let qx = 0, qy = 0, inside = false;
  const toggle = (i: number) => {
    const a = pts[i]!, b = pts[(i + n - 1) % n]!;
    // Verbatim pointInLoop toggle (above).
    if (a.y > qy !== b.y > qy && qx < ((b.x - a.x) * (qy - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  };
  return (x: number, y: number) => {
    if (!ok(x) || !(y >= y0 && y < y1)) return verbatim(x, y);
    qx = x; qy = y; inside = false;
    const b = Math.max(0, Math.min(nb - 1, Math.floor((y - y0) / h)));
    for (const i of buckets[b]!) toggle(i);
    for (const i of always) toggle(i);
    return inside;
  };
}

/** Traversal of a contour-pass family at the flat depth (V4.26
 * pass-linking, f4stripmoves §4): consecutive passes LINK — feed
 * at depth from pass k's start (a closed contour ends where it
 * starts) to pass k+1's start — where the straight link stays in
 * the flat region, clearance >= toolR sample-checked at 0.5 mm
 * exactly like emitRaster's connectSafe (inside the loop, exact
 * clearance >= toolR - 0.01, the keep floor — V4.26 connectalign);
 * outside it the floor is the slope,
 * shallower than the flat, and the tip at hMax would gouge it, so
 * a rejected link re-enters from clearance (the dumbbell's neck
 * jump, clearance 4 < R). Measured (battery_v426passlink §0):
 * fixture taper strip 48 passes link into 1 entry, 189.499 ->
 * 127.532 s at the est rates (plunge+retract was 63.360 s of it);
 * fallback families save more (rect 139 passes, 628.670 ->
 * 446.771 s). Shared by buildVCarve (emission, via `linked`) and
 * vcarveFlatStats (the estimator mirror): feedMm is contour
 * perimeters + link lengths, plunges the entries from clearance
 * (estVCarve prices each entry's plunge down + rapid up), acrossMm
 * the horizontal rapids of the rejected links only (the first
 * entry's rapid is the entry chain's, excluded as before). */
export function vcarveContourTraversal(
  loop: Loop, contours: Seg[][], toolR: number,
): {
  feedMm: number; plunges: number; acrossMm: number;
  linked: boolean[]; firstPt?: Pt; lastPt?: Pt;
} {
  const pts = loopPoints(loop);
  // Connect index (v426offsetconnectindex): one build per
  // call, reused across every connect; estSamples is the
  // exact passing-form sample count sum(n_i+1) over links.
  // Hostile toolR fails at sample one — no index build.
  const starts = contours.map((lobe) => segStart(lobe[0]!));
  let estSamples = 0;
  if (vcarvePlausibleMm(toolR)) {
    for (let k = 1; k < starts.length; k++) {
      estSamples += Math.max(1, Math.ceil(dist(starts[k - 1]!, starts[k]!) / 0.5)) + 1;
    }
  }
  const connectInside = offsetConnectInsideIndex(pts, estSamples);
  const connectNear = offsetConnectDistIndex(loop, estSamples, toolR - 0.01);
  const connectSafe = (from: Pt, to: Pt): boolean => {
    const n = Math.max(1, Math.ceil(dist(from, to) / 0.5));
    for (let i = 0; i <= n; i++) {
      const px = from.x + ((to.x - from.x) * i) / n;
      const py = from.y + ((to.y - from.y) * i) / n;
      if (!connectInside(px, py)) return false;
      // Hostile toolR: no link is provably in the flat region.
      if (!vcarvePlausibleMm(toolR) || connectNear(px, py)) return false;
    }
    return true;
  };
  let feedMm = 0, plunges = 0, acrossMm = 0;
  const linked: boolean[] = [];
  let prev: Pt | undefined;
  let firstPt: Pt | undefined;
  let lastPt: Pt | undefined;
  for (let li = 0; li < contours.length; li++) {
    const lobe = contours[li]!;
    feedMm += flownLength(lobe);
    const start = starts[li]!;
    if (!firstPt) firstPt = start;
    if (prev && connectSafe(prev, start)) {
      linked.push(true);
      feedMm += dist(prev, start);
    } else {
      linked.push(false);
      plunges++;
      if (prev) acrossMm += dist(prev, start);
    }
    prev = start;
    lastPt = start;
  }
  return { feedMm, plunges, acrossMm, linked, firstPt, lastPt };
}

/** Merge adjacent collinear line segments (same direction, shared
 * vertex) into one — geometry, perimeter and start point exact.
 * Linear only, never wrapping last into first (see above). */
function coalesceCollinear(segs: Seg[]): Seg[] {
  const out: Seg[] = [];
  for (const seg of segs) {
    const prev = out[out.length - 1];
    if (
      prev?.kind === "line" && seg.kind === "line" &&
      dist(prev.p2, seg.p1) < 1e-6 &&
      collinearLines(prev, seg) &&
      (prev.p2.x - prev.p1.x) * (seg.p2.x - seg.p1.x) +
        (prev.p2.y - prev.p1.y) * (seg.p2.y - seg.p1.y) > 0
    ) {
      out[out.length - 1] = { kind: "line", p1: prev.p1, p2: seg.p2 };
    } else {
      out.push(seg);
    }
  }
  return out;
}

/** Contour-parallel clearing for the no-flat-tool fallback (F4 §4):
 * when no flat endmill clears the interior (no standard endmill fits
 * the bit, or a stale plan names none), the V-bit clears the whole
 * flat itself — boundary lobes at clearance toolR plus tip paths at
 * toolR+step, toolR+2*step, ... until the lobes vanish, mirroring
 * the F4 strip construction over the whole flat instead of the band.
 * Adjacent paths are one ridge step apart in the clearance
 * direction (<= 0.05 mm ridge between them); at the medial axis the
 * last contour sits within one step of the ridge, so the centre
 * ridge is at most step/tan(θ/2) = 0.10 mm — the sim's band
 * tolerance. (The whole-flat raster it replaces: 481 lines / 481
 * plunges on a 40x60 rect at 90°, where the family is 139 passes;
 * 1081 lines on 120x120, where the family is 539 passes. Feed is
 * flat area / step either way — the saving is plunges and rapids.)
 *
 * Three measured offsetter artifacts shape the construction
 * (battery_v426f4fallback §0, hostile shapes first-hand):
 * - A concave vertex's clearance level set arcs around the vertex
 *   at radius d, but the single offset miters the corner and cuts
 *   across the level set, leaving the pocket between arc and miter
 *   outside every contour (1.68 mm ridge on a staircase, 1.75 mm
 *   on an L). Loops with a concave vertex take the split-path
 *   lobes (offsetLoopSplit), whose vertex arcs are the level set.
 * - Direct insets can vanish at isolated values while larger
 *   insets survive (the exact neck pinch dumbbell d = 8.0 was
 *   one, until v426trimoffsetd4 fixed the sampled-vertex
 *   crossing that dropped it; it now returns its two lobes).
 *   An empty inset is skipped, not a stop;
 *   the family stops after three consecutive empty insets (the
 *   eroded set {clearance >= d} is nested, so a genuine vanish
 *   never resumes — only artifacts do, at isolated values).
 * - Past inset 21 on a circle r30 the lobes are rejected by the
 *   sampled-chord validity check (chord bias ~0.03 mm against its
 *   0.02 mm tolerance) while the single offset is exact. When both
 *   lobe paths return nothing, the single offset is rescued if it
 *   validates against the TRUE segments (dense samples, exact
 *   clearance >= d - 0.02, inside) — the dumbbell's d = 8 single
 *   offset traces the neck walls at clearance < d and is rejected
 *   by the same check, so the rescue cannot gouge.
 * Passes are ordered greedy nearest-start (deterministic, ties by
 * family order): a two-lobe family interleaved by inset ping-pongs
 * between lobes (dumbbell across 22015 mm), grouped it is 101 mm.
 *
 * The supplement raster is the safety net: horizontal runs on the
 * ridge step over flat-region points farther than one step from
 * every family path. It is empty on the rect, taper, circle,
 * dumbbell, staircase, L and sliver shapes above, and stands as
 * the whole-flat raster when the family finds nothing at all, so
 * coverage never depends on the offsetter's completeness — only
 * the cost does. The measured non-empty case
 * (battery_v426supplemente2e §0) is a neck/arm exactly one bit
 * diameter wide adjoining a wide region: the flat set there is
 * the spine segment at clearance exactly toolR, the boundary
 * lobes stop at the neck mouths (the inset at toolR pinches to
 * that segment and the offsetter drops it) and every contour at
 * d > toolR lives in the wide region, so the supplement owes the
 * spine (E outline, two 12 mm arms, dia 12: 2 lines / 35.769 mm
 * feed / 2 plunges / 32.000 mm across; dumbbell, 12 mm neck:
 * 1 line / 15.749 / 1 / 0). A neck 0.2 mm wider lets the
 * boundary lobe trace through and the supplement is empty again;
 * 0.2 mm narrower has no flat in the neck. A spine that misses
 * the y-grid is caught by the edgeYs inset line. Stats price the
 * flown supplement traversal exactly (feed/across to the moves'
 * r3 rounding, plunges exact), with the contours->supplement
 * jump inside acrossMm — the fallback stats are one entry-chain
 * section, so the chain does not carry that jump separately.
 * Known cost residual, not a coverage or pricing divergence: a
 * VERTICAL exact-width spine meets the horizontal raster as one
 * hairline run per ridge step (189 lines / 189 plunges / 3.780 mm
 * feed on a 25 mm stem at step 0.1) — correct and exactly
 * priced, but an orientation choice a future slice may revisit.
 * Shared by buildVCarve (emission) and vcarveFlatStats default
 * mode (the estimator mirror): mirror by construction, boundary
 * sections included. */
export function vcarveFallbackContours(
  loop: Loop, toolR: number, step: number,
): {
  boundary: Seg[][];
  contours: Seg[][];
  supplement: {
    lines: { y: number; runs: [number, number][] }[];
    feedMm: number; plunges: number; acrossMm: number;
    firstPt?: Pt; lastPt?: Pt;
  };
} {
  if (!vcarvePlausibleMm(toolR) || !vcarvePlausibleMm(step)) {
    return {
      boundary: [], contours: [],
      supplement: { lines: [], feedMm: 0, plunges: 0, acrossMm: 0 },
    };
  }
  const pts = loopPoints(loop);
  const ccw = areaOf(pts) > 0;
  let concave = false;
  for (let i = 0; i < loop.segs.length; i++) {
    const a = segDirEnd(loop.segs[i]!);
    const b = segDirStart(loop.segs[(i + 1) % loop.segs.length]!);
    const cross = a.x * b.y - a.y * b.x;
    if (ccw ? cross < -1e-9 : cross > 1e-9) { concave = true; break; }
  }
  const rescue = (d: number): Seg[] | null => {
    const single = offsetLoop(loop, -d);
    if (!single) return null;
    for (const s of single) {
      const sp = segPoints(s, 1);
      for (let i = 0; i + 1 < sp.length; i++) {
        const a = sp[i]!, b = sp[i + 1]!;
        const n = Math.max(1, Math.ceil(dist(a, b) / 0.25));
        for (let j = 0; j < n; j++) {
          const p = { x: a.x + ((b.x - a.x) * j) / n, y: a.y + ((b.y - a.y) * j) / n };
          const dd = distToLoopExact(p, loop);
          if (dd < d - 0.02) return null;
          if (!pointInLoop(p, pts) && dd > 0.01) return null;
        }
      }
    }
    return single;
  };
  const lobesAt = (d: number): Seg[][] => {
    if (concave) {
      const split = offsetLoopSplit(loop, -d);
      if (split.length) return split;
    }
    const all = offsetLoopAll(loop, -d);
    if (all.length) return all;
    const single = rescue(d);
    return single ? [single] : [];
  };
  const boundary = usableVcarveStep(step) ? lobesAt(toolR) : [];
  const contours: Seg[][] = [];
  if (usableVcarveStep(step)) {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const p of pts) {
      x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
      y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
    }
    const bound = Math.min(x1 - x0, y1 - y0) / 2;
    const effStep = cappedVcarveStep(step, bound - toolR);
    let emptyRun = 0;
    for (let k = 1; k < 100000; k++) {
      const d = toolR + k * effStep;
      if (d > bound + 3 * effStep) break;
      const lobes = lobesAt(d);
      if (!lobes.length) {
        if (++emptyRun >= 3) break;
        continue;
      }
      emptyRun = 0;
      contours.push(...lobes);
    }
    // Greedy nearest-start ordering (see the doc comment).
    const ordered = orderContoursGreedy(contours);
    contours.splice(0, contours.length, ...ordered);
  }
  // Supplement raster (see the doc comment): runs where the flat
  // region sits farther than one step from every family path,
  // sampled and snapped like the flat raster it backstops, with the
  // same boundary lines and horizontal-edge inset lines.
  const supplement = ((): {
    lines: { y: number; runs: [number, number][] }[];
    feedMm: number; plunges: number; acrossMm: number;
    firstPt?: Pt; lastPt?: Pt;
  } => {
    const empty = { lines: [], feedMm: 0, plunges: 0, acrossMm: 0 };
    if (!usableVcarveStep(step)) return empty;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const p of pts) {
      x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
      y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
    }
    // Supplement span is the loop height; effStep >= the contour
    // family's effStep (height >= 2*bound > bound - toolR), so the
    // near-family tolerance never undercuts the contour spacing.
    const effStep = cappedVcarveStep(step, y1 - y0);
    const cell = Math.max(0.125, effStep + 0.025);
    const grid = new Map<string, Pt[]>();
    for (const lobe of [...boundary, ...contours]) {
      for (const s of lobe) {
        const sp = segPoints(s, 1);
        for (let i = 0; i + 1 < sp.length; i++) {
          const a = sp[i]!, b = sp[i + 1]!;
          const n = Math.max(1, Math.ceil(dist(a, b) / 0.05));
          for (let j = 0; j < n; j++) {
            const p = { x: a.x + ((b.x - a.x) * j) / n, y: a.y + ((b.y - a.y) * j) / n };
            const key = `${Math.floor(p.x / cell)},${Math.floor(p.y / cell)}`;
            const bucket = grid.get(key) ?? [];
            bucket.push(p);
            grid.set(key, bucket);
          }
        }
      }
    }
    const nearFamily = (p: Pt): boolean => {
      const cx = Math.floor(p.x / cell), cy = Math.floor(p.y / cell);
      for (let i = cx - 1; i <= cx + 1; i++) {
        for (let j = cy - 1; j <= cy + 1; j++) {
          for (const q of grid.get(`${i},${j}`) ?? []) {
            if (dist(p, q) <= effStep + 0.025) return true;
          }
        }
      }
      return false;
    };
    const keep = (x: number, y: number): boolean => {
      const p = { x, y };
      if (nearFamily(p)) return false;
      return pointInLoop(p, pts) && distToLoopExact(p, loop) >= toolR - 0.01;
    };
    const sample = 0.5;
    const snap = (x: number, y: number, dir: number): number => {
      let lo = x;
      let hi = Math.max(x0, Math.min(x1, x + dir * sample));
      if (keep(hi, y)) return hi;
      for (let i = 0; i < 10; i++) {
        const mid = (lo + hi) / 2;
        if (keep(mid, y)) lo = mid;
        else hi = mid;
      }
      return lo;
    };
    const runsAt = (y: number): [number, number][] => {
      const runs: [number, number][] = [];
      let runStart: number | null = null;
      let prevX = x0;
      for (let x = x0; x <= x1 + 1e-9; x += sample) {
        const ok = keep(x, y);
        if (ok && runStart === null) runStart = x;
        if (!ok && runStart !== null) {
          runs.push([snap(runStart, y, -1), snap(prevX, y, 1)]);
          runStart = null;
        }
        prevX = x;
      }
      if (runStart !== null) runs.push([snap(runStart, y, -1), snap(prevX, y, 1)]);
      return runs;
    };
    const lines: { y: number; runs: [number, number][] }[] = [];
    const n = Math.max(0, Math.ceil((y1 - y0) / effStep));
    for (let k = 0; k <= n; k++) {
      const y = Math.min(y0 + k * effStep, y1);
      const runs = runsAt(y);
      if (runs.length) lines.push({ y, runs });
    }
    const yBot = y0 + toolR;
    const yTop = y1 - toolR;
    if (lines.length === 0 || lines[0]!.y > yBot + 0.05) {
      const runs = runsAt(yBot);
      if (runs.length) lines.unshift({ y: yBot, runs });
    }
    if (lines.length === 0 || lines[lines.length - 1]!.y < yTop - 0.05) {
      const runs = runsAt(yTop);
      if (runs.length) lines.push({ y: yTop, runs });
    }
    const edgeYs = new Set<number>();
    for (const s of loop.segs) {
      if (s.kind !== "line") continue;
      if (Math.abs(s.p1.y - s.p2.y) < 1e-9) edgeYs.add(Math.round(s.p1.y * 1e6) / 1e6);
    }
    const hasLineNear = (y: number): boolean => lines.some((l) => Math.abs(l.y - y) <= 0.05);
    for (const ey of edgeYs) {
      for (const y of [ey + toolR, ey - toolR]) {
        if (y < y0 - 1e-9 || y > y1 + 1e-9) continue;
        if (hasLineNear(y)) continue;
        const runs = runsAt(y);
        if (runs.length) lines.push({ y, runs });
      }
    }
    lines.sort((a, b) => a.y - b.y);
    // The traversal, as generated: zigzag, feed at depth only while
    // the straight path stays in the flat region, else re-enter.
    const connectSafe = (from: Pt, to: Pt): boolean => {
      const m = Math.max(1, Math.ceil(dist(from, to) / 0.5));
      for (let i = 0; i <= m; i++) {
        const p = { x: from.x + ((to.x - from.x) * i) / m, y: from.y + ((to.y - from.y) * i) / m };
        if (!pointInLoop(p, pts)) return false;
        if (distToLoopExact(p, loop) < toolR - 0.01) return false;
      }
      return true;
    };
    let feedMm = 0, plunges = 0, acrossMm = 0;
    let cur: Pt | null = null;
    let firstPt: Pt | undefined;
    let lastPt: Pt | undefined;
    let dir = 1;
    for (const line of lines) {
      const runs = dir === 1 ? line.runs : [...line.runs].reverse().map(([a, b]) => [b, a] as [number, number]);
      for (const [rx0, rx1] of runs) {
        const start: Pt = { x: rx0, y: line.y };
        const end: Pt = { x: rx1, y: line.y };
        if (!firstPt) firstPt = start;
        if (!cur) plunges++;
        else if (cur.x === start.x && cur.y === start.y) { /* already there */ }
        else if (connectSafe(cur, start)) feedMm += dist(cur, start);
        else { plunges++; acrossMm += dist(cur, start); }
        feedMm += Math.abs(rx1 - rx0);
        cur = end;
        lastPt = end;
      }
      dir = -dir;
    }
    return { lines, feedMm, plunges, acrossMm, firstPt, lastPt };
  })();
  return { boundary, contours, supplement };
}


/** Keep-grid index for the vcarveFlatStats raster mirror
 * (v426flatstatskeepindex): keep(x,y) = inside &&
 * !(distToLoopExact < inset-0.01) is paid per grid sample
 * (0.5mm x-step, effStep y-step) plus snap bisections —
 * 80x80 step0.5 is 25921 grid keeps, each a pointInLoop
 * O(pts) scan and, inside, a distToLoopExact O(segs) scan
 * (gon500 qxe pip 12.96M + dist 10.04M). The dist half needs
 * only the boolean distToLoopExact < T (AABB tree, prune
 * only past T + margin, verbatim leaf), inside is parity
 * over y-bucket edges (verbatim toggle). Gate: estKeeps
 * >= 64 and items > 64 per half, else the verbatim scan
 * (few/small dead). Guard grids / facing keep / execution
 * connect / offset connect sites keep-all/keep-one at
 * stack (one AABB builder); this wiring is disjoint
 * (flatStats raster keep only — supplement keep scan and
 * contour generation are the residuals). */
function flatStatsKeepDistIndex(
  loop: Loop,
  estKeeps: number,
  threshold: number,
): (x: number, y: number) => boolean {
  const verbatim = (x: number, y: number) =>
    distToLoopExact({ x, y }, loop) < threshold;
  if (!(estKeeps >= 64) || !(threshold > 0)) return verbatim;
  const ok = (v: number) => Number.isFinite(v) && Math.abs(v) <= 1e7;
  type Item = {
    seg: Seg;
    minX: number; minY: number; maxX: number; maxY: number;
  };
  const items: Item[] = [];
  for (const sg of loop.segs) {
    if (sg.kind === "line") {
      if (!ok(sg.p1.x) || !ok(sg.p1.y) || !ok(sg.p2.x) || !ok(sg.p2.y)) return verbatim;
      items.push({
        seg: sg,
        minX: Math.min(sg.p1.x, sg.p2.x), minY: Math.min(sg.p1.y, sg.p2.y),
        maxX: Math.max(sg.p1.x, sg.p2.x), maxY: Math.max(sg.p1.y, sg.p2.y),
      });
    } else {
      if (!ok(sg.c.x) || !ok(sg.c.y) || !ok(sg.r) || sg.r < 0 || !ok(sg.a0) || !ok(sg.a1)) return verbatim;
      const pad = 1e-7 + 1e-9 * sg.r;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      const eat = (x: number, y: number) => {
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      };
      const e0 = segStart(sg), e1 = segEnd(sg);
      eat(e0.x, e0.y); eat(e1.x, e1.y);
      const span = norm(sg.ccw ? sg.a1 - sg.a0 : sg.a0 - sg.a1) || TAU;
      const cardinals: [number, number, number][] = [
        [0, sg.c.x + sg.r, sg.c.y], [Math.PI / 2, sg.c.x, sg.c.y + sg.r],
        [Math.PI, sg.c.x - sg.r, sg.c.y], [(3 * Math.PI) / 2, sg.c.x, sg.c.y - sg.r],
      ];
      for (const [a, x, y] of cardinals) {
        const rel = sg.ccw ? norm(a - sg.a0) : norm(sg.a0 - a);
        if (rel <= span) eat(x, y);
      }
      items.push({ seg: sg, minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad });
    }
  }
  if (items.length <= 64) return verbatim;
  type Node = {
    minX: number; minY: number; maxX: number; maxY: number;
    leaf: Item[] | null; left: Node | null; right: Node | null;
  };
  const build = (lo: number, hi: number): Node => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    let cMinX = Infinity, cMinY = Infinity, cMaxX = -Infinity, cMaxY = -Infinity;
    for (let i = lo; i < hi; i++) {
      const it = items[i]!;
      minX = Math.min(minX, it.minX); maxX = Math.max(maxX, it.maxX);
      minY = Math.min(minY, it.minY); maxY = Math.max(maxY, it.maxY);
      const cx = (it.minX + it.maxX) / 2, cy = (it.minY + it.maxY) / 2;
      cMinX = Math.min(cMinX, cx); cMaxX = Math.max(cMaxX, cx);
      cMinY = Math.min(cMinY, cy); cMaxY = Math.max(cMaxY, cy);
    }
    if (hi - lo <= 8) return { minX, minY, maxX, maxY, leaf: items.slice(lo, hi), left: null, right: null };
    const mid = (lo + hi) >> 1;
    if (cMaxX > cMinX || cMaxY > cMinY) {
      const byX = cMaxX - cMinX >= cMaxY - cMinY;
      const part = items.slice(lo, hi).sort((a, b) => byX
        ? (a.minX + a.maxX) - (b.minX + b.maxX)
        : (a.minY + a.maxY) - (b.minY + b.maxY));
      for (let i = 0; i < part.length; i++) items[lo + i] = part[i]!;
    }
    return { minX, minY, maxX, maxY, leaf: null, left: build(lo, mid), right: build(mid, hi) };
  };
  const root = build(0, items.length);
  const leafDist = (x: number, y: number, sg: Seg): number => {
    // Verbatim distToSegFull leaf (above).
    const p = { x, y };
    if (sg.kind === "line") return distToSeg(p, sg.p1, sg.p2);
    const a = Math.atan2(p.y - sg.c.y, p.x - sg.c.x);
    const span = norm(sg.ccw ? sg.a1 - sg.a0 : sg.a0 - sg.a1) || TAU;
    const rel = sg.ccw ? norm(a - sg.a0) : norm(sg.a0 - a);
    if (rel <= span + 1e-9) return Math.abs(dist(p, sg.c) - sg.r);
    return Math.min(dist(p, segStart(sg)), dist(p, segEnd(sg)));
  };
  const pruneAt = threshold + 1e-7 + 1e-9 * Math.abs(threshold);
  const stack: Node[] = [];
  return (x: number, y: number) => {
    if (!ok(x) || !ok(y)) return verbatim(x, y);
    stack.length = 0;
    stack.push(root);
    while (stack.length) {
      const node = stack.pop()!;
      const dx = Math.max(node.minX - x, 0, x - node.maxX);
      const dy = Math.max(node.minY - y, 0, y - node.maxY);
      if (Math.hypot(dx, dy) >= pruneAt) continue;
      if (node.leaf) {
        for (const it of node.leaf) {
          if (leafDist(x, y, it.seg) < threshold) return true;
        }
      } else {
        stack.push(node.right!, node.left!);
      }
    }
    return false;
  };
}

function flatStatsKeepInsideIndex(
  pts: Pt[],
  estKeeps: number,
): (x: number, y: number) => boolean {
  const verbatim = (x: number, y: number) => pointInLoop({ x, y }, pts);
  if (!(estKeeps >= 64) || pts.length <= 64) return verbatim;
  const ok = (v: number) => Number.isFinite(v) && Math.abs(v) <= 1e7;
  let y0 = Infinity, y1 = -Infinity;
  for (const pt of pts) {
    if (!ok(pt.x) || !ok(pt.y)) return verbatim;
    y0 = Math.min(y0, pt.y);
    y1 = Math.max(y1, pt.y);
  }
  if (!(y1 > y0)) return verbatim;
  const nb = Math.min(256, Math.max(16, Math.ceil(Math.sqrt(pts.length) * 4)));
  const h = (y1 - y0) / nb;
  const buckets: number[][] = Array.from({ length: nb }, () => []);
  const always: number[] = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const yi = pts[i]!.y;
    const yj = pts[(i + n - 1) % n]!.y;
    const lo = Math.min(yi, yj), hi = Math.max(yi, yj);
    if (!(hi > lo)) continue;
    if (hi - lo > (y1 - y0) / 2) { always.push(i); continue; }
    const first = Math.max(0, Math.min(nb - 1, Math.floor((lo - y0) / h)));
    const last = Math.max(0, Math.min(nb - 1, Math.floor((hi - y0) / h)));
    for (let b = first; b <= last; b++) buckets[b]!.push(i);
  }
  let qx = 0, qy = 0, inside = false;
  const toggle = (i: number) => {
    const a = pts[i]!, b = pts[(i + n - 1) % n]!;
    // Verbatim pointInLoop toggle (above).
    if (a.y > qy !== b.y > qy && qx < ((b.x - a.x) * (qy - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  };
  return (x: number, y: number) => {
    if (!ok(x) || !(y >= y0 && y < y1)) return verbatim(x, y);
    qx = x; qy = y; inside = false;
    const b = Math.max(0, Math.min(nb - 1, Math.floor((y - y0) / h)));
    for (const i of buckets[b]!) toggle(i);
    for (const i of always) toggle(i);
    return inside;
  };
}

/** Flat-clearing stats for one V-carve loop (V4.16 F7; fallback
 * contours F4 §4) — the geometry buildVCarve's flat clearing
 * actually covers, for the estimator. Default mode mirrors the
 * fallback contour family (see the mode bullets below); raster mode
 * mirrors vcarveFlatRaster + the raster traversal in
 * lib/execution/toolpaths.ts buildVCarve in sampling, keep predicate,
 * y-grid, endpoint snap, zigzag order, flatConnectSafe, AND the
 * edgeYs inset lines (ey ± inset for horizontal edges — V4.16 F11):
 * an inset line is added whenever no kept grid line sits within
 * 0.05 mm of it, which with the ridge step 0.1·tan(angle/2) fires
 * only for bit angles above ~90° (at 60°/90° the grid is finer than
 * the tolerance and the inset is always covered). It returns the
 * quantities estVCarve prices, not the lines themselves:
 * - feedMm: total feed length at the flat depth (raster runs plus
 *   the at-depth connects between runs that stay in the flat).
 * - plunges: number of entries from clearance (one per connected
 *   zigzag component since V4.26 connectalign aligned the connect
 *   floor to the keep floor inset - 0.01 — snapped endpoints sit
 *   at that floor, so same-end links now feed at depth; before,
 *   the inset - 0.005 connect threshold rejected every link and
 *   plunges == lines — plus one per intra-line re-entry whose
 *   straight path dips below inset - 0.01).
 * - acrossMm: total horizontal rapid length between consecutive
 *   raster runs at clearance, EXCLUDING the first run's entry.
 *   The rapid into the first run starts at the previous section's
 *   end — within the vcarve entry, priced by the vcarve_entry_mm
 *   chain (V4.16 F12), not here; only the entry's very first
 *   section's entry rapid is inter-entry travel (E3's domain).
 * - lines: number of raster lines (informational; equals plunges
 *   when every line has one run and no run connects at depth).
 * - firstPt / lastPt: the first run's start and the last run's end
 *   in the traversal's zigzag order (V4.16 F12) — the section's
 *   entry and exit, for chaining the inter-section rapids.
 *   Undefined when the loop has no raster line.
 * - boundaryFeedMm / boundaryPlunges (V4.16 F10): the flat-boundary
 *   pass buildVCarve emits when the whole-loop offset survives
 *   (offsetLoop(loop, -toolR) non-null — the identical call the
 *   generator makes, so the gate matches by construction): the tip
 *   traces the offset loop once at the flat depth, so the feed is
 *   the offset loop's perimeter and the pass costs one plunge of
 *   gap + hMax. Under V4.25 F1 the boundary is the offset's LOBES
 *   (offsetLoopAll(loop, -toolR) — the identical call the generator
 *   makes on the flat-endmill path, so the gate matches by
 *   construction): the whole-loop offset collapses on a taper, but
 *   the flat region's boundary survives as a lobe, and the tip
 *   traces each lobe once at the flat depth — feed is the summed
 *   lobe perimeters, plunges one per lobe. The two gates agree on
 *   every loop form the chain machinery handles (rects, tapers,
 *   staircases, stadiums, chorded circles); they diverge only
 *   where the chains find nothing at all — a single full-circle
 *   arc loop, for which the generator emits zero entries (the
 *   stats price the clearing the geometry would need, the same
 *   pre-existing divergence F7's raster term already has there)
 *   — and in the sampling corner where the inradius sits within
 *   ~0.09 mm of toolR (no grid sample reaches clearance toolR);
 *   neither is gated here.
 * - boundarySections (F12 slack): one {firstPt, lastPt} per boundary
 *   lobe, both the lobe's start — the generator rapids to
 *   segStart(lobe[0]), traces the lobe, and rapids up at the same
 *   point, so the boundary pass is a chain section like any other.
 *   Inserted between the centerline and the strip/raster in
 *   buildVCarve's emission order, the vcarve_entry_mm chain prices
 *   the flown detour (centerline -> boundary -> strip, lobe ->
 *   lobe) instead of the direct jump's triangle slack — 0.063 mm
 *   on the fixture (lobe start near the strip start), 161 mm on a
 *   two-lobe dumbbell. Empty when no boundary pass is emitted.
 * - rasterInsetMm (V4.25 F1): the raster's keep threshold. Setting
 *   it selects the raster mirror above — the flat-endmill path
 *   passes toolR + flatR (the endmill's centre stays its own radius
 *   inside the flat boundary, so its disc reaches exactly the flat
 *   boundary and never the slope). The boundary offset stays toolR
 *   either way.
 * - default mode (no rasterInsetMm, no maxInsetMm — F4 §4): the
 *   no-flat-tool fallback. The stats price the contour family
 *   buildVCarve emits (vcarveFallbackContours, the identical call)
 *   through vcarveContourTraversal (V4.26 pass-linking): feedMm is
 *   flown contour lengths + link lengths plus the supplement raster's
 *   traversal feed, plunges the linked entries plus the
 *   supplement's entries, acrossMm the rejected links' rapids plus
 *   the jump into the supplement and its own across (first entry
 *   excluded, as for the raster), lines = passes + supplement
 *   lines, firstPt/lastPt the section's entry and exit, and the
 *   boundary term is the family's boundary lobes (split-path arcs
 *   at concave vertices included) with their boundarySections —
 *   so the entry chain prices the flown centerline -> boundary ->
 *   contours path.
 * - maxInsetMm (V4.25 F1, contours V4.25 F4): when set, the stats
 *   price the BAND {toolR <= clearance <= maxInsetMm} — the strip
 *   the flat endmill cannot reach — as the contour-parallel passes
 *   buildVCarve emits (vcarveStripContours, the identical call, so
 *   the mirror holds by construction) through
 *   vcarveContourTraversal (V4.26 pass-linking): feedMm is contour
 *   perimeters + link lengths, plunges the linked entries,
 *   acrossMm the rejected links' horizontal rapids (first entry
 *   excluded, as for the raster), lines = passes, firstPt/lastPt
 *   the first/last pass starts (a closed contour ends where it
 *   starts). The strip call passes rasterInsetMm = toolR and
 *   maxInsetMm = toolR + flatR (the endmill's centre region), on
 *   the ridge step.
 * - boundaryLobes (V4.25 F1): when set, the boundary is the
 *   offset's LOBES (offsetLoopAll) — the call the generator makes
 *   on the flat-endmill path; unset in raster mode, it is the
 *   whole-loop offset. The fixture script sets it on every F1 call
 *   (strip and endmill), so the mirror holds on both paths. The
 *   fallback default mode takes its boundary from the family.
 * The mirror is kept honest by the fixture test, which pins these
 * numbers against the toolpaths the generator actually emits for
 * the same loop. */
export function vcarveFlatStats(
  loop: Loop, toolR: number, step: number,
  opts?: { rasterInsetMm?: number; maxInsetMm?: number; boundaryLobes?: boolean },
): { feedMm: number; plunges: number; acrossMm: number; lines: number; firstPt?: { x: number; y: number }; lastPt?: { x: number; y: number }; boundaryFeedMm: number; boundaryPlunges: number; boundarySections: { firstPt: { x: number; y: number }; lastPt: { x: number; y: number } }[] } {
  const inset = opts?.rasterInsetMm ?? toolR;
  const maxInset = opts?.maxInsetMm;
  if (
    !vcarvePlausibleMm(toolR) || !vcarvePlausibleMm(step) ||
    !vcarvePlausibleMm(inset) ||
    (maxInset !== undefined && !Number.isFinite(maxInset))
  ) {
    return {
      feedMm: 0, plunges: 0, acrossMm: 0, lines: 0,
      boundaryFeedMm: 0, boundaryPlunges: 0, boundarySections: [],
    };
  }
  if (maxInset !== undefined) {
    // Strip contours (V4.25 F4) — see the doc bullet above. The
    // boundary term is the same lobe computation as the raster
    // path's, below.
    const contours = vcarveStripContours(loop, toolR, maxInset, step);
    const trav = vcarveContourTraversal(loop, contours, toolR);
    const { feedMm, acrossMm, firstPt, lastPt } = trav;
    const flatLobes: Seg[][] = opts?.boundaryLobes
      ? offsetLoopAll(loop, -toolR)
      : (() => { const b = offsetLoop(loop, -toolR); return b ? [b] : []; })();
    return {
      feedMm, plunges: trav.plunges, acrossMm, lines: contours.length,
      firstPt, lastPt,
      boundaryFeedMm: flatLobes.reduce((a, lobe) => a + flownLength(lobe), 0),
      boundaryPlunges: flatLobes.length,
      boundarySections: flatLobes.map((lobe) => {
        const start = segStart(lobe[0]!);
        return { firstPt: { x: start.x, y: start.y }, lastPt: { x: start.x, y: start.y } };
      }),
    };
  }
  if (opts?.rasterInsetMm === undefined) {
    // No-flat-tool fallback contours (F4 §4) — see the doc bullet
    // above. One section: contours then supplement, the internal
    // jump priced in acrossMm.
    const fam = vcarveFallbackContours(loop, toolR, step);
    const trav = vcarveContourTraversal(loop, fam.contours, toolR);
    let feedMm = trav.feedMm + fam.supplement.feedMm;
    let acrossMm = trav.acrossMm + fam.supplement.acrossMm;
    if (trav.lastPt && fam.supplement.firstPt) acrossMm += dist(trav.lastPt, fam.supplement.firstPt);
    const firstPt = trav.firstPt ?? fam.supplement.firstPt;
    const lastPt = fam.supplement.lastPt ?? trav.lastPt;
    return {
      feedMm,
      plunges: trav.plunges + fam.supplement.plunges,
      acrossMm,
      lines: fam.contours.length + fam.supplement.lines.length,
      firstPt, lastPt,
      boundaryFeedMm: fam.boundary.reduce((a, lobe) => a + flownLength(lobe), 0),
      boundaryPlunges: fam.boundary.length,
      boundarySections: fam.boundary.map((lobe) => {
        const start = segStart(lobe[0]!);
        return { firstPt: { x: start.x, y: start.y }, lastPt: { x: start.x, y: start.y } };
      }),
    };
  }
  const pts = loopPoints(loop);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const p of pts) {
    x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
    y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
  }
  // Keep-grid index (v426flatstatskeepindex): one build per
  // call, reused across every grid/snap keep; estKeeps is the
  // grid lower bound xs*ys (snaps/edgeYs only add keeps).
  const effStepEst = cappedVcarveStep(step, y1 - y0);
  const estKeeps =
    Number.isFinite(x1 - x0) && Number.isFinite(y1 - y0) &&
    x1 >= x0 && y1 >= y0 && effStepEst > 0
      ? (Math.floor((x1 - x0) / 0.5) + 1) *
        (Math.ceil((y1 - y0) / effStepEst) + 1)
      : 0;
  const keepInside = flatStatsKeepInsideIndex(pts, estKeeps);
  const keepNear = flatStatsKeepDistIndex(loop, estKeeps, inset - 0.01);
  const keep = (x: number, y: number): boolean => {
    if (!keepInside(x, y)) {
      // Exact-side lens recovery (v426rastersideexact)
      const p = { x, y };
      if (!pointInLoopExact(p, loop)) return false;
      const c = distToLoopExact(p, loop);
      if (c < inset - 0.01) return false;
      if (maxInset !== undefined && c > maxInset) return false;
      return true;
    }
    if (maxInset !== undefined) {
      const c = distToLoopExact({ x, y }, loop);
      if (c < inset - 0.01) return false;
      if (c > maxInset) return false;
      return true;
    }
    if (keepNear(x, y)) return false;
    // Exact side (v426rastersideexact): sampled keepInside flips in chord/arc lens
    return pointInLoopExact({ x, y }, loop);
  };
  const sample = 0.5;
  const snapLeft = (x: number, y: number): number => {
    let lo = Math.max(x0, x - sample);
    let hi = x;
    if (keep(lo, y)) return lo;
    for (let i = 0; i < 10; i++) {
      const mid = (lo + hi) / 2;
      if (keep(mid, y)) hi = mid;
      else lo = mid;
    }
    return hi;
  };
  const snapRight = (x: number, y: number): number => {
    let lo = x;
    let hi = Math.min(x1, x + sample);
    if (keep(hi, y)) return hi;
    for (let i = 0; i < 10; i++) {
      const mid = (lo + hi) / 2;
      if (keep(mid, y)) lo = mid;
      else hi = mid;
    }
    return lo;
  };
  const runsAt = (y: number): [number, number][] => {
    const runs: [number, number][] = [];
    let runStart: number | null = null;
    let prevX = x0;
    for (let x = x0; x <= x1 + 1e-9; x += sample) {
      const ok = keep(x, y);
      if (ok && runStart === null) runStart = x;
      if (!ok && runStart !== null) {
        runs.push([runStart, prevX]);
        runStart = null;
      }
      prevX = x;
    }
    if (runStart !== null) runs.push([runStart, prevX]);
    return runs.map(([a, b]) => [snapLeft(a, y), snapRight(b, y)] as [number, number]);
  };
  const lines: { y: number; runs: [number, number][] }[] = [];
  if (usableVcarveStep(step)) {
    const effStep = cappedVcarveStep(step, y1 - y0);
    const n = Math.max(0, Math.ceil((y1 - y0) / effStep));
    for (let k = 0; k <= n; k++) {
      const y = Math.min(y0 + k * effStep, y1);
      const runs = runsAt(y);
      if (runs.length) lines.push({ y, runs });
    }
    const yBot = y0 + inset;
    const yTop = y1 - inset;
    if (lines.length === 0 || lines[0]!.y > yBot + 0.05) {
      const runs = runsAt(yBot);
      if (runs.length) lines.unshift({ y: yBot, runs });
    }
    if (lines.length === 0 || lines[lines.length - 1]!.y < yTop - 0.05) {
      const runs = runsAt(yTop);
      if (runs.length) lines.push({ y: yTop, runs });
    }
  }
  // Interior horizontal edges (V4.16 F11 — mirrors vcarveFlatRaster):
  // the quantized grid + the two boundary lines cover the OUTER
  // top/bottom, but a concave edge falls between grid lines, and the
  // lines on either side are both too far away — their discs do not
  // meet across the edge, leaving a strip along it uncut. Add an
  // inset line on each side of every horizontal line segment; keep()
  // drops the side that lies in empty space and clips the line to
  // the valid runs. Lines are re-sorted into Y order for the zigzag
  // traversal. (With the ridge step this fires only above ~90° —
  // see the doc comment above.)
  const edgeYs = new Set<number>();
  for (const s of loop.segs) {
    if (s.kind !== "line" || !s.p1 || !s.p2) continue;
    if (Math.abs(s.p1.y - s.p2.y) < 1e-9) edgeYs.add(Math.round(s.p1.y * 1e6) / 1e6);
  }
  const hasLineNear = (y: number): boolean => lines.some((l) => Math.abs(l.y - y) <= 0.05);
  for (const ey of usableVcarveStep(step) ? edgeYs : []) {
    for (const y of [ey + inset, ey - inset]) {
      if (y < y0 - 1e-9 || y > y1 + 1e-9) continue;
      if (hasLineNear(y)) continue;
      const runs = runsAt(y);
      if (runs.length) lines.push({ y, runs });
    }
  }
  lines.sort((a, b) => a.y - b.y);
  // The traversal, as generated: zigzag (direction alternates per
  // line); between runs, feed at depth only while the straight path
  // stays inside the flat region (clearance >= R), else re-enter
  // from clearance (one plunge + one horizontal rapid at clearance).
  // Connect index (v426offsetconnectindex): one build per
  // call, reused across every connect; estSamples = total
  // runs is a lower bound (interior samples only add).
  const estSamples = lines.reduce((sum, l) => sum + l.runs.length, 0);
  const connectInside = offsetConnectInsideIndex(pts, estSamples);
  const connectNear = offsetConnectDistIndex(loop, estSamples, inset - 0.01);
  const flatConnectSafe = (from: Pt, to: Pt): boolean => {
    const d = dist(from, to);
    const m = Math.max(1, Math.ceil(d / 0.5));
    for (let i = 0; i <= m; i++) {
      const px = from.x + (to.x - from.x) * (i / m);
      const py = from.y + (to.y - from.y) * (i / m);
      if (!connectInside(px, py)) return false;
      if (connectNear(px, py)) return false;
      const p = { x: from.x + (to.x - from.x) * (i / m), y: from.y + (to.y - from.y) * (i / m) };
      if (!pointInLoopExact(p, loop)) return false;
      if (distToLoopExact(p, loop) < inset - 0.01) return false; // connectalign floor, HEAD exact recheck aligned
    }
    return true;
  };
  let feedMm = 0;
  let plunges = 0;
  let acrossMm = 0;
  let cur: Pt | null = null;
  let firstPt: Pt | undefined;
  let lastPt: Pt | undefined;
  let dir = 1;
  for (const line of lines) {
    const runs = dir === 1 ? line.runs : [...line.runs].reverse().map(([a, b]) => [b, a] as [number, number]);
    for (const [rx0, rx1] of runs) {
      const start: Pt = { x: rx0, y: line.y };
      const end: Pt = { x: rx1, y: line.y };
      if (!firstPt) firstPt = start;
      if (!cur) {
        plunges++;
      } else if (cur.x === start.x && cur.y === start.y) {
        // already there
      } else if (flatConnectSafe(cur, start)) {
        feedMm += dist(cur, start);
      } else {
        plunges++;
        acrossMm += dist(cur, start);
      }
      feedMm += Math.abs(rx1 - rx0);
      cur = end;
      lastPt = end;
    }
    dir = -dir;
  }
  // Flat-boundary pass (V4.16 F10, lobes V4.25 F1): the generator
  // emits it when the flat region's boundary survives — the
  // whole-loop offset on the V-bit path, the offset's lobes on
  // the flat-endmill path (the identical calls it makes, so the
  // gate matches by construction — the caller sets boundaryLobes
  // exactly when it is measuring the F1 path). The tip traces each
  // lobe once at the flat depth, so the feed is the summed lobe
  // perimeters and the pass costs one plunge (gap + hMax) per lobe,
  // priced by estVCarve from boundaryPlunges.
  const flatLobes: Seg[][] = opts?.boundaryLobes
    ? offsetLoopAll(loop, -toolR)
    : (() => { const b = offsetLoop(loop, -toolR); return b ? [b] : []; })();
  const boundaryFeedMm = flatLobes.reduce((a, lobe) => a + flownLength(lobe), 0);
  const boundaryPlunges = flatLobes.length;
  const boundarySections = flatLobes.map((lobe) => {
    const start = segStart(lobe[0]!);
    return { firstPt: { x: start.x, y: start.y }, lastPt: { x: start.x, y: start.y } };
  });
  return { feedMm, plunges, acrossMm, lines: lines.length, firstPt, lastPt, boundaryFeedMm, boundaryPlunges, boundarySections };
}

// ---------- exact offset ----------
function offsetSeg(s: Seg, d: number): Seg | null {
  if (s.kind === "line") {
    const dx = s.p2.x - s.p1.x, dy = s.p2.y - s.p1.y, L = Math.hypot(dx, dy);
    if (L < 1e-9) return null;
    const nx = (dy / L) * d, ny = (-dx / L) * d; // CCW loop: outward = right normal
    return { kind: "line", p1: { x: s.p1.x + nx, y: s.p1.y + ny }, p2: { x: s.p2.x + nx, y: s.p2.y + ny } };
  }
  const r2 = s.r + (s.ccw ? d : -d);
  if (r2 <= 1e-6) return null;
  return { kind: "arc", c: s.c, r: r2, a0: s.a0, a1: s.a1, ccw: s.ccw };
}
function lineLineIntersect(a1: Pt, a2: Pt, b1: Pt, b2: Pt): Pt | null {
  const d1x = a2.x - a1.x, d1y = a2.y - a1.y, d2x = b2.x - b1.x, d2y = b2.y - b1.y;
  const den = d1x * d2y - d1y * d2x;
  if (Math.abs(den) < 1e-12) return null;
  const t = ((b1.x - a1.x) * d2y - (b1.y - a1.y) * d2x) / den;
  return { x: a1.x + t * d1x, y: a1.y + t * d1y };
}
function segIntersectCandidates(a: Seg, b: Seg): Pt[] {
  if (a.kind === "line" && b.kind === "line") {
    const p = lineLineIntersect(a.p1, a.p2, b.p1, b.p2);
    return p ? [p] : [];
  }
  const lineCircle = (ln: Seg & { kind: "line" }, ar: Seg & { kind: "arc" }): Pt[] => {
    const dx = ln.p2.x - ln.p1.x, dy = ln.p2.y - ln.p1.y, L = Math.hypot(dx, dy);
    const ux = dx / L, uy = dy / L;
    const fx = ar.c.x - ln.p1.x, fy = ar.c.y - ln.p1.y;
    const t = fx * ux + fy * uy;
    const px = ln.p1.x + t * ux, py = ln.p1.y + t * uy;
    const h2 = ar.r * ar.r - (px - ar.c.x) ** 2 - (py - ar.c.y) ** 2;
    if (h2 < 0) return [];
    const h = Math.sqrt(h2);
    return [{ x: px + h * ux, y: py + h * uy }, { x: px - h * ux, y: py - h * uy }];
  };
  const circleCircle = (a2: Seg & { kind: "arc" }, b2: Seg & { kind: "arc" }): Pt[] => {
    const d = dist(a2.c, b2.c);
    if (d < 1e-9 || d > a2.r + b2.r || d < Math.abs(a2.r - b2.r)) return [];
    const t = (a2.r * a2.r - b2.r * b2.r + d * d) / (2 * d);
    const h = Math.sqrt(Math.max(0, a2.r * a2.r - t * t));
    const mx = a2.c.x + ((b2.c.x - a2.c.x) * t) / d, my = a2.c.y + ((b2.c.y - a2.c.y) * t) / d;
    const rx = (-(b2.c.y - a2.c.y) * h) / d, ry = ((b2.c.x - a2.c.x) * h) / d;
    return [{ x: mx + rx, y: my + ry }, { x: mx - rx, y: my - ry }];
  };
  if (a.kind === "line" && b.kind === "arc") return lineCircle(a, b);
  if (a.kind === "arc" && b.kind === "line") return lineCircle(b, a);
  return circleCircle(a as Seg & { kind: "arc" }, b as Seg & { kind: "arc" });
}
function onSeg(p: Pt, s: Seg, tol: number): boolean {
  if (s.kind === "line") {
    const dx = s.p2.x - s.p1.x, dy = s.p2.y - s.p1.y, L2 = dx * dx + dy * dy;
    const t = L2 ? ((p.x - s.p1.x) * dx + (p.y - s.p1.y) * dy) / L2 : 0;
    return t >= -tol / Math.max(1e-9, Math.sqrt(L2)) && t <= 1 + tol / Math.max(1e-9, Math.sqrt(L2));
  }
  const ang = Math.atan2(p.y - s.c.y, p.x - s.c.x);
  const span = s.ccw ? norm(s.a1 - s.a0) || TAU : norm(s.a0 - s.a1) || TAU;
  const rel = s.ccw ? norm(ang - s.a0) : norm(s.a0 - ang);
  const arcTol = tol / Math.max(1e-9, s.r);
  return rel <= span + arcTol || rel >= TAU - arcTol;
}

// Angle on the same 2PI branch as `ref`: atan2 wraps at +-PI, and
// naively assigning the wrapped angle to an arc endpoint makes the
// arc sweep the long way round.
function branchAngle(a: number, ref: number): number {
  while (a - ref > Math.PI) a -= TAU;
  while (a - ref < -Math.PI) a += TAU;
  return a;
}

const TRACE =
  typeof process !== "undefined" && !!process.env.TOOLPATHS_DEBUG;
const trace = (m: string) => { if (TRACE) console.error("  [offsetLoop d=" + m + "]"); };

// Two line segments are collinear when their directions are
// parallel (adjacent loop segments share a vertex, so parallel
// directions mean the same line). Used by the F13 step join: a
// split point on a straight edge has collinear neighbours.
function collinearLines(a: Seg & { kind: "line" }, b: Seg & { kind: "line" }): boolean {
  const d1x = a.p2.x - a.p1.x, d1y = a.p2.y - a.p1.y;
  const d2x = b.p2.x - b.p1.x, d2y = b.p2.y - b.p1.y;
  const l1 = Math.hypot(d1x, d1y), l2 = Math.hypot(d2x, d2y);
  if (l1 < 1e-9 || l2 < 1e-9) return false;
  return Math.abs(d1x * d2y - d1y * d2x) / (l1 * l2) < 1e-9;
}
/** Offset a closed loop by d (positive = outward for a CCW loop;
 * the loop is normalised to CCW first, so the sign is
 * orientation-independent for the caller). Joins default to the
 * true parallel curve ("round": a convex corner gets an arc of
 * radius |d| — the path a tool centre traces). "miter" keeps the
 * sharp corner where the two offset lines meet — the join a
 * SOLID boundary takes (two wall planes meet at a miter, not a
 * round): the classifier's pocket-wall outline (V4.17) is the
 * mitered outward offset of the floor outline, and a round join
 * would round the pocket's plan corners by the fillet radius.
 * Inward (d < 0) offsets miter by default: an inward round join
 * is opt-in (opts.join === "round") — only the facing contour
 * takes one (V4.14 facing corner wedge: the tool stays at or
 * above the part top there, so the disc's swing around a convex
 * vertex removes stock above the part top, never the wall
 * below; a round join on a pocket ring or profile would cut
 * into the wall). An inward join arc's points sit closer than
 * |d| to the two incident edges by construction, so the gouge
 * guard, the trim-arcs block, and the guarded wrapper's
 * min-dist guard all exempt join arcs (each in its own way —
 * see the comments there).
 *
 * This is the RAW offset: the joined parallel curve with no
 * validity guards. It self-intersects when the loop pinches at a
 * neck narrower than |d| — that is the input offsetLoopAll splits
 * into lobes. offsetLoop (below) is the guarded single-loop form. */
function offsetLoopRawDetailed(
  loop: Loop,
  d: number | number[],
  opts?: { join?: "round" | "miter" },
): { segs: Seg[]; offsets: number[]; sources: number[] } | null {
  const pts = loopPoints(loop);
  const ccw = areaOf(pts) > 0;
  let segs = loop.segs;
  // F13: a scalar offsets every segment equally (the historical
  // behaviour); an array offsets each segment individually — a
  // pocket edge shared with a deeper cut offsets by 0 (the tool
  // centre rides the shared edge) while the other edges offset by
  // the wall offset. The array follows the CCW reversal below so
  // each offset stays attached to its segment.
  const ds: number[] = Array.isArray(d) ? [...d] : loop.segs.map(() => d);
  if (ds.length !== loop.segs.length || ds.some((v) => !Number.isFinite(v))) {
    trace("per-segment offset array does not match loop");
    return null;
  }
  // Hostile coordinates refuse (suite-debt chunk17): a NaN
  // vertex priced a NaN-poisoned ring on sparse loops while
  // Inf/dense forms already nulled — no invented geometry
  // from non-finite input, uniform across loop sizes.
  for (const s of loop.segs) {
    const finite = s.kind === "line"
      ? [s.p1.x, s.p1.y, s.p2.x, s.p2.y].every(Number.isFinite)
      : [s.c.x, s.c.y, s.r, s.a0, s.a1].every(Number.isFinite);
    if (!finite) {
      trace("non-finite loop coordinate");
      return null;
    }
  }
  if (!ccw) {
    segs = [...segs].reverse().map(segReverse);
    ds.reverse();
  }
  const maxAbs = Math.max(0, ...ds.map((v) => Math.abs(v)));
  const dLabel = Array.isArray(d) ? `[${ds.map((v) => fmtTrace(v)).join(",")}]` : fmtTrace(d);
  // Offset each segment; an arc whose offset radius vanishes is
  // dropped (its neighbours meet at a miter) — only an empty loop dies.
  const kept: { orig: Seg; off: Seg; idx: number }[] = [];
  for (let si = 0; si < segs.length; si++) {
    const o = offsetSeg(segs[si], ds[si]!);
    if (o) kept.push({ orig: segs[si], off: o, idx: si });
  }
  if (!kept.length) { trace(`${dLabel} empty after arc drops`); return null; }
  const out: Seg[] = [];
  // Parallel to `out`: each output segment's own offset and source
  // segment index (-1 for a join/step segment). The sweep-fix
  // matches arcs by source index — centre+radius matching flips
  // the second of two semicircular arcs (the annulus outer loop)
  // and collapses the ring — and the guards check each segment
  // against its own offset, so a 0-offset shared edge lying on
  // the boundary never trips the min-distance guard.
  const outDs: number[] = [];
  const outSrc: number[] = [];
  const pushOut = (seg: Seg, offset: number, source: number): void => {
    out.push(seg);
    outDs.push(offset);
    outSrc.push(source);
  };
  // Round-join arcs, by identity: the trim-arcs block below must
  // not re-miter them (see there), and a splice must not shift
  // their identity — hence objects, not indices.
  const joinArcs = new Set<Seg>();
  // The i=0 join/detour sets the first segment's start to the
  // join (miter) point, but the last segment is not in `out` yet
  // to trim -- the close step below owes that trim, exactly as
  // every mid-loop join trims its predecessor. Record that the
  // first start IS a join point so the close trim is not
  // second-guessed by the closing-gap guard (v426acutemiterloop:
  // at an acute start vertex the trim amount is
  // |d|*cot(theta/2), unbounded as theta -> 0 -- rhombus
  // 60x20diag theta=36.9deg trims 3|d| -- so a 2|d|+1 gap cap
  // rejected every acute-start loop from d=1 while the same
  // loop rotated to an obtuse start formed; pocketRings flew
  // no ring and collapse read ~1 instead of the inradius).
  let closeJoin = false;
  // Threshold distance scans (v426rawprobefloor): the join /
  // swing gouge guards and the trim-arcs block each sample
  // points against the FULL boundary, but read only one
  // verdict — guardD < joinR - 0.05 (resp. R - 0.05), trim
  // dist >= trimTol - 0.05. At 256 segs that full scan is
  // ~97% of the raw probe cost (blob256 raw d1.5 6.13 CPU-ms
  // vs 0.20 miter/no-guard). These capped scans return a
  // value on the same side of `cap` as the exact min (exact
  // below cap, cap itself when the min is >= cap), so every
  // verdict is unchanged: an edge/seg whose bbox lower-bound
  // distance exceeds cap (inflated 1e-12 rel. so a rounding
  // ulp never skips a tying edge; an arc's c±|r| box contains
  // the arc) cannot hold the min below cap and is skipped,
  // the rest get the exact distToSeg/distToSegFull. Early
  // exit on the first below-cap hit only when the boundary
  // is all-finite — with a NaN in the boundary the full scan
  // propagates NaN through Math.min and the verdict reads
  // false, so the capped scan must too (NaN bbox/distance
  // never satisfies the skip test and is exact-tested).
  // Indexes build lazily, once per call, only if a guard or
  // the trim block actually samples.
  // The bbox scan alone still costs ~1.7 CPU-ms at cap
  // (512 samples x 256 boxes), so for >=64 edges/segs the
  // candidates come from a uniform grid (cell = maxAbs,
  // every cap here is <= maxAbs - 0.05): each edge/seg is
  // bucketed into the cells its bbox overlaps, a query
  // exact-tests only the buckets overlapped by the square
  // p±cap — any edge within cap of p has a point in that
  // square, hence in a queried bucket. Bucket keys are a
  // numeric cell hash; collisions only add exact-tested
  // candidates. Grid is refused (bbox scan instead) when
  // the boundary is non-finite, the insertion count would
  // blow up (tiny cell vs long edges), or the query point /
  // cap is non-finite or cap <= 0 — the fallback preserves
  // the full scan's NaN verdicts exactly.
  type CappedScanner = (
    p: Pt, cap: number, ex1?: Seg, ex2?: Seg, ex3?: Seg,
  ) => number;
  const makeCappedScanner = (
    count: number,
    boxOf: (j: number, box: Float64Array) => boolean,
    exact: (j: number, p: Pt) => number,
    excluded: ((j: number, ex1?: Seg, ex2?: Seg, ex3?: Seg) => boolean) | null,
  ): CappedScanner => {
    let box: Float64Array | null = null;
    let finite = true;
    let grid: Map<number, number[]> | null = null;
    let gridTried = false;
    let stamp: Int32Array | null = null;
    let qid = 0;
    const cell = maxAbs > 0 ? maxAbs : 1;
    const keyOf = (cx: number, cy: number): number =>
      (Math.imul(cx, 73856093) ^ Math.imul(cy, 19349663)) | 0;
    return (p, cap, ex1, ex2, ex3) => {
      if (!box) {
        box = new Float64Array(count * 4);
        for (let j = 0; j < count; j++) {
          if (!boxOf(j, box)) finite = false;
        }
      }
      if (!gridTried) {
        gridTried = true;
        if (finite && count >= 64) {
          let inserts = 0;
          for (let j = 0; j < count && inserts <= 32 * count + 8192; j++) {
            const nx = Math.floor(box[j * 4 + 2]! / cell) -
              Math.floor(box[j * 4]! / cell) + 1;
            const ny = Math.floor(box[j * 4 + 3]! / cell) -
              Math.floor(box[j * 4 + 1]! / cell) + 1;
            inserts += nx * ny;
          }
          if (inserts <= 32 * count + 8192) {
            grid = new Map();
            stamp = new Int32Array(count);
            for (let j = 0; j < count; j++) {
              const cx0 = Math.floor(box[j * 4]! / cell);
              const cx1 = Math.floor(box[j * 4 + 2]! / cell);
              const cy0 = Math.floor(box[j * 4 + 1]! / cell);
              const cy1 = Math.floor(box[j * 4 + 3]! / cell);
              for (let cx = cx0; cx <= cx1; cx++) {
                for (let cy = cy0; cy <= cy1; cy++) {
                  const k = keyOf(cx, cy);
                  const bucket = grid.get(k);
                  if (bucket) bucket.push(j);
                  else grid.set(k, [j]);
                }
              }
            }
          }
        }
      }
      let md = cap;
      if (
        grid && stamp && cap > 0 &&
        Number.isFinite(p.x) && Number.isFinite(p.y) &&
        Number.isFinite(cap)
      ) {
        const cx0 = Math.floor((p.x - cap) / cell);
        const cx1 = Math.floor((p.x + cap) / cell);
        const cy0 = Math.floor((p.y - cap) / cell);
        const cy1 = Math.floor((p.y + cap) / cell);
        if ((cx1 - cx0 + 1) * (cy1 - cy0 + 1) <= 64) {
          qid++;
          if (qid >= 2_000_000_000) { stamp.fill(0); qid = 1; }
          for (let cx = cx0; cx <= cx1; cx++) {
            for (let cy = cy0; cy <= cy1; cy++) {
              const bucket = grid.get(keyOf(cx, cy));
              if (!bucket) continue;
              for (const j of bucket) {
                if (stamp[j] === qid) continue;
                stamp[j] = qid;
                if (excluded && excluded(j, ex1, ex2, ex3)) continue;
                const dd = exact(j, p);
                if (dd < md) return dd;
              }
            }
          }
          return md;
        }
      }
      const skip = cap * (1 + 1e-12) + 1e-12;
      const skip2 = skip * skip;
      for (let j = 0; j < count; j++) {
        if (excluded && excluded(j, ex1, ex2, ex3)) continue;
        if (cap > 0) {
          const dx = Math.max(box[j * 4]! - p.x, 0, p.x - box[j * 4 + 2]!);
          const dy = Math.max(box[j * 4 + 1]! - p.y, 0, p.y - box[j * 4 + 3]!);
          if (dx * dx + dy * dy > skip2) continue;
        }
        const dd = exact(j, p);
        if (dd < md) {
          md = dd;
          if (finite) return md;
        } else if (Number.isNaN(dd)) md = NaN;
      }
      return md;
    };
  };
  const distToPtsCapped = makeCappedScanner(
    pts.length,
    (j, box) => {
      const a = pts[j]!, b = pts[(j + 1) % pts.length]!;
      box[j * 4] = Math.min(a.x, b.x);
      box[j * 4 + 1] = Math.min(a.y, b.y);
      box[j * 4 + 2] = Math.max(a.x, b.x);
      box[j * 4 + 3] = Math.max(a.y, b.y);
      return Number.isFinite(a.x) && Number.isFinite(a.y);
    },
    (j, p) => distToSeg(p, pts[j]!, pts[(j + 1) % pts.length]!),
    null,
  );
  const distToSegsCapped = makeCappedScanner(
    segs.length,
    (j, box) => {
      const s = segs[j]!;
      if (s.kind === "line") {
        box[j * 4] = Math.min(s.p1.x, s.p2.x);
        box[j * 4 + 1] = Math.min(s.p1.y, s.p2.y);
        box[j * 4 + 2] = Math.max(s.p1.x, s.p2.x);
        box[j * 4 + 3] = Math.max(s.p1.y, s.p2.y);
        return [s.p1.x, s.p1.y, s.p2.x, s.p2.y].every(Number.isFinite);
      }
      const r = Math.abs(s.r);
      box[j * 4] = s.c.x - r;
      box[j * 4 + 1] = s.c.y - r;
      box[j * 4 + 2] = s.c.x + r;
      box[j * 4 + 3] = s.c.y + r;
      return [s.c.x, s.c.y, s.r, s.a0, s.a1].every(Number.isFinite);
    },
    (j, p) => distToSegFull(p, segs[j]!),
    (j, ex1, ex2, ex3) => segs[j] === ex1 || segs[j] === ex2 || segs[j] === ex3,
  );
  const n = kept.length;
  for (let i = 0; i < n; i++) {
    const prev = kept[(i + n - 1) % n].off!, cur = kept[i].off!;
    const dPrev = ds[kept[(i + n - 1) % n].idx]!, dCur = ds[kept[i].idx]!;
    const vertex = segEnd(kept[(i + n - 1) % n].orig);
    const joinTol = 2 * maxAbs + 5;
    const cands = segIntersectCandidates(prev, cur)
      .filter((p) => onSeg(p, prev, joinTol) && onSeg(p, cur, joinTol));
    cands.sort((a, b) => dist(a, vertex) - dist(b, vertex));
    let join = cands[0];
    // The miter point, kept for the detour branch below: the
    // round-join block may clear `join`, but the detour needs the
    // point the two offset lines meet at.
    const miterPt = join;
    const adjacent = kept[i].idx === (kept[(i + n - 1) % n].idx + 1) % segs.length;
    // Vanished-arc facing swing (v426p02facing): a convex corner
    // arc whose radius is smaller than the tool (kookabus P02:
    // r=4 corners, EM9.53 R=4.7625) drops out of the inward
    // offset, its neighbours miter, and the disc on the miter
    // path cannot reach the arc's diagonal point
    // (√2·(R−r)+r > R) — a full-depth crescent above the part
    // top at every corner (14.949 mm³ counted on P02). The sharp
    // round join below never fires here (the neighbours are not
    // adjacent — the dropped arc sat between them). On the
    // facing contour only (join: "round", inward, uniform d,
    // R ≤ 2r so the swing stays inside the corner square) the
    // centre instead takes the detour shape around the ARC
    // CENTRE: the offset lines run past the miter to their
    // natural ends (tangent points, ρ = R−r past the miter) and
    // the centre swings on radius ρ the long way (sweep 2π−θ,
    // through the corner side), so the disc covers the whole
    // corner arc. The gouge guard is the sharp join's: the
    // exact swing-arc minimum against the rest of the boundary
    // (incident segs + the dropped arc excluded), refuse within
    // R−0.05 and keep the miter. The estimator prices the swing
    // growth ρ·(2·tan(θ/2)+2π−θ) per vanished arc (estFacing),
    // gated on the per-arc swing interval [dMin, dMax]
    // contourFactors scans+bisects from this block's full
    // emission geometry — natural ends, miter, neighbour
    // survival, guard (v426swingprice + v426swingnontangent)
    // — so a refused swing prices the miter it flies.
    let swingArc: Seg | null = null;
    if (
      join && opts?.join === "round" && !adjacent &&
      dPrev < 0 && dCur === dPrev &&
      (kept[i].idx - kept[(i + n - 1) % n].idx - 1 + segs.length) % segs.length === 1
    ) {
      const dropped = segs[(kept[(i + n - 1) % n].idx + 1) % segs.length]!;
      const R = Math.abs(dCur);
      if (dropped.kind === "arc" && dropped.ccw && R > dropped.r && R <= 2 * dropped.r) {
        const theta = norm(dropped.a1 - dropped.a0);
        const rho = R - dropped.r;
        const pe = segEnd(prev), cs = segStart(cur);
        if (
          theta > 1e-9 && theta < Math.PI &&
          Math.abs(dist(pe, dropped.c) - rho) < 0.01 &&
          Math.abs(dist(cs, dropped.c) - rho) < 0.01 &&
          onSeg(join, prev, 0.01) && onSeg(join, cur, 0.01)
        ) {
          const a0 = Math.atan2(pe.y - dropped.c.y, pe.x - dropped.c.x);
          const sweep = TAU - theta;
          // Exact arc-to-true-segment minimum against the
          // rest (swingArcGougesExact, v426swingarcgougeexact
          // — the 5deg sampling missed a mid-sample wall
          // approach, so this only refuses more swings; the
          // clockwise sweep re-bases to CCW [a0 - sweep, a0]).
          const rest = segs.filter(
            (s) => s !== kept[(i + n - 1) % n].orig && s !== kept[i].orig && s !== dropped,
          );
          let gouges = swingArcGougesExact(dropped.c, a0 - sweep, sweep, rho, R - 0.05, rest);
          if (!gouges) {
          const steps = Math.max(1, Math.ceil(sweep / (Math.PI / 36)));
          gouges = false;
          for (let k = 0; k <= steps; k++) {
            const a = a0 - (sweep * k) / steps;
            const p = { x: dropped.c.x + rho * Math.cos(a), y: dropped.c.y + rho * Math.sin(a) };
            const guardD = distToSegsCapped(
              p, R - 0.05,
              kept[(i + n - 1) % n].orig, kept[i].orig, dropped,
            );
            if (guardD < R - 0.05) { gouges = true; break; }
          }
          }
          if (!gouges) {
            swingArc = {
              kind: "arc", c: dropped.c, r: rho,
              a0, a1: Math.atan2(cs.y - dropped.c.y, cs.x - dropped.c.x),
              ccw: false,
            };
            join = undefined as unknown as Pt;
          }
        }
      }
    }
    // A round join is only valid if the arc stays clear of the rest
    // of the boundary ... (miter joins keep the sharp corner — see
    // the header comment — so this block is skipped for them).
    // Inward round joins are opt-in (opts.join === "round"): the
    // miter-for-inward is load-bearing for pockets and profiles
    // (a round join on a pocket ring would cut into the wall),
    // and only the facing contour takes one (V4.14 facing corner
    // wedge — the tool stays at or above the part top there, so
    // the disc's swing around the vertex removes stock above the
    // part top, never the wall below).
    if (join && ((dPrev > 0 && dCur > 0) || opts?.join === "round") && adjacent && opts?.join !== "miter") {
      // A round join is only valid if the arc stays clear of the rest
      // of the boundary: a convex corner shadowed by a nearby wall
      // (Kookabus P02 profile: the corner next to the 4 mm notch)
      // gouges with a round join, but the miter is clear — keep the
      // miter then. (The min-distance guard remains the backstop.)
      // An INWARD arc sits closer than |d| to its two incident
      // edges BY CONSTRUCTION (it is centred on their shared
      // vertex, so a point on the arc is |d|·sin φ from an
      // incident edge) — measuring against them would trip every
      // inward join. The guard measures the arc against the REST
      // of the boundary only, on the true segments. (An outward
      // arc needs no exclusion: its points sit outside the loop,
      // where the vertex is the nearest loop point, so they never
      // read closer than |d|.) The outward form likewise measures
      // the TRUE segments (distToLoopExact, v426roundjoingougeexact,
      // carried identical as enabling half of
      // v426joinsoutgougeexact): against the sampled polygon a
      // concave large-radius bay wall reads up to a sagitta closer
      // than it is (r600 span 12.5deg: 0.397), refusing joins whose
      // arc clears the true wall — and a convex wall reads farther,
      // passing joins that gouge it. The estimator mirrors
      // (segments.ts kinkJoinWindowsOut + roundJoinsOut) measure
      // exact in the same change.
      const joinR = Math.min(Math.abs(dPrev), Math.abs(dCur));
      const pe = segEnd(prev), cs = segStart(cur);
      const v = vertex;
      const a0 = Math.atan2(pe.y - v.y, pe.x - v.x);
      const a1 = Math.atan2(cs.y - v.y, cs.x - v.x);
      const span = norm(a1 - a0) || TAU;
      const steps = Math.max(1, Math.ceil(span / (Math.PI / 36)));
      let gouges = false;
      for (let k = 0; k <= steps; k++) {
        const a = a0 + (span * k) / steps;
        const p = { x: v.x + joinR * Math.cos(a), y: v.y + joinR * Math.sin(a) };
        // Exact true-segment gouge guard both branches
        // (v426roundjoingougeexact): inward capped exact
        // scan excluding incident segs (HEAD), outward
        // capped exact scan over all segs — the chorded
        // pts grid read the bay wall sagitta-short and
        // refused exact-clearing joins.
        if (dPrev < 0 || dCur < 0) {
          const guardD = distToSegsCapped(
            p, joinR - 0.05,
            kept[(i + n - 1) % n].orig, kept[i].orig,
          );
          if (guardD < joinR - 0.05) { gouges = true; break; }
        } else if (distToSegsCapped(p, joinR - 0.05) < joinR - 0.05) {
          gouges = true; break;
        }
      }
      if (!gouges) {
      // convex corner? (CCW loop: left turn at the vertex). Only at a
      // genuine sharp vertex: a dropped arc between the neighbours
      // is the vanished-arc swing above, not this join.
      const inDir = segDirEnd(kept[(i + n - 1) % n].orig);
      const outDir = segDirStart(kept[i].orig);
      const cross = inDir.x * outDir.y - inDir.y * outDir.x;
      if (cross > 0 && dist(join, vertex) > joinR + 0.01) join = undefined as unknown as Pt;
      }
    }
    if (join) {
      if (i === 0) closeJoin = true;
      if (out.length) {
        const last = out[out.length - 1];
        if (last.kind === "line") last.p2 = join;
        else last.a1 = branchAngle(Math.atan2(join.y - last.c.y, join.x - last.c.x), last.a1);
      }
      if (cur.kind === "line") pushOut({ kind: "line", p1: join, p2: cur.p2 }, dCur, kept[i].idx);
      else pushOut({ kind: "arc", c: cur.c, r: cur.r, a0: branchAngle(Math.atan2(join.y - cur.c.y, join.x - cur.c.x), cur.a0), a1: cur.a1, ccw: cur.ccw }, dCur, kept[i].idx);
    } else if (miterPt && onSeg(miterPt, prev, 0.01) && onSeg(miterPt, cur, 0.01)) {
      // Detour: the two offset lines run PAST their miter point
      // (an inward offset's lines run wall to wall), so the plain
      // arc branch would leave them crossing at the miter — a
      // self-intersecting contour the guarded offsetLoop rejects.
      // Split both lines at the miter and detour out to the arc
      // and back: ...→miter→arc-start→arc→arc-end→miter→...
      // The stubs tile the lines exactly once (no retrace), the
      // arc is unchanged, and the path touches itself at the
      // miter but never crosses (segsCross is a proper-crossing
      // test, so the shared vertex passes). At i=0 the previous
      // line is not in `out` yet — the close step trims the last
      // segment's end to this first segment's start (the miter),
      // which is the same trim. (For an outward join the miter
      // lies outside both segments' spans, so this branch never
      // fires there and the plain arc branch is unchanged.)
      if (i === 0) closeJoin = true;
      const M = miterPt;
      // Read the raw ends BEFORE trimming `last`: the previous
      // join may have pushed `cur` itself (the plain arc branch
      // pushes the offset seg, not a copy), so `last` can alias
      // `prev` — trimming it first would move `pe` to M, the arc
      // would start at M's angle instead of pe's, the M→pe stub
      // would go degenerate, and the path would gap (kookabus
      // P02 at d=1.9: the offset went null on the gap).
      const pe = segEnd(prev), cs = segStart(cur);
      if (out.length) {
        const last = out[out.length - 1];
        if (last.kind === "line") last.p2 = M;
        else last.a1 = branchAngle(Math.atan2(M.y - last.c.y, M.x - last.c.x), last.a1);
      }
      if (dist(M, pe) > 1e-6) pushOut({ kind: "line", p1: M, p2: pe }, dPrev, kept[(i + n - 1) % n].idx);
      if (dist(pe, cs) > 1e-6) {
        // The vanished-arc swing arc (around the dropped arc's
        // centre) replaces the sharp join arc (around the vertex)
        // when present; the detour shape is identical.
        const arc: Seg = swingArc ?? {
          kind: "arc", c: vertex, r: Math.abs(dCur),
          a0: Math.atan2(pe.y - vertex.y, pe.x - vertex.x),
          a1: Math.atan2(cs.y - vertex.y, cs.x - vertex.x),
          ccw: true,
        };
        joinArcs.add(arc);
        pushOut(arc, dCur, -1);
      }
      if (dist(cs, M) > 1e-6) pushOut({ kind: "line", p1: cs, p2: M }, dCur, kept[i].idx);
      if (cur.kind === "line") pushOut({ kind: "line", p1: M, p2: cur.p2 }, dCur, kept[i].idx);
      else pushOut({ kind: "arc", c: cur.c, r: cur.r, a0: branchAngle(Math.atan2(M.y - cur.c.y, M.x - cur.c.x), cur.a0), a1: cur.a1, ccw: cur.ccw }, dCur, kept[i].idx);
    } else {
      const pe = segEnd(prev), cs = segStart(cur);
      if (dist(pe, cs) > 1e-6) {
        const prevOrig = kept[(i + n - 1) % n].orig, curOrig = kept[i].orig;
        if (adjacent && prevOrig.kind === "line" && curOrig.kind === "line" && collinearLines(prevOrig, curOrig)) {
          // F13 step join: collinear neighbours with different
          // offsets have parallel offset lines and no miter; join
          // them with the perpendicular step from pe to cs. For a
          // uniform offset pe == cs and nothing is pushed, as
          // before. The step carries the previous segment's
          // offset: its first point lies |dPrev| from the edge.
          pushOut({ kind: "line", p1: pe, p2: cs }, dPrev, -1);
        } else if (
          // Shallow concave dip heal (v426shallowconcavegap,
          // offsetgapheal §4.2): a concave arc (sweep phi <
          // pi-0.01, disjoint from the semicircular-bite
          // window) between collinear line neighbours drops
          // at outward d >= r and the single join arc below
          // falls short of cs by sqrt(w^2+d^2)-d (w the mouth
          // width; r10 phi0.6 d10 gap 1.616), so contourMoves
          // flies a chord cutting the far mouth corner. The
          // true offset boundary is the two mouth-corner
          // arcs (radius d around each mouth vertex, meeting
          // at the circles' outward intersection, total sweep
          // phi — the d -> r- limit, cap length). Angled
          // mouths never reach here (their offset lines
          // miter/join above) and a tangent fillet's
          // neighbours are not collinear. Guarded like the
          // round join: sampled points must clear the rest
          // of the boundary by d-0.05, else the gapped join
          // arc stands. The classifier flags this form
          // contour_arcs [theta, r, 1] so the estimator
          // prices the healed contour, not the fillet vanish.
          !adjacent && opts?.join !== "miter" &&
          dPrev > 0 && dCur === dPrev &&
          (kept[i].idx - kept[(i + n - 1) % n].idx - 1 + segs.length) % segs.length === 1 &&
          prevOrig.kind === "line" && curOrig.kind === "line" &&
          collinearLines(prevOrig, curOrig) &&
          (prevOrig.p2.x - prevOrig.p1.x) * (curOrig.p2.x - curOrig.p1.x) +
            (prevOrig.p2.y - prevOrig.p1.y) * (curOrig.p2.y - curOrig.p1.y) > 0 &&
          (() => {
            const dropped = segs[(kept[(i + n - 1) % n].idx + 1) % segs.length]!;
            if (dropped.kind !== "arc" || dropped.ccw) return false;
            const phi = norm(dropped.a0 - dropped.a1);
            if (!(phi > 1e-9 && phi < Math.PI - 0.01)) return false;
            const v1 = segEnd(prevOrig), v2 = segStart(curOrig);
            const w = dist(v1, v2);
            if (!(w > 1e-9 && w < 2 * dCur)) return false;
            const nx = (pe.x - v1.x) / dCur, ny = (pe.y - v1.y) / dCur;
            if (Math.abs(Math.hypot(nx, ny) - 1) > 1e-6) return false;
            const h = Math.sqrt(dCur * dCur - (w / 2) * (w / 2));
            const meet = {
              x: (v1.x + v2.x) / 2 + nx * h,
              y: (v1.y + v2.y) / 2 + ny * h,
            };
            const arcs: Seg[] = [
              {
                kind: "arc", c: v1, r: dCur,
                a0: Math.atan2(pe.y - v1.y, pe.x - v1.x),
                a1: Math.atan2(meet.y - v1.y, meet.x - v1.x), ccw: true,
              },
              {
                kind: "arc", c: v2, r: dCur,
                a0: Math.atan2(meet.y - v2.y, meet.x - v2.x),
                a1: Math.atan2(cs.y - v2.y, cs.x - v2.x), ccw: true,
              },
            ];
            for (const arc of arcs) {
              if (arc.kind !== "arc") return false;
              const sweep = norm(arc.a1 - arc.a0);
              if (!(sweep > 1e-9 && sweep < Math.PI)) return false;
              const steps = Math.max(1, Math.ceil(sweep / (Math.PI / 36)));
              for (let k = 0; k <= steps; k++) {
                const a = arc.a0 + (sweep * k) / steps;
                const p = { x: arc.c.x + dCur * Math.cos(a), y: arc.c.y + dCur * Math.sin(a) };
                let guardD = Infinity;
                for (const s of segs) {
                  if (s === prevOrig || s === curOrig || s === dropped) continue;
                  guardD = Math.min(guardD, distToSegFull(p, s));
                }
                if (guardD < dCur - 0.05) return false;
              }
            }
            for (const arc of arcs) {
              joinArcs.add(arc);
              pushOut(arc, dCur, -1);
            }
            return true;
          })()
        ) {
          // Healed above: the two mouth arcs are pushed.
        } else {
          // Filled-bite heal (v426offsetgapheal, contourlength-
          // segsum §4.1): a single dropped semicircular concave
          // arc (phi ~ pi, outward uniform d >= r) leaves the
          // neighbours non-adjacent, and the single join arc
          // below (centre = prev mouth vertex, end angle toward
          // cs) falls short of cs — the seg list gaps (6.180 mm
          // at d = r = 5) and contourMoves flies the gap chord
          // to the next seg's end, gouging the far mouth corner
          // (flown min distance 2.954 mm at d = 5). The true
          // offset boundary is the two mouth-corner arcs, radius
          // d around each mouth vertex, meeting at the circles'
          // intersection on the pe/cs side — the d -> r- limit
          // of the surviving-arc contour (mouth arcs sweep
          // asin(r/d) each; healed length is the Steiner cap
          // less pi*r - 2*d*asin(r/d)).
          // Guarded like the round join: sampled points must
          // stay >= d - 0.02 from the true boundary, else the
          // existing gapped join arc stands (hook phi > pi and
          // shallow phi < pi arcs keep their existing forms and
          // estimator terms; only the bite window heals, and
          // outerContourPerim's bite term prices the healed
          // contour with it).
          let healed: Seg[] | null = null;
          const prevIdx = kept[(i + n - 1) % n].idx, curIdx = kept[i].idx;
          const droppedIdx = (prevIdx + 1) % segs.length;
          if (
            !adjacent && opts?.join !== "miter" &&
            dPrev > 0 && dCur === dPrev &&
            curIdx === (droppedIdx + 1) % segs.length
          ) {
            const dropped = segs[droppedIdx]!;
            const vNext = segStart(curOrig);
            const phi = dropped.kind === "arc" && !dropped.ccw
              ? norm(dropped.a0 - dropped.a1) : 0;
            const chordV = dist(vertex, vNext);
            if (
              phi >= Math.PI - 0.01 && phi <= Math.PI + 0.01 &&
              chordV > 1e-9 && chordV <= 2 * dCur + 1e-9 &&
              Math.abs(dist(pe, vertex) - dCur) < 1e-6 + 1e-9 * dCur &&
              Math.abs(dist(cs, vNext) - dCur) < 1e-6 + 1e-9 * dCur
            ) {
              const mx = (vertex.x + vNext.x) / 2, my = (vertex.y + vNext.y) / 2;
              const h = Math.sqrt(Math.max(0, dCur * dCur - (chordV / 2) ** 2));
              const px = -(vNext.y - vertex.y) / chordV, py = (vNext.x - vertex.x) / chordV;
              const side = Math.sign(
                (vNext.x - vertex.x) * (pe.y - vertex.y) -
                (vNext.y - vertex.y) * (pe.x - vertex.x),
              ) || Math.sign(
                (vNext.x - vertex.x) * (cs.y - vertex.y) -
                (vNext.y - vertex.y) * (cs.x - vertex.x),
              ) || 1;
              const X = { x: mx + side * h * px, y: my + side * h * py };
              const aPe = Math.atan2(pe.y - vertex.y, pe.x - vertex.x);
              const aX1 = Math.atan2(X.y - vertex.y, X.x - vertex.x);
              const aX2 = Math.atan2(X.y - vNext.y, X.x - vNext.x);
              const aCs = Math.atan2(cs.y - vNext.y, cs.x - vNext.x);
              const s1 = norm(aX1 - aPe), s2 = norm(aCs - aX2);
              if (s1 > 1e-9 && s1 <= Math.PI + 0.01 && s2 > 1e-9 && s2 <= Math.PI + 0.01) {
                const arcs: Seg[] = [
                  { kind: "arc", c: vertex, r: dCur, a0: aPe, a1: aX1, ccw: true },
                  { kind: "arc", c: vNext, r: dCur, a0: aX2, a1: aCs, ccw: true },
                ];
                let clear = true;
                for (const arc of arcs) {
                  if (arc.kind !== "arc") continue;
                  const sweep = norm(arc.a1 - arc.a0);
                  const steps = Math.max(1, Math.ceil(sweep / (Math.PI / 36)));
                  for (let k = 0; k <= steps && clear; k++) {
                    const a = arc.a0 + (sweep * k) / steps;
                    const p = { x: arc.c.x + arc.r * Math.cos(a), y: arc.c.y + arc.r * Math.sin(a) };
                    if (distToLoopExact(p, { layer: "", segs, closed: true }) < dCur - 0.02) clear = false;
                  }
                }
                if (clear) healed = arcs;
              }
            }
          }
          if (healed) {
            for (const arc of healed) {
              joinArcs.add(arc);
              pushOut(arc, dCur, -1);
            }
          } else {
            const a0 = Math.atan2(pe.y - vertex.y, pe.x - vertex.x);
            const a1 = Math.atan2(cs.y - vertex.y, cs.x - vertex.x);
            const arc: Seg = { kind: "arc", c: vertex, r: Math.abs(dCur), a0, a1, ccw: true };
            joinArcs.add(arc);
            pushOut(arc, dCur, -1);
          }
        }
      }
      pushOut(cur, dCur, kept[i].idx);
    }
  }
  // close: trim the last segment's end to the first segment's start
  // (the i=0 join set the first start but never trimmed the last end).
  // When the first start is that join point (closeJoin) the trim is
  // owed unconditionally -- the same trim every mid-loop join
  // applies, however acute the start vertex (trim |d|*cot(theta/2)).
  // The gap cap remains for the arc/step first branch, where the
  // first start is the previous offset's raw end and a large gap
  // means the walk genuinely failed to close.
  const first = out[0], last = out[out.length - 1];
  const gap = dist(segEnd(last), segStart(first));
  if (gap > 0.01) {
    if (!closeJoin && gap > 2 * maxAbs + 1) { trace(`${dLabel} closing gap ${fmtTrace(gap)}`); return null; }
    const p = segStart(first);
    if (last.kind === "line") last.p2 = p;
    else last.a1 = branchAngle(Math.atan2(p.y - last.c.y, p.x - last.c.x), last.a1);
  }
  // Fix arc sweep directions (see above) before the guards run.
  // Match by SOURCE segment index, never centre+radius: two
  // semicircular arcs share centre and radius, and the old match
  // flipped the second arc's sweep, collapsing the annulus outer
  // ring to zero area (F13 circles, V3 bug B2).
  const keptByIdx = new Map(kept.map((k) => [k.idx, k]));
  for (let oi = 0; oi < out.length; oi++) {
    const o = out[oi]!;
    if (o.kind !== "arc" || outSrc[oi]! < 0) continue;
    const orig = keptByIdx.get(outSrc[oi]!);
    if (!orig || orig.orig.kind !== "arc") continue;
    const span = norm(o.a1 - o.a0) || TAU;
    if (span >= TAU - 1e-9) continue; // full circle: direction-free
    const om = orig.orig;
    const omA = om.ccw ? norm(om.a1 - om.a0) || TAU : norm(om.a0 - om.a1) || TAU;
    const omMid = om.ccw ? om.a0 + omA / 2 : om.a0 - omA / 2;
    const omPt = { x: om.c.x + om.r * Math.cos(omMid), y: om.c.y + om.r * Math.sin(omMid) };
    const midCCW = { x: o.c.x + o.r * Math.cos(o.a0 + span / 2), y: o.c.y + o.r * Math.sin(o.a0 + span / 2) };
    const midCW = { x: o.c.x + o.r * Math.cos(o.a0 - (TAU - span) / 2), y: o.c.y + o.r * Math.sin(o.a0 - (TAU - span) / 2) };
    const wantCCW = dist(midCCW, omPt) <= dist(midCW, omPt);
    // Set the sweep flag only: a0/a1 are the join angles in loop
    // order (start = previous join, end = next join); flipping the
    // flag picks the short arc through the correct midpoint.
    if (wantCCW !== o.ccw) o.ccw = wantCCW;
  }
  // Trim arcs the neighbouring lines cross behind: when an offset arc
  // grows past the point where its two neighbouring offset lines meet
  // (erosion distance past a small corner radius), the lines cross
  // on their own segments and the arc lies closer than |d| to the
  // other wall — the true boundary is the miter, not the arc.
  // Drop the arc and join the lines at their intersection.
  // Round-JOIN arcs are exempt: their two neighbouring lines meet
  // at the miter point BY CONSTRUCTION (the lines are the two
  // offset lines of the incident edges), so for an inward join
  // the trim condition is always met and would re-miter every
  // join — undoing the round join. (For an outward join the
  // miter point lies outside both segments, so the trim never
  // fires there.) A join arc's validity is the gouge guard's
  // job, not the trim's: the guard measures the arc against the
  // rest of the boundary, and the trim must not second-guess it.
  // The miter's clearance is measured on the TRUE segments
  // (distToLoopExact, v426trimdistexact): against the 5-degree
  // sampled polygon a concave large-radius wall across a narrow
  // bay reads up to a sagitta closer than it is (r600: 0.571),
  // refusing trims whose miter clears the true wall — the kept
  // arc then self-intersects the crossed offset lines.
  // Drop degenerate (zero-length) lines: a split sub-segment
  // exactly wallOff long offsets to a point (an F13 shoulder: the
  // shared interval is shortened by the tool radius, so the
  // shoulder beside it is one radius long and its offset collapses
  // onto the corner miter). The point is already a ring vertex
  // through its neighbours, so dropping the line changes nothing
  // about the ring's shape — but the duplicate polyline point it
  // leaves behind trips selfIntersects. Keep the parallel arrays.
  for (let oi = out.length - 1; oi >= 0; oi--) {
    const o = out[oi]!;
    if (o.kind === "line" && dist(o.p1, o.p2) < 1e-9) {
      out.splice(oi, 1);
      outDs.splice(oi, 1);
      outSrc.splice(oi, 1);
    }
  }
  if (!out.length) { trace(`${dLabel} all segments degenerate`); return null; }
  let trimmed = true;
  while (trimmed) {
    trimmed = false;
    for (let i = 0; i < out.length; i++) {
      const o = out[i];
      if (o.kind !== "arc" || joinArcs.has(o)) continue;
      const prev = out[(i + out.length - 1) % out.length];
      const next = out[(i + 1) % out.length];
      if (prev.kind !== "line" || next.kind !== "line") continue;
      for (const p of segIntersectCandidates(prev, next)) {
        const trimTol = Math.min(
          Math.abs(outDs[(i + out.length - 1) % out.length]!),
          Math.abs(outDs[(i + 1) % out.length]!),
        );
        if (onSeg(p, prev, 0.01) && onSeg(p, next, 0.01) && distToLoopExact(p, loop) >= trimTol - 0.05) {
          prev.p2 = p; next.p1 = p;
          out.splice(i, 1);
          outDs.splice(i, 1);
          outSrc.splice(i, 1);
          trimmed = true;
          break;
        }
      }
      if (trimmed) break;
    }
  }
  if (Math.abs(areaOf(loopPoints({ segs: out }))) < 1e-6) { trace(`${dLabel} zero area`); return null; }
  return { segs: out, offsets: outDs, sources: outSrc };
}

function offsetLoopRaw(loop: Loop, d: number | number[], opts?: { join?: "round" | "miter" }): Seg[] | null {
  return offsetLoopRawDetailed(loop, d, opts)?.segs ?? null;
}

/** The guarded single-loop offset: the raw offset, rejected when
 * it self-intersects or violates the parallel-curve / side
 * guards. All existing callers keep this meaning; the trimming
 * offsetter (offsetLoopAll) is the one that recovers lobes from
 * a rejected offset instead of returning null. */
function offsetLoop(loop: Loop, d: number | number[], opts?: { join?: "round" | "miter" }): Seg[] | null {
  const detailed = offsetLoopRawDetailed(loop, d, opts);
  if (!detailed) return null;
  const out = detailed.segs;
  const outDs = detailed.offsets;
  const outSrc = detailed.sources;
  const dLabel = Array.isArray(d) ? `[${d.map((v) => fmtTrace(v)).join(",")}]` : fmtTrace(d);
  const pts = loopPoints(loop);
  // Touch rejection is direction-dependent (v426segscrosstolerance):
  // an INWARD raw loop that touches itself (T-touch / collinear
  // overlap) is pinched at a neck narrower than the tool and must
  // reject so the split path recovers the lobes; an OUTWARD raw
  // loop's T-touch is the crossed-spike mouth miter lying on the
  // far offset line by construction — the spike is the flown,
  // priced contour, and rejecting it on float sign flew the
  // bridge instead. Proper crossings reject in both directions.
  // Mixed/zero per-segment offsets keep the strict rejection.
  const allOutward = (Array.isArray(d) ? d : [d]).every((v) => v > 0);
  if (out.length > 1 && selfIntersects(out, !allOutward)) {
    trace(`${dLabel} self-intersects`);
    if (TRACE) for (const o of out) console.error("    si", o.kind === "line" ? `L(${fmtTrace(o.p1.x)},${fmtTrace(o.p1.y)})->(${fmtTrace(o.p2.x)},${fmtTrace(o.p2.y)})` : `A c(${fmtTrace(o.c.x)},${fmtTrace(o.c.y)}) r${fmtTrace(o.r)} a0=${fmtTrace(o.a0)} a1=${fmtTrace(o.a1)} ccw=${o.ccw}`);
    return null;
  }
  // Outward touch scope (v426outwardttouchcensus): a raw outward
  // loop that touches itself is accepted only when every segment
  // midpoint lies on the true offset boundary (the
  // offsetLoopAll fast-path criterion, per-segment offsets). The
  // census (1880-cell grid + fuzz, battery log §0) found the
  // exact-touch forms — V-notch B2 spike, rect-notch w=2d slit,
  // hook/keyhole channel kiss — midpoint-valid and priced or
  // continuous, while the deep narrow V / keyhole dive touches
  // at its mouth vertices and gouges (midpoints closer than
  // d-0.02 to the wall): offsetLoopAll bridges it via the
  // midpoint guard, but direct offsetLoop consumers (island
  // finish, classify miter outline) have no such guard, so the
  // rejection belongs here. Inward/mixed/zero offsets keep the
  // strict touch rejection above, unmoved.
  const touchScopeOutward = (Array.isArray(d) ? d : [d]).every((v) => v > 0);
  if (touchScopeOutward && out.length > 1 && rawTouchesItself(out) && !midpointsOnOffsetBoundary(out, outDs, pts, loop)) {
    trace(`${dLabel} outward touch dive (midpoint-invalid)`);
    return null;
  }
  // Shallow dent adjudication (v426outwardttouchcensus §5,
  // cohort F stack): scope-by-form, not price-the-band. A
  // shallow rect notch (w < 2d near 2d, h < d) leaves a
  // narrow rectangular slot in the raw outward loop (slot
  // width 2d-w, wall length h: w6h1 d3.175 slot 0.35x1)
  // that midpoint-valid acceptance flies as a dent
  // (222.649) while the trimrecord estimator prices the
  // bridge (220.505) — a known under-price up to
  // 3.144 mm contour at d3.175 / 13.594 at d9.525 if the
  // pin simply flipped. Rejecting the dent slot form here
  // makes offsetLoopAll bridge the mouth exactly as
  // priced. The slot is three consecutive line segments
  // forming a U: walls opposite-parallel, each shorter
  // than its offset, bottom perpendicular with width in
  // (0.01, offset] — the exact-touch slit/rescue forms
  // (slot width ~0) and deep slots (walls past the offset,
  // hook/channel forms) are excluded and fly as before.
  if (touchScopeOutward && out.length > 3) {
    const segVec = (s: Seg): { x: number; y: number; len: number } | null =>
      s.kind === "line"
        ? { x: s.p2.x - s.p1.x, y: s.p2.y - s.p1.y, len: dist(s.p1, s.p2) }
        : null;
    for (let i = 0; i < out.length; i++) {
      const a = segVec(out[i]!);
      const b = segVec(out[(i + 1) % out.length]!);
      const c = segVec(out[(i + 2) % out.length]!);
      if (a === null || b === null || c === null) continue;
      const dOff = Math.abs(outDs[(i + 1) % out.length]!);
      if (!(b.len > 0.01 && b.len <= dOff)) continue;
      if (!(a.len < dOff && c.len < dOff)) continue;
      const cross = (u: { x: number; y: number }, v: { x: number; y: number }) =>
        u.x * v.y - u.y * v.x;
      const dot = (u: { x: number; y: number }, v: { x: number; y: number }) =>
        u.x * v.x + u.y * v.y;
      if (
        Math.abs(cross(a, b)) <= 1e-9 * a.len * b.len &&
        Math.abs(cross(b, c)) <= 1e-9 * b.len * c.len
      ) continue;
      if (
        Math.abs(dot(a, b)) <= 1e-9 * a.len * b.len &&
        Math.abs(dot(b, c)) <= 1e-9 * b.len * c.len &&
        dot(a, c) < 0 &&
        Math.abs(cross(a, c)) <= 1e-9 * a.len * c.len
      ) {
        trace(`${dLabel} outward shallow dent slot (scoped)`);
        return null;
      }
    }
  }
  // Parallel-curve guard: every point of a valid offset lies at
  // distance >= its own segment's |d| from the original boundary
  // (miter vertices lie farther; round-join points lie exactly
  // |d| from the vertex). When the offset distance exceeds the
  // local half-width the offset lines cross and the joins build a
  // spurious inverted loop whose points sit closer than |d| to
  // the wall — reject it here. A 0-offset F13 segment lies ON the
  // boundary, so its threshold is 0 and the guard is vacuous for
  // it; a shared endpoint between segments of different offsets
  // is checked against the smallest incident offset (the corner
  // where a wall-offset ring steps onto the shared edge sits on
  // that edge by design).
  // Round-JOIN arcs are exempt from this guard, and so are their
  // endpoints (which are also the adjacent lines' endpoints): a
  // join arc is centred on its vertex, so its points sit closer
  // than |d| to the two incident edges BY CONSTRUCTION — its
  // endpoints lie ON them — and the guard would reject every
  // inward join. The join-block gouge guard (offsetLoopRaw) is
  // the validity check for join arcs: it measures the arc
  // against the REST of the boundary. Join arcs are identified
  // by source index (-1: built by the join logic, not offset
  // from an original segment).
  const isJoinArc = (i: number): boolean => out[i]!.kind === "arc" && outSrc[i] === -1;
  // Exact-result prefilter (v426polybandscancost, composed
  // over the drain perf/grid stack): join-arc endpoint
  // proximity (< 0.01) is looked up in a 0.01 mm grid bucket
  // (3x3 cells cover every point within 0.01) with the exact
  // dist test retained per candidate. Incident lookup,
  // distToLoop and pointInLoop keep the HEAD grids
  // (v426incidentgrid/distloopgrid/pointinloopgrid), which
  // supersede this slice's end-buckets, capped dist search
  // and loop-bbox side check. Verdicts byte-identical.
  // Numeric cell hash: collisions only add exact-tested
  // candidates, never miss one (a point within 0.01 sits in
  // the same or an adjacent cell, all 9 queried).
  const cellKey = (cx: number, cy: number) => (cx * 73856093) ^ (cy * 19349663);
  const bucketize = (items: { p: Pt; i: number }[]): Map<number, { p: Pt; i: number }[]> => {
    const m = new Map<number, { p: Pt; i: number }[]>();
    for (const it of items) {
      const k = cellKey(Math.floor(it.p.x / 0.01), Math.floor(it.p.y / 0.01));
      const arr = m.get(k);
      if (arr) arr.push(it); else m.set(k, [it]);
    }
    return m;
  };
  const nearCandidates = (
    m: Map<number, { p: Pt; i: number }[]>, p: Pt,
  ): { p: Pt; i: number }[] => {
    const cx = Math.floor(p.x / 0.01), cy = Math.floor(p.y / 0.01);
    const outC: { p: Pt; i: number }[] = [];
    for (let gx = cx - 1; gx <= cx + 1; gx++) {
      for (let gy = cy - 1; gy <= cy + 1; gy++) {
        const arr = m.get(cellKey(gx, gy));
        if (arr) outC.push(...arr);
      }
    }
    return outC;
  };
  const joinItems: { p: Pt; i: number }[] = [];
  for (let i = 0; i < out.length; i++) {
    if (isJoinArc(i)) {
      joinItems.push({ p: segStart(out[i]!), i }, { p: segEnd(out[i]!), i });
    }
  }
  // Incident lookup (v426incidentgrid): the verbatim scan is
  // O(out) per endpoint sample (4n^2 hypot on dense loops).
  // dist(p, q) < 0.01 implies |dx|, |dy| < 0.01, so q's
  // 0.01-cell differs from p's by at most 1 per axis: the
  // 3x3-cell candidates, deduped/sorted and put through the
  // original exact dist test, yield the identical offs array
  // in the identical order. Small out (<= 32 segs) keeps the
  // verbatim scan (grid overhead not earned); a non-finite
  // or huge p (|coord| > 1e7, where cell-index FP could
  // straddle) falls back to it too. Non-finite endpoints
  // never satisfy dist < 0.01 and are not bucketed; a
  // matching endpoint of a grid-path p lies within 0.01 of
  // it, hence inside the bucketed |coord| <= 1e7 + 1 bound.
  const incidentGrid = new Map<string, number[]>();
  if (out.length > 32) {
    for (let i = 0; i < out.length; i++) {
      for (const q of [segStart(out[i]!), segEnd(out[i]!)]) {
        if (!Number.isFinite(q.x) || !Number.isFinite(q.y)) continue;
        if (Math.abs(q.x) > 1e7 + 1 || Math.abs(q.y) > 1e7 + 1) continue;
        const key = `${Math.floor(q.x / 0.01)},${Math.floor(q.y / 0.01)}`;
        const cell = incidentGrid.get(key);
        if (cell) cell.push(i);
        else incidentGrid.set(key, [i]);
      }
    }
  }
  const joinBuckets = bucketize(joinItems);
  const incidentOffsets = (p: Pt): number[] => {
    const offs: number[] = [];
    const scan = (i: number): void => {
      if (dist(p, segStart(out[i]!)) < 0.01 || dist(p, segEnd(out[i]!)) < 0.01) {
        offs.push(outDs[i]!);
      }
    };
    if (
      incidentGrid.size === 0 ||
      !Number.isFinite(p.x) || !Number.isFinite(p.y) ||
      Math.abs(p.x) > 1e7 || Math.abs(p.y) > 1e7
    ) {
      for (let i = 0; i < out.length; i++) scan(i);
      return offs;
    }
    const cx = Math.floor(p.x / 0.01), cy = Math.floor(p.y / 0.01);
    const cand = new Set<number>();
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const cell = incidentGrid.get(`${cx + dx},${cy + dy}`);
        if (cell) for (const i of cell) cand.add(i);
      }
    }
    for (const i of [...cand].sort((a, b) => a - b)) scan(i);
    return offs;
  };
  // distToLoop grid (v426distloopgrid): the guard value is
  // compared and traced, so the exact md is required — a
  // uniform grid over sampled-edge bboxes, queried by
  // expanding cell rings around p. An unseen edge's bbox is
  // disjoint from the searched rect, so the edge lies
  // outside it and its distance exceeds p's distance to the
  // rect boundary; stop when best <= that boundary distance
  // (or the rect covers the grid) and md is identical to
  // the full scan. Fallback verbatim: small pts, non-finite
  // pts/p, zero extent, long-edge insertion blow-up, or p's
  // cell far from the grid. pointInLoop is indexed separately
  // (v426pointinloopgrid, insideLoop below).
  const distGrid = ((): {
    minX: number; minY: number; cell: number; dimX: number; dimY: number;
    cells: Map<number, number[]>; seen: Int32Array; stamp: number;
  } | null => {
    const n = pts.length;
    if (n <= 32) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const q of pts) {
      if (!Number.isFinite(q.x) || !Number.isFinite(q.y)) return null;
      if (q.x < minX) minX = q.x;
      if (q.y < minY) minY = q.y;
      if (q.x > maxX) maxX = q.x;
      if (q.y > maxY) maxY = q.y;
    }
    const extent = Math.max(maxX - minX, maxY - minY);
    if (!(extent > 0) || !Number.isFinite(extent)) return null;
    const dim = Math.max(1, Math.ceil(Math.sqrt(n)));
    const cell = extent / dim;
    const dimX = Math.max(1, Math.ceil((maxX - minX) / cell));
    const dimY = Math.max(1, Math.ceil((maxY - minY) / cell));
    const cells = new Map<number, number[]>();
    let insertions = 0;
    for (let j = 0; j < n; j++) {
      const a = pts[j]!, b = pts[(j + 1) % n]!;
      const cx0 = Math.min(dimX - 1, Math.max(0, Math.floor((Math.min(a.x, b.x) - minX) / cell)));
      const cx1 = Math.min(dimX - 1, Math.max(0, Math.floor((Math.max(a.x, b.x) - minX) / cell)));
      const cy0 = Math.min(dimY - 1, Math.max(0, Math.floor((Math.min(a.y, b.y) - minY) / cell)));
      const cy1 = Math.min(dimY - 1, Math.max(0, Math.floor((Math.max(a.y, b.y) - minY) / cell)));
      insertions += (cx1 - cx0 + 1) * (cy1 - cy0 + 1);
      if (insertions > 16 * n) return null;
      for (let cy = cy0; cy <= cy1; cy++) {
        for (let cx = cx0; cx <= cx1; cx++) {
          const key = cy * dimX + cx;
          const bucket = cells.get(key);
          if (bucket) bucket.push(j); else cells.set(key, [j]);
        }
      }
    }
    return { minX, minY, cell, dimX, dimY, cells, seen: new Int32Array(n), stamp: 0 };
  })();
  const distToLoopGrid = (p: Pt): number => {
    if (!distGrid || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return distToLoop(p, pts);
    const g = distGrid;
    const pcx = Math.floor((p.x - g.minX) / g.cell);
    const pcy = Math.floor((p.y - g.minY) / g.cell);
    if (pcx < -g.dimX - 2 || pcx > 2 * g.dimX + 2 || pcy < -g.dimY - 2 || pcy > 2 * g.dimY + 2) {
      return distToLoop(p, pts);
    }
    g.stamp++;
    if (g.stamp === 2147483647) { g.seen.fill(0); g.stamp = 1; }
    let md = Infinity;
    let cx0 = pcx, cx1 = pcx, cy0 = pcy, cy1 = pcy;
    for (;;) {
      for (let cy = cy0; cy <= cy1; cy++) {
        for (let cx = cx0; cx <= cx1; cx++) {
          if (cx !== cx0 && cx !== cx1 && cy !== cy0 && cy !== cy1) continue;
          if (cx < 0 || cy < 0 || cx >= g.dimX || cy >= g.dimY) continue;
          const bucket = g.cells.get(cy * g.dimX + cx);
          if (!bucket) continue;
          for (const j of bucket) {
            if (g.seen[j] === g.stamp) continue;
            g.seen[j] = g.stamp;
            md = Math.min(md, distToSeg(p, pts[j]!, pts[(j + 1) % pts.length]!));
          }
        }
      }
      if (md === 0) return md;
      if (cx0 <= 0 && cy0 <= 0 && cx1 >= g.dimX - 1 && cy1 >= g.dimY - 1) return md;
      const boundary = Math.min(
        p.x - (g.minX + cx0 * g.cell), g.minX + (cx1 + 1) * g.cell - p.x,
        p.y - (g.minY + cy0 * g.cell), g.minY + (cy1 + 1) * g.cell - p.y,
      );
      // Slack covers FP cancellation in the boundary at
      // huge coordinates: near-equal expands one more ring.
      const slack = 1e-9 * (1 + Math.abs(p.x) + Math.abs(p.y) + g.cell * Math.max(g.dimX, g.dimY));
      if (md + slack <= boundary) return md;
      cx0--; cx1++; cy0--; cy1++;
    }
  };
  const insideLoop = pointInLoopIndexed(pts);
  for (let i = 0; i < out.length; i++) {
    if (isJoinArc(i)) continue;
    const o = out[i]!;
    // segPoints: a line contributes its endpoints, an arc its
    // sampled interior too. A line's midpoint is deliberately NOT
    // checked: an F13 step segment runs from the wall offset down
    // to the shared edge, so its midpoint sits half a wall offset
    // from that edge by design.
    const samples = segPoints(o);
    for (const p of samples) {
      if (nearCandidates(joinBuckets, p).some((c) => dist(p, c.p) < 0.01)) continue;
      const endpoint = dist(p, segStart(o)) < 0.01 || dist(p, segEnd(o)) < 0.01;
      const offs = endpoint ? incidentOffsets(p) : [outDs[i]!];
      if (!offs.length) offs.push(outDs[i]!);
      const threshold = Math.min(...offs.map((v) => Math.abs(v))) - 0.05;
      // Exact-arc distance, not the sampled chord polygon
      // (v426offsetarclinedjoin): at large R the 5-degree chord
      // cuts the corner by its sagitta (0.571 at R600), so a valid
      // arc-line D join point at true distance |d| read 1.196 at
      // d1.25 — under the |d|-0.05 threshold — and every large-R
      // D offset past ~d1 rejected (collapse read ~1, not ~R/2).
      // On a concave arc the chord bias runs the other way and
      // could admit a point closer than |d| to the true wall.
      const distBoundary = loop.segs.some((sg) => sg.kind === "arc") ? distToLoopExact(p, loop) : distToLoopGrid(p);
      if (distBoundary < threshold) {
        trace(`${dLabel} min-dist guard at (${fmtTrace(p.x)},${fmtTrace(p.y)}) dist=${fmtTrace(distBoundary)}`);
        return null;
      }
      // An inward offset must stay inside the loop, an outward one
      // outside it: at a tooth where the strip is ~2|d| wide the
      // erosion pinches off and the miter lands on the wrong side.
      // At a shared endpoint the point passes when ANY incident
      // segment's side allows it (the step onto a shared edge ends
      // inside the loop, which the inward neighbour allows and
      // the 0-offset segment alone would forbid).
      // Side recheck (v426sideguardchordempty): the chord-polygon
      // side flips inside the chord/arc lens, so at d below the
      // sagitta r(1-cos2.5deg) a truly-inside sample on a large
      // convex arc reads outside and the guard empties an exact
      // offset (r200 d0.1, sagitta 0.190, after guardDist has
      // already rescued its min-dist reading). When the chord
      // side fails, recheck against the TRUE segments — rescue
      // only, no previously-accepted sample is newly rejected,
      // and the exact pass runs only on chord-side failures.
      if (distBoundary > 0.01) {
        const inside = insideLoop(p);
        let sideOk = offs.some((v) => (v < 0 ? inside : !inside));
        if (!sideOk) {
          const exactInside = pointInLoopExact(p, loop);
          sideOk = offs.some((v) => (v < 0 ? exactInside : !exactInside));
        }
        if (!sideOk) {
          trace(`${dLabel} side guard at (${fmtTrace(p.x)},${fmtTrace(p.y)})`);
          return null;
        }
      }
    }
  }
  return out;
}

// Per-segment form of offsetMidpointsValid for the outward touch
// scope above: every segment midpoint (mid-arc for arcs) sits at
// distance >= its own offset - 0.02 from the original boundary
// and outside it. A dive into a narrow notch fails on its wall
// midpoints; a spike/slit/kiss excursion passes.
function midpointsOnOffsetBoundary(out: Seg[], outDs: number[], pts: Pt[], loop?: Loop): boolean {
  const insideLoop = pointInLoopIndexed(pts);
  for (let i = 0; i < out.length; i++) {
    const s = out[i]!;
    let mid: Pt;
    if (s.kind === "line") {
      mid = { x: (s.p1.x + s.p2.x) / 2, y: (s.p1.y + s.p2.y) / 2 };
    } else {
      const span = s.ccw ? norm(s.a1 - s.a0) || TAU : -(norm(s.a0 - s.a1) || TAU);
      const a = s.a0 + span / 2;
      mid = { x: s.c.x + s.r * Math.cos(a), y: s.c.y + s.r * Math.sin(a) };
    }
    const dd = guardDist(mid, pts, Math.abs(outDs[i]!) - 0.02, loop);
    if (dd < Math.abs(outDs[i]!) - 0.02) return false;
    if (insideLoop(mid) && dd > 0.01) return false;
  }
  return true;
}

// A touch between non-adjacent sampled edges: an endpoint lying
// on the other edge within 1e-9 mm, excluding a shared endpoint
// (the round-join detour's miter). Bbox prefilter keeps the
// quadratic scan cheap on arc-sampled loops.
function rawTouchesItself(segs: Seg[]): boolean {
  const fp = loopPoints({ segs });
  const on = (p: Pt, q1: Pt, q2: Pt): boolean =>
    dist(p, q1) >= 1e-9 && dist(p, q2) >= 1e-9 && distToSeg(p, q1, q2) < 1e-9;
  for (let i = 0; i < fp.length; i++) {
    const a1 = fp[i]!, a2 = fp[(i + 1) % fp.length]!;
    for (let j = i + 2; j < fp.length; j++) {
      if (i === 0 && j === fp.length - 1) continue;
      const b1 = fp[j]!, b2 = fp[(j + 1) % fp.length]!;
      if (Math.max(a1.x, a2.x) < Math.min(b1.x, b2.x) - 1e-9 ||
          Math.max(b1.x, b2.x) < Math.min(a1.x, a2.x) - 1e-9 ||
          Math.max(a1.y, a2.y) < Math.min(b1.y, b2.y) - 1e-9 ||
          Math.max(b1.y, b2.y) < Math.min(a1.y, a2.y) - 1e-9) continue;
      if (on(a1, b1, b2) || on(a2, b1, b2) || on(b1, a1, a2) || on(b2, a1, a2)) return true;
    }
  }
  return false;
}

/** Non-finite loop coordinates (hang adjudication, Dec 20):
 * offsetLoop refuses them uniform (chunk17), but the split
 * path (offsetPieces) never returned on an Infinity vertex,
 * and the bisection bounds below read that refusal as
 * "null at every d" and invented a ~0 bound — the unsafe
 * direction (a caller skips the wire). One classifier for
 * every entry: NaN anywhere is undefined (NaN), an infinite
 * coordinate never collapses/vanishes (Infinity), and the
 * trimming offsetter invents no lobe ([]). */
function loopNonFiniteKind(loop: Loop, pts?: Pt[]): "nan" | "inf" | null {
  let inf = false;
  const scan = (v: number): boolean => {
    if (Number.isNaN(v)) return true;
    if (!Number.isFinite(v)) inf = true;
    return false;
  };
  for (const s of loop.segs) {
    const vals = s.kind === "line"
      ? [s.p1.x, s.p1.y, s.p2.x, s.p2.y]
      : [s.c.x, s.c.y, s.r, s.a0, s.a1];
    if (vals.some(scan)) return "nan";
  }
  if (pts) for (const p of pts) if (scan(p.x) || scan(p.y)) return "nan";
  return inf ? "inf" : null;
}

/** The collapse distance of a loop (V4.24 ringfit): the largest
 * wall offset at which the loop still forms a ring — the offset
 * of the loop by -d is non-null. Found by bisection on the
 * guarded offsetLoop itself, so it agrees with pocketRings by
 * construction: a loop whose collapse is at or below the plan's
 * wall offset forms no ring at that offset, and the estimator's
 * skip test (collapse <= genWallOff) charges exactly the loops
 * the generator flattens.
 * Returns the smallest d proven null — an UPPER bound on the
 * true collapse, within ~0.05 of it: past the true collapse
 * offsetLoop returns an inverted sliver for ~0.05 mm (its
 * min-dist guard tolerates 0.05) before going null, so the
 * bracket top starts at min(bw,bh)/2 + 0.1 and doubles until
 * null. Callers round the result UP (ceil to 3 dp) — the skip
 * test must err toward charging a skipped loop, never toward
 * skipping a real ring. Returns Infinity when the offset
 * never goes null (a degenerate loop) — the caller must not
 * skip such a loop.
 * Pinch guard (v426collapsepinchguard): offsetLoop null-ness
 * is NOT monotone in d for pinched loops — form-after-null
 * bands exist (spike half-width 1.5 on a 60x40 body: null at
 * 1.578, forming again at 3.175 and 6.35), so a plain
 * bisection lands on an arbitrary null inside the bands and
 * UNDERSTATES forming offsets above it, skipping flown rings
 * — the unsafe direction. After the bisection, scan the
 * remaining bracket (hi, min(bw,bh)/2 + 0.1] at 0.1 mm steps
 * (at most ~256 probes, so a huge loop's step widens) for a
 * forming offset; when one exists, bisect the last forming
 * sample up to its proven-null neighbour and return that —
 * an upper bound on the last detected form band. Bands
 * narrower than the scan step can still hide (filed residual);
 * no detected form returns the bisection result unchanged, so
 * legit rect/circle/triangle collapse is unmoved. Collapse is
 * pinch-collapse of the NON-trimming offsetLoop, never an
 * inradius or trim distance: a 60x20 rhombus reads 1.000
 * (inradius 9.49, offsetLoopAll forms to 9.49) because
 * offsetLoop itself is null from d ~= 1 and pocketRings flies
 * no ring there — correct as ring-proof, wrong as geometry.
 * Consumers must not treat it as inradius/trim/cap
 * (trimcapcensus §0.2).
 * Chevron band (v426chevroncollapseband, composed here with
 * v426chevronmulticomp multi-start): at a concave notch the
 * single miter offset is the intersection of offset
 * half-planes, but the true erosion boundary arcs around the
 * notch vertex at radius d — the miter polygon collapses to a
 * point before the erosion lobe vanishes (chevron single
 * 8.957, lobe to ~9.257, inradius 9.271). When the single
 * polygon has collapsed to ~a point at lo (area <= 1% of bbox;
 * acute/pinch forms excluded) and the loop has a concave
 * vertex or an arc, the bound extends to the inradius by
 * pattern search, capped at hi + max(0.9, 0.15*hi); past the
 * cap or at/below hi+0.001, hi is byte-identical. Multi-start
 * (chevronmulticomp): local starts alone (collapsing centroid
 * + stride-8 vertices + 0.85hi centroid + loop centroid) are a
 * local max — a far lobe component can be missed depending on
 * seg-list rotation (half-annulus widened lobe: local 9.500
 * vs inradius 9.800, rotation 1 of 6). Starts therefore also
 * sample the collapsing walk uniformly by arc length (up to
 * 32, spacing ~hi/2), which is rotation- and index-density-
 * invariant; single-component forms find the same max.
 * Pins: chevron_multicomp.test.ts. */
export function loopCollapseMm(loop: Loop, pts: Pt[]): number {
  const nf = loopNonFiniteKind(loop, pts);
  if (nf) return nf === "nan" ? NaN : Infinity;
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  let lo = 0;
  let hi = Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) / 2 + 0.1;
  const bracketTop = hi;
  let guard = 0;
  while (offsetLoop(loop, -hi) && guard < 10) { hi = hi * 2 + 0.1; guard++; }
  if (offsetLoop(loop, -hi)) return Infinity;
  for (let i = 0; i < 16; i++) {
    const mid = (lo + hi) / 2;
    if (offsetLoop(loop, -mid)) lo = mid; else hi = mid;
    if (hi - lo < 1e-4) break;
  }
  // Pinch guard: a forming offset above the bisection's null
  // means the bisection understated the collapse. hi >=
  // bracketTop means the offset formed past the bbox bound
  // and the bracket doubled — already erring toward charging,
  // and the scan range is empty.
  if (hi < bracketTop) {
    const step = Math.max(0.1, (bracketTop - hi) / 256);
    let lastForm = -1;
    for (let d = hi + step; d < bracketTop; d += step) {
      if (offsetLoop(loop, -d)) lastForm = d;
    }
  if (lastForm >= 0) {
    // lastForm + step is a scanned null sample (or bracketTop,
    // proven null before the bisection): bisect the band's top.
    let a = lastForm;
    let b = Math.min(lastForm + step, bracketTop);
    for (let i = 0; i < 16; i++) {
      const mid = (a + b) / 2;
      if (offsetLoop(loop, -mid)) a = mid; else b = mid;
      if (b - a < 1e-4) break;
    }
    lo = a;
    hi = b;
  }
  }
  // Chevron-band extension (see doc): gated, else hi unchanged.
  if (!Number.isFinite(hi) || hi <= 0 || hi > 100 || lo <= 0) return hi;
  const bw = Math.max(...xs) - Math.min(...xs);
  const bh = Math.max(...ys) - Math.min(...ys);
  if (!Number.isFinite(bw * bh) || bw <= 0 || bh <= 0) return hi;
  const ccw = areaOf(pts) > 0;
  let concaveOrArc = false;
  for (let i = 0; i < loop.segs.length && !concaveOrArc; i++) {
    const sg = loop.segs[i]!;
    if (sg.kind === "arc") { concaveOrArc = true; break; }
    const prev = loop.segs[(i + loop.segs.length - 1) % loop.segs.length]!;
    if (prev.kind !== "line") { concaveOrArc = true; break; }
    const cross =
      (sg.p1.x - prev.p1.x) * (sg.p2.y - sg.p1.y) -
      (sg.p1.y - prev.p1.y) * (sg.p2.x - sg.p1.x);
    if (ccw ? cross < -1e-12 : cross > 1e-12) concaveOrArc = true;
  }
  if (!concaveOrArc) return hi;
  const atLo = offsetLoop(loop, -lo);
  if (!atLo) return hi;
  const loPts = loopPoints({ segs: atLo });
  if (!loPts.length || Math.abs(areaOf(loPts)) > 0.01 * bw * bh) return hi;
  // Inradius pattern search, multi-start: collapsing centroid
  // + stride vertices + 0.85hi centroid + loop centroid (the
  // erosion-adjacent starts) PLUS arc-length-uniform starts
  // along the collapsing walk (far-lobe components; spacing
  // ~hi/2, at most 32). A step never exceeds 0.9 * current
  // clearance, so the walk stays inside.
  const starts: Pt[] = [];
  const centroid = (q: Pt[]): Pt => ({
    x: q.reduce((t, p) => t + p.x, 0) / q.length,
    y: q.reduce((t, p) => t + p.y, 0) / q.length,
  });
  starts.push(centroid(loPts));
  const stride = Math.max(1, Math.floor(loPts.length / 8));
  for (let i = 0; i < loPts.length; i += stride) starts.push(loPts[i]!);
  const at85 = offsetLoop(loop, -0.85 * hi);
  if (at85) starts.push(centroid(loopPoints({ segs: at85 })));
  if (pts.length) starts.push(centroid(pts));
  {
    const cum = [0];
    for (let i = 0; i < loPts.length; i++) {
      const a = loPts[i]!, b = loPts[(i + 1) % loPts.length]!;
      cum.push(cum[i]! + Math.hypot(b.x - a.x, b.y - a.y));
    }
    const per = cum[loPts.length]!;
    if (per > 0) {
      const nArc = Math.min(32, Math.max(8, Math.ceil(per / Math.max(1, hi * 0.5))));
      for (let j = 0; j < nArc; j++) {
        const target = (per * j) / nArc;
        let i = 0;
        while (i < loPts.length - 1 && cum[i + 1]! < target) i++;
        const a = loPts[i]!, b = loPts[(i + 1) % loPts.length]!;
        const segLen = cum[i + 1]! - cum[i]!;
        const f = segLen > 0 ? (target - cum[i]!) / segLen : 0;
        starts.push({ x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f });
      }
    }
  }
  let best = 0;
  for (const s0 of starts) {
    if (!pointInLoop(s0, pts)) continue;
    let p = { ...s0 };
    let v = distToLoopExact(p, loop);
    let pstep = Math.max(0.25, hi * 0.05);
    let evals = 0;
    while (pstep > 2e-4 && evals < 2000) {
      const use = Math.min(pstep, v * 0.9);
      if (use <= 2e-4) break;
      let improved = false;
      for (let k = 0; k < 8; k++) {
        const q = {
          x: p.x + use * Math.cos((k * Math.PI) / 4),
          y: p.y + use * Math.sin((k * Math.PI) / 4),
        };
        evals++;
        const w = distToLoopExact(q, loop);
        if (w > v + 1e-12) { p = q; v = w; improved = true; break; }
      }
      if (!improved) pstep /= 2;
    }
    if (v > best) best = v;
  }
  if (best > hi + 0.001 && best <= hi + Math.max(0.9, 0.15 * hi)) {
    return best + 2e-4;
  }
  return hi;
}

/** The lobe-collapse distance of a loop
 * (v426offsetfailedwire, tabbedlobesplit §4.2): the smallest
 * inward wall offset proven to produce NO lobe from the
 * trimming offsetter — offsetLoopAll(loop, -d) empty, the
 * exact call buildProfile makes for a through-cut wire, so a
 * wire at wallOff >= the result flies nothing
 * (offset_failed / tool_too_large). loopCollapseMm above is
 * the NON-trimming offsetLoop threshold: a pinched wire
 * whose lobes survive flies well past it (dumbbell 8+8
 * neck1: collapse 2.249, lobes at d 3.175, none at 6.35 —
 * lobe collapse 3.990), so collapse alone must never zero a
 * profile wire. Bisection on offsetLoopAll itself, mirroring
 * loopCollapseMm: bracket top starts at min(bw,bh)/2 + 0.1
 * and doubles while lobes survive; returns the smallest d
 * proven empty — an UPPER bound on the true threshold, so a
 * caller rounding UP (ceil 3 dp) and skipping at
 * wallOff >= the result errs toward charging a vanished
 * wire in the sub-0.001 window, never toward skipping a
 * flown one. The one non-monotone form is the exact
 * tangency point (dumbbell neck2: empty at d = 2.00 exactly,
 * lobes either side — offsetnullgen's domain); a measure-zero
 * point below the threshold charges as today, the safe
 * direction. Infinity when lobes survive every bracket
 * (degenerate loop) — the caller must not skip such a wire. */
export function loopLobeCollapseMm(loop: Loop, pts: Pt[]): number {
  const nf = loopNonFiniteKind(loop, pts);
  if (nf) return nf === "nan" ? NaN : Infinity;
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  let lo = 0;
  let hi = Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) / 2 + 0.1;
  let guard = 0;
  while (offsetLoopAll(loop, -hi).length && guard < 10) { hi = hi * 2 + 0.1; guard++; }
  if (offsetLoopAll(loop, -hi).length) return Infinity;
  for (let i = 0; i < 16; i++) {
    const mid = (lo + hi) / 2;
    if (offsetLoopAll(loop, -mid).length) lo = mid; else hi = mid;
    if (hi - lo < 1e-4) break;
  }
  return hi;
}

/** The lobe inradius bound of a loop (v426pinchloberecord):
 * an UPPER bound on the largest inward offset at which
 * offsetLoopAll(loop, -d) still leaves a lobe — the exact
 * call buildProfile flies for a through-cut wire. Where
 * loopCollapseMm (the non-trimming offsetLoop) collapses at
 * a pinch neck while lobes survive on both sides, this
 * separates a pinch wire that flies nothing (kookabus P02
 * loop 1: collapse 0.443, bound 0.651, lobes 0 at EM1.59
 * wallOff 0.794) from one whose lobes fly (P03: collapse
 * 0.201, bound 1.349, lobes 1) — no collapse threshold
 * separates them. Measured by a grid over the bbox (step
 * sized for ~5k cells, floor 0.05): the bound is the max
 * exact distance-to-boundary over interior cell centres,
 * plus the cell half-diagonal (any interior point's
 * clearance is within a half-diagonal of its cell centre's
 * distance; a point in a boundary-straddling cell whose
 * centre is outside has clearance at most the
 * half-diagonal), plus 0.011 for offsetLoopAll's sliver
 * tolerance (it returns a sliver lobe ~0.01 past the true
 * inradius: rect 6x20 lobes vanish at 3.010 for a true 3).
 * Bisecting offsetLoopAll itself measured 83 s over the
 * five kookabus through-cut wires (386-seg loops); the
 * grid bound measures the same five in <1 s and stays
 * within ~0.06 of the bisected values. (A 20k-cell grid
 * allocating a point per cell deterministically broke the
 * OCCT kernel on the next solid — deleted-object error in
 * finding6 — so the grid stays lean: ~5k cells, one reused
 * point.) A caller rounding
 * UP (ceil 3 dp) and skipping at wallOff >= the result
 * never skips a flown lobe; the slack band stays priced.
 * Infinity when the bound exceeds cap (no proof to carry
 * at candidate wall offsets) or no interior cell is found. */
// v426lobeinradiusindex: guard index for the lattice below.
// ~5000 cells x pointInLoop O(pts) + distToLoopExact O(segs)
// is quadratic in outline density (dense DXF: gon2000
// qxe10.08M, subRect5000seg qxe25.44M, comb6492 qxe33.14M).
// Both halves indexed, byte-identical, keep-all: pip edges
// y-bucketed by [minY,maxY) (tall edges scanned per query,
// verbatim toggle expression on snapshot coords, a/b order
// preserved); dist segs in a uniform AABB grid (segs spanning
// >256 cells scanned per query, ring expansion until the
// padded visited-rect boundary lower bound >= bestD —
// unvisited seg AABBs are disjoint from the visited rect and
// distToSegFull >= dist to AABB, so the min is exact).
// Gates independent per half (cells>=256, pts>=128 / segs>=64,
// finite |coords|<=1e6, well-formed segs); a gated-out half
// runs the verbatim base scan, so hostile NaN/null/huge
// forms stand (null seg throws only if dist is reached).
// Snapshot per call, no cross-call cache. Guard grids
// keep-all; pointInLoopIndexed/dist-grid keep-one at stack.
function lobeInradiusIndex(
  loop: Loop,
  pts: Pt[],
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  cells: number,
): { pip: ((p: Pt) => boolean) | null; dist: ((p: Pt) => number) | null } {
  const MAG = 1e6;
  const finiteCap = (v: number) => Number.isFinite(v) && Math.abs(v) <= MAG;
  let pip: ((p: Pt) => boolean) | null = null;
  if (cells >= 256 && pts.length >= 128 && pts.every((q) => q && finiteCap(q.x) && finiteCap(q.y))) {
    const n = pts.length;
    const ax = new Float64Array(n), ay = new Float64Array(n);
    const bx = new Float64Array(n), by = new Float64Array(n);
    const rows = Math.min(512, Math.max(16, Math.round(Math.sqrt(n) * 4)));
    const rowH = (y1 - y0) / rows;
    const buckets: number[][] = Array.from({ length: rows }, () => []);
    const tall: number[] = [];
    for (let i = 0; i < n; i++) {
      const a = pts[i]!, b = pts[(i + n - 1) % n]!;
      ax[i] = a.x; ay[i] = a.y; bx[i] = b.x; by[i] = b.y;
      const lo = Math.min(a.y, b.y), hi = Math.max(a.y, b.y);
      const r0 = Math.min(rows - 1, Math.max(0, Math.floor((lo - y0) / rowH)));
      const r1 = Math.min(rows - 1, Math.max(0, Math.floor((hi - y0) / rowH)));
      if (r1 - r0 + 1 > 64) tall.push(i);
      else for (let r = r0; r <= r1; r++) buckets[r]!.push(i);
    }
    pip = (p: Pt): boolean => {
      let inside = false;
      const row = Math.min(rows - 1, Math.max(0, Math.floor((p.y - y0) / rowH)));
      for (const list of [buckets[row]!, tall])
        for (const i of list)
          if (ay[i]! > p.y !== by[i]! > p.y && p.x < ((bx[i]! - ax[i]!) * (p.y - ay[i]!)) / (by[i]! - ay[i]!) + ax[i]!)
            inside = !inside;
      return inside;
    };
  }
  let dist: ((p: Pt) => number) | null = null;
  const segs = loop ? loop.segs : undefined;
  if (cells >= 256 && Array.isArray(segs) && segs.length >= 64) {
    const m = segs.length;
    const sX0 = new Float64Array(m), sX1 = new Float64Array(m);
    const sY0 = new Float64Array(m), sY1 = new Float64Array(m);
    let ok = true;
    let gx0 = x0, gx1 = x1, gy0 = y0, gy1 = y1;
    for (let i = 0; i < m && ok; i++) {
      const s = segs[i]!;
      if (!s || typeof s !== "object") { ok = false; break; }
      if (s.kind === "line") {
        if (!s.p1 || !s.p2 || !finiteCap(s.p1.x) || !finiteCap(s.p1.y) || !finiteCap(s.p2.x) || !finiteCap(s.p2.y)) { ok = false; break; }
        sX0[i] = Math.min(s.p1.x, s.p2.x); sX1[i] = Math.max(s.p1.x, s.p2.x);
        sY0[i] = Math.min(s.p1.y, s.p2.y); sY1[i] = Math.max(s.p1.y, s.p2.y);
      } else if (s.kind === "arc") {
        if (!s.c || !finiteCap(s.c.x) || !finiteCap(s.c.y) || !finiteCap(s.r) || !Number.isFinite(s.a0) || !Number.isFinite(s.a1)) { ok = false; break; }
        const ar = Math.abs(s.r);
        sX0[i] = s.c.x - ar; sX1[i] = s.c.x + ar;
        sY0[i] = s.c.y - ar; sY1[i] = s.c.y + ar;
      } else { ok = false; break; }
      gx0 = Math.min(gx0, sX0[i]!); gx1 = Math.max(gx1, sX1[i]!);
      gy0 = Math.min(gy0, sY0[i]!); gy1 = Math.max(gy1, sY1[i]!);
    }
    if (ok) {
      // Seg-AABB BVH (keep-all, leaf 8, centroid median split):
      // branch-and-bound exact nearest — node lower bound
      // padded >= bestD prunes, distToSegFull verbatim at
      // leaves, exact same min as the full scan.
      const order = Array.from({ length: m }, (_, i) => i);
      const nX0: number[] = [], nX1: number[] = [], nY0: number[] = [], nY1: number[] = [];
      const nL: number[] = [], nR: number[] = [], nS: number[] = [], nC: number[] = [];
      const build = (lo: number, hi: number): number => {
        const node = nX0.length;
        nX0.push(0); nX1.push(0); nY0.push(0); nY1.push(0);
        nL.push(-1); nR.push(-1); nS.push(lo); nC.push(hi - lo);
        let x0b = Infinity, x1b = -Infinity, y0b = Infinity, y1b = -Infinity;
        let cx0 = Infinity, cx1 = -Infinity, cy0 = Infinity, cy1 = -Infinity;
        for (let k = lo; k < hi; k++) {
          const i = order[k]!;
          x0b = Math.min(x0b, sX0[i]!); x1b = Math.max(x1b, sX1[i]!);
          y0b = Math.min(y0b, sY0[i]!); y1b = Math.max(y1b, sY1[i]!);
          const cx = (sX0[i]! + sX1[i]!) / 2, cy = (sY0[i]! + sY1[i]!) / 2;
          cx0 = Math.min(cx0, cx); cx1 = Math.max(cx1, cx);
          cy0 = Math.min(cy0, cy); cy1 = Math.max(cy1, cy);
        }
        nX0[node] = x0b; nX1[node] = x1b; nY0[node] = y0b; nY1[node] = y1b;
        if (hi - lo > 8 && (cx1 > cx0 || cy1 > cy0)) {
          const axisX = cx1 - cx0 >= cy1 - cy0;
          const mid = (lo + hi) >> 1;
          const slice = order.slice(lo, hi).sort((a, b) =>
            axisX
              ? sX0[a]! + sX1[a]! - (sX0[b]! + sX1[b]!)
              : sY0[a]! + sY1[a]! - (sY0[b]! + sY1[b]!),
          );
          for (let k = lo; k < hi; k++) order[k] = slice[k - lo]!;
          nL[node] = build(lo, mid);
          nR[node] = build(mid, hi);
          nC[node] = 0;
        }
        return node;
      };
      build(0, m);
      const nodeLb = (node: number, p: Pt): number =>
        Math.hypot(
          Math.max(nX0[node]! - p.x, 0, p.x - nX1[node]!),
          Math.max(nY0[node]! - p.y, 0, p.y - nY1[node]!),
        );
      dist = (p: Pt): number => {
        let bestD = Infinity;
        // Nearer child first: a tight bestD early is what
        // makes the lower-bound prune bite.
        const stack: [number, number][] = [[0, nodeLb(0, p)]];
        while (stack.length) {
          const [node, lb] = stack.pop()!;
          if (lb * (1 - 1e-12) - 1e-9 >= bestD) continue;
          if (nC[node]! > 0) {
            for (let k = nS[node]!; k < nS[node]! + nC[node]!; k++)
              bestD = Math.min(bestD, distToSegFull(p, segs[order[k]!]!));
          } else {
            const l = nL[node]!, r = nR[node]!;
            const ll = nodeLb(l, p), lr = nodeLb(r, p);
            if (ll <= lr) stack.push([r, lr], [l, ll]);
            else stack.push([l, ll], [r, lr]);
          }
        }
        return bestD;
      };
    }
  }
  return { pip, dist };
}

export function loopLobeInradiusMm(loop: Loop, pts: Pt[], cap = Infinity): number {
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  const x0 = Math.min(...xs), x1 = Math.max(...xs);
  const y0 = Math.min(...ys), y1 = Math.max(...ys);
  if (!(x1 > x0) || !(y1 > y0)) return Infinity;
  const step = Math.max(0.05, Math.sqrt(((x1 - x0) * (y1 - y0)) / 5000));
  const cells = Math.ceil((x1 - x0) / step) * Math.ceil((y1 - y0) / step);
  const index = lobeInradiusIndex(loop, pts, x0, x1, y0, y1, cells);
  let best = 0;
  const p = { x: 0, y: 0 };
  for (let x = x0 + step / 2; x < x1; x += step) {
    for (let y = y0 + step / 2; y < y1; y += step) {
      p.x = x; p.y = y;
      if (!(index.pip ? index.pip(p) : pointInLoop(p, pts))) continue;
      const d = index.dist ? index.dist(p) : distToLoopExact(p, loop);
      if (d > best) {
        best = d;
        if (best > cap) return Infinity;
      }
    }
  }
  if (best === 0) return Infinity;
  return best + step / Math.SQRT2 + 0.011;
}

/** The outward vanish distance of a loop
 * (v426islandsteinerconcave): the smallest outward offset d
 * proven null — offsetLoop(loop, +d) forms below it and
 * vanishes at/above it, as an island contour does when a
 * notch is narrower than 2d (the generator then skips the
 * contour whole, island_too_small). Bisection on the guarded
 * offsetLoop itself, loopCollapseMm mirrored outward: the
 * bracket top starts at max(bw, bh) + 0.1 (a notch threshold
 * is at most half the bbox diagonal) and doubles while the
 * offset still forms. Returns the smallest d proven null —
 * an UPPER bound on the true threshold, so a caller rounding
 * UP and skipping at d >= the result errs toward charging a
 * vanished contour in the sub-0.001 window, never toward
 * skipping a flown one. Infinity when the offset never
 * vanishes (convex/tangent outlines) — never skip those.
 * Pinch guard (v426outwardmaxpinch, collapsepinchguard
 * mirrored): offsetLoop null-ness is non-monotone outward
 * for acute V-notch islands — form-after-null bands sit
 * above the bisection's proven null (V30 w4: bisection
 * 3.173, forms at 3.675/4.7625), and a plain bisection
 * understates them, dropping a flown contour. After the
 * bisection, scan (hi, bracketTop] for a forming offset
 * (step 0.05 mm, capped ~512 probes — the step widens on
 * huge islands; finer than the inward twin's 0.1/256
 * because a 0.088 step missed a 1.60-1.65 forming band
 * containing a standard tool offset, census §0) and bisect the last forming sample to its
 * proven-null neighbour; no detected form returns the
 * bisection result unchanged. Bands narrower than the scan
 * step can still hide above the result. */
export function loopOutwardMaxMm(loop: Loop, pts: Pt[]): number {
  const nf = loopNonFiniteKind(loop, pts);
  if (nf) return nf === "nan" ? NaN : Infinity;
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  let lo = 0;
  let hi = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) + 0.1;
  const bracketTop = hi;
  let guard = 0;
  while (offsetLoop(loop, hi) && guard < 6) { hi = hi * 2 + 0.1; guard++; }
  if (offsetLoop(loop, hi)) return Infinity;
  for (let i = 0; i < 16; i++) {
    const mid = (lo + hi) / 2;
    if (offsetLoop(loop, mid)) lo = mid; else hi = mid;
    if (hi - lo < 1e-4) break;
  }
  // Pinch guard: a forming offset above the bisection's null
  // means the bisection understated the vanish distance.
  // hi >= bracketTop means the offset formed past the bbox
  // bound and the bracket doubled — already erring toward
  // charging, and the scan range is empty.
  if (hi >= bracketTop) return hi;
  const step = Math.max(0.05, (bracketTop - hi) / 512);
  let lastForm = -1;
  for (let d = hi + step; d < bracketTop; d += step) {
    if (offsetLoop(loop, d)) lastForm = d;
  }
  if (lastForm < 0) return hi;
  // lastForm + step is a scanned null sample (or bracketTop,
  // proven null before the bisection): bisect the band's top.
  let a = lastForm;
  let b = Math.min(lastForm + step, bracketTop);
  for (let i = 0; i < 16; i++) {
    const mid = (a + b) / 2;
    if (offsetLoop(loop, mid)) a = mid; else b = mid;
    if (b - a < 1e-4) break;
  }
  return b;
}

/** Trim-event knots of a loop's inward contour length P(d)
 * (v426trimregimepiecewise, finishprofiletrim §4.1): the
 * linear model perim - shrink*d is exact only until the
 * first offset trim; past it P(d) is piecewise-linear with
 * JUMP discontinuities at trim events (spike w=1 on a 60x40
 * body jumps UP 191.74 -> 192.30 at d=1.034 as the arc stub
 * appears; a 10 mm tab DROPS 200.02 -> 165.02 at d=4.998 as
 * its top edge vanishes and the contour bridges; a
 * dumbbell neck drops 260.02 -> 210.04 at d=4.998 as the
 * offset splits into lobes) and a post-trim slope decaying
 * toward the body shrink (spike1: 9.98 -> 8.01). No form
 * over (perim, shrink, collapse) prices both signs
 * (trimcapcensus / finishprofiletrim censuses), so the
 * classifier measures P(d) itself: screen at the standard
 * tool radii + 12.7 (twice the largest), and only when the
 * flown contour deviates from linear (or from the Steiner
 * crossing fallback) by > 0.05 mm, adaptively subdivide
 * P(d) (midpoint chord deviation > 0.02) and simplify
 * (Douglas-Peucker, 0.05) into knots. Returns one
 * [d_mm, contour_mm, post_trim_shrink] triple per knot
 * past d=0 — pricing is linear shrink until the first
 * event, then contour_i - slope_i*(d - d_i) — or null
 * when P(d) is linear until collapse (rect, triangle,
 * circle: no field owed, records stay byte-identical) or
 * the first trim sits past 9.525 (outside every priced
 * offset but the deepest ring march; a late-collapse drop
 * is not a trim regime). Census accuracy: within 0.05 mm
 * of offsetLoopAll at every standard radius on spike
 * w=0.5..5 / tab / dumbbell / two-spike, vs linear errors
 * 5.37..678 mm. The domain-end knot at 12.7 is dropped
 * when the contour survives there (the previous slope
 * extrapolates identically); a vanish knot (contour 0,
 * slope 0) is kept so pricing past vanish stays 0.
 * Values rounded to 3 dp, the est convention. */
export function loopTrimEvents(
  loop: Loop,
  perim: number,
  shrink: number,
): [number, number, number][] | null {
  if (!(perim > 0) || !Number.isFinite(perim) || !Number.isFinite(shrink)) return null;
  const cache = new Map<number, number>();
  const pAt = (d: number): number => {
    let p = cache.get(d);
    if (p === undefined) {
      p = offsetLoopAll(loop, -d).flat().reduce((a, s) => a + segLength(s), 0);
      cache.set(d, p);
    }
    return p;
  };
  const screen = [0.8, 1.5875, 3.175, 6.35, 12.7];
  let fire = false;
  for (const d of screen) {
    const p = pAt(d);
    const lin = perim - shrink * d;
    if (p > 0 && lin > 0 && Math.abs(p - lin) > 0.05) fire = true;
    if (p > 0 && lin <= 0 && Math.abs(p - (perim - 2 * Math.PI * d)) > 0.05) fire = true;
  }
  if (!fire) return null;
  let dEnd = 12.7;
  if (pAt(12.7) <= 0) {
    let lo = 0;
    let hi = 12.7;
    for (const d of screen) if (pAt(d) > 0) lo = Math.max(lo, d);
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (pAt(mid) > 0) lo = mid;
      else hi = mid;
    }
    dEnd = lo;
  }
  interface Knot { d: number; p: number }
  const knots: Knot[] = [{ d: 0, p: perim }];
  for (const d of screen) if (d < dEnd) knots.push({ d, p: pAt(d) });
  knots.push({ d: dEnd, p: pAt(dEnd) });
  knots.sort((a, b) => a.d - b.d);
  let changed = true;
  while (changed && knots.length < 48) {
    changed = false;
    for (let i = 0; i + 1 < knots.length; i++) {
      const a = knots[i]!;
      const b = knots[i + 1]!;
      if (b.d - a.d < 0.02) continue;
      const mid = (a.d + b.d) / 2;
      if (Math.abs(pAt(mid) - (a.p + b.p) / 2) > 0.02) {
        knots.splice(i + 1, 0, { d: mid, p: pAt(mid) });
        changed = true;
        break;
      }
    }
  }
  const keep = new Set([0, knots.length - 1]);
  const simplify = (i: number, j: number): void => {
    if (j <= i + 1) return;
    const a = knots[i]!;
    const b = knots[j]!;
    let mi = -1;
    let md = 0;
    for (let k = i + 1; k < j; k++) {
      const t = (knots[k]!.d - a.d) / (b.d - a.d);
      const dev = Math.abs(knots[k]!.p - (a.p + t * (b.p - a.p)));
      if (dev > md) {
        md = dev;
        mi = k;
      }
    }
    if (md > 0.05 && mi > 0) {
      keep.add(mi);
      simplify(i, mi);
      simplify(mi, j);
    }
  };
  simplify(0, knots.length - 1);
  const kk = [...keep].sort((a, b) => a - b).map((i) => knots[i]!);
  if (kk.length <= 2) return null;
  if (kk[1]!.d > 9.525) return null;
  const round3 = (v: number) => Math.round(v * 1000) / 1000;
  const events: [number, number, number][] = [];
  for (let i = 1; i < kk.length; i++) {
    const isEnd = i === kk.length - 1;
    if (isEnd && kk[i]!.p > 0) continue;
    const slope = isEnd
      ? 0
      : (kk[i]!.p - kk[i + 1]!.p) / (kk[i + 1]!.d - kk[i]!.d);
    events.push([round3(kk[i]!.d), round3(kk[i]!.p), round3(slope)]);
  }
  return events.length > 0 ? events : null;
}

/** The generator's first bottom-traversal segment length
 * at offset distance d (v426tabbedfirstseg): the contour
 * buildProfile flies — offsetLoopAll(loop, -d) as emitted
 * for a through-cut (climb), offsetLoopAll(loop, +d)
 * reversed and rotated to its farthest point for an outer
 * profile — first segment's length, or null when the
 * offset does not form exactly one lobe (vanished or
 * lobe-split: the placed-0 diagonal is then not this
 * segment's, and no record may claim it). The farthest /
 * rotate steps mirror execution/toolpaths.ts
 * (farthestPoint's epsilon tie-break, rotateLoopStart's
 * split) — geometry cannot import execution; the flown
 * pin in tabbed_firstseg.test.ts holds the mirror to the
 * generator. Grain/conventional reversal is not modelled
 * (the estimator prices the climb default everywhere). */
/** Canonical contour mirror (execution canonicalContour,
 * suite-debt chunk52): merge collinear/concentric neighbours,
 * rotate to the min (x, y) seg start. buildProfile flies the
 * canonical traversal; the first-seg record mirrors missed it,
 * so a through rev record priced the climb contour's last seg
 * (arc stub 2.866) while the generator flies the canonical
 * west line (10) first. Geometry cannot import execution;
 * the flown pins hold the mirror. */
function canonicalFirstSegContour(segs: Seg[]): Seg[] {
  if (segs.length <= 1) return segs;
  const arcSpanOf = (a: Extract<Seg, { kind: "arc" }>) =>
    norm(a.ccw ? a.a1 - a.a0 : a.a0 - a.a1) || TAU;
  const mergePair = (a: Seg, b: Seg): Seg | null => {
    if (dist(segEnd(a), segStart(b)) > 1e-9) return null;
    if (a.kind === "line" && b.kind === "line") {
      const ux = a.p2.x - a.p1.x, uy = a.p2.y - a.p1.y;
      const vx = b.p2.x - b.p1.x, vy = b.p2.y - b.p1.y;
      const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy);
      if (lu === 0) return b;
      if (lv === 0) return a;
      if (Math.abs(ux * vy - uy * vx) > 1e-9 * lu * lv) return null;
      if (ux * vx + uy * vy <= 0) return null;
      return { kind: "line", p1: a.p1, p2: b.p2 };
    }
    if (a.kind === "arc" && b.kind === "arc" && a.ccw === b.ccw &&
        dist(a.c, b.c) <= 1e-9 && Math.abs(a.r - b.r) <= 1e-9) {
      const gap = norm(a.ccw ? b.a0 - a.a1 : a.a1 - b.a0);
      if (gap > 1e-9 && gap < TAU - 1e-9) return null;
      return { ...a, a1: a.a0 + (a.ccw ? 1 : -1) * (arcSpanOf(a) + arcSpanOf(b)) };
    }
    return null;
  };
  let ring = [...segs];
  for (let merged = true; merged && ring.length > 1;) {
    merged = false;
    const out: Seg[] = [];
    for (const sg of ring) {
      const m = out.length ? mergePair(out[out.length - 1]!, sg) : null;
      if (m) { out[out.length - 1] = m; merged = true; }
      else out.push(sg);
    }
    ring = out;
    if (ring.length > 1) {
      const m = mergePair(ring[ring.length - 1]!, ring[0]!);
      if (m) { ring = [m, ...ring.slice(1, -1)]; merged = true; }
    }
  }
  if (ring.length <= 1) return ring;
  let best = 0;
  for (let i = 1; i < ring.length; i++) {
    const a = segStart(ring[i]!), b = segStart(ring[best]!);
    const ea = segEnd(ring[i]!), eb = segEnd(ring[best]!);
    if (a.x < b.x - 1e-12 ||
        (Math.abs(a.x - b.x) <= 1e-12 && (a.y < b.y - 1e-12 ||
          (Math.abs(a.y - b.y) <= 1e-12 && (ea.x < eb.x - 1e-12 ||
            (Math.abs(ea.x - eb.x) <= 1e-12 && ea.y < eb.y - 1e-12)))))) {
      best = i;
    }
  }
  return best === 0 ? ring : [...ring.slice(best), ...ring.slice(0, best)];
}

function profileFirstSegAt(loop: Loop, d: number, outer: boolean): number | null {
  const offs = offsetLoopAll(loop, outer ? d : -d);
  if (offs.length !== 1 || !offs[0]!.length) return null;
  let segs = canonicalFirstSegContour(
    outer ? [...offs[0]!].reverse().map(segReverse) : offs[0]!,
  );
  if (outer) {
    const pts = loopPoints({ segs });
    if (!pts.length) return null;
    const c = {
      x: pts.reduce((a, p) => a + p.x, 0) / pts.length,
      y: pts.reduce((a, p) => a + p.y, 0) / pts.length,
    };
    const ds = pts.map((p) => dist(p, c));
    const R = Math.max(...ds);
    const eps = 1e-6 * Math.max(R, 1);
    let p = pts[0]!;
    for (let i = 0; i < pts.length; i++) {
      if (ds[i]! >= R - eps) { p = pts[i]!; break; }
    }
    // rotateLoopStart mirror: split the seg containing p.
    let hit = -1, hitT = 0, hitD = Infinity;
    segs.forEach((s, i) => {
      if (s.kind === "line") {
        const dx = s.p2.x - s.p1.x, dy = s.p2.y - s.p1.y;
        const L2 = dx * dx + dy * dy;
        if (L2 < 1e-12) return;
        const t = ((p.x - s.p1.x) * dx + (p.y - s.p1.y) * dy) / L2;
        if (t < -0.001 || t > 1.001) return;
        const dd = dist(p, { x: s.p1.x + t * dx, y: s.p1.y + t * dy });
        if (dd < hitD) { hit = i; hitT = Math.min(1, Math.max(0, t)); hitD = dd; }
      } else {
        if (Math.abs(dist(p, s.c) - s.r) > 0.05) return;
        const a = Math.atan2(p.y - s.c.y, p.x - s.c.x);
        const span = norm(s.ccw ? s.a1 - s.a0 : s.a0 - s.a1) || TAU;
        const rel = s.ccw ? norm(a - s.a0) : norm(s.a0 - a);
        if (rel > span + 0.01) return;
        if (Math.abs(dist(p, s.c) - s.r) < hitD) {
          hit = i; hitT = rel / span; hitD = Math.abs(dist(p, s.c) - s.r);
        }
      }
    });
    if (hit >= 0 && hitD <= 0.05) {
      const s = segs[hit]!;
      const before = segs.slice(0, hit), after = segs.slice(hit + 1);
      if (hitT < 0.01) segs = [...segs.slice(hit), ...before];
      else if (hitT > 0.99) segs = [...after, ...segs.slice(0, hit + 1)];
      else if (s.kind === "line") {
        segs = [
          { kind: "line", p1: p, p2: s.p2 },
          ...after, ...before,
          { kind: "line", p1: s.p1, p2: p },
        ];
      } else {
        const span = norm(s.ccw ? s.a1 - s.a0 : s.a0 - s.a1) || TAU;
        const aMid = s.ccw ? s.a0 + span * hitT : s.a0 - span * hitT;
        segs = [
          { kind: "arc", c: s.c, r: s.r, a0: aMid, a1: s.a1, ccw: s.ccw },
          ...after, ...before,
          { kind: "arc", c: s.c, r: s.r, a0: s.a0, a1: aMid, ccw: s.ccw },
        ];
      }
    }
  }
  const len = segLength(segs[0]!);
  return Number.isFinite(len) && len > 0 ? len : null;
}

/** The first-segment record [a, b, dMax] (v426tabbed-
 * firstseg, tabbedplaced0 §4.1): seg(d) = a + b*d, fit on
 * the generator contour at d = 0.25/0.5 and verified at
 * ascending samples (standard tool radii and between)
 * until the linear regime breaks — an arc vanishing
 * (rounded rect through: constant 30 until d > r, then
 * 40 - 2d), the farthest point jumping corners (outer
 * rounded rect / L), the offset vanishing or splitting.
 * dMax is the last verified sample (floored 3 dp); the
 * estimator prices the exact diagonal inside the window
 * and the tabThick/feed bound outside it. Tolerance
 * 0.02 mm of seg: the diagonal extra's sensitivity to seg
 * is below 1, so the price error stays under 0.02/feed
 * seconds. Null when no window verifies (a loop vanishing
 * at d = 0.25, an implausible slope — a circle's |b| =
 * 2*pi is the legit extreme). a/b round to 3 dp like the
 * other est fields. */
export function profileFirstSegRecord(
  loop: Loop,
  outer: boolean,
): [number, number, number] | null {
  const SAMPLES = [0.25, 0.5, 0.794, 1, 1.588, 2, 2.381, 3.175, 4, 4.763, 6.35, 8, 9.525, 12];
  const s0 = profileFirstSegAt(loop, SAMPLES[0]!, outer);
  const s1 = profileFirstSegAt(loop, SAMPLES[1]!, outer);
  if (s0 === null || s1 === null) return null;
  const b = (s1 - s0) / (SAMPLES[1]! - SAMPLES[0]!);
  const a = s0 - b * SAMPLES[0]!;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  if (Math.abs(b) > 7 || a < -0.02 || a > 10000) return null;
  let dMax = SAMPLES[1]!;
  for (let i = 2; i < SAMPLES.length; i++) {
    const d = SAMPLES[i]!;
    const s = profileFirstSegAt(loop, d, outer);
    if (s === null || Math.abs(s - (a + b * d)) > 0.02) break;
    dMax = d;
  }
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  return [r3(Math.max(0, a)), r3(b), Math.floor(dMax * 1000) / 1000];
}

/** The inward vanish distance of a facing outline
 * (v426islandchannelrecord, nonrecttrimrecord §4.5): the
 * smallest d proven null for offsetLoop(loop, -d,
 * {join:"round"}) — the facing contour's own call — as a
 * channel/tab neck narrower than 2d pinches it whole
 * (tab4 null from d 2.001; bulb-tab forms to d 6.0).
 * Bisection on the guarded offsetLoop itself,
 * loopOutwardMaxMm mirrored inward with the facing round
 * join (loopCollapseMm is the miter-join pocket form).
 * Bracket top starts at min(bw,bh)/2 + 0.1 (the collapse
 * convention: past the true vanish offsetLoop returns an
 * inverted sliver for ~0.05 mm) and doubles while the
 * offset still forms. Returns the smallest d proven
 * null — an UPPER bound on the true threshold, so a
 * caller rounding UP and skipping at d >= the result
 * errs toward charging a vanished contour in the
 * sub-0.001 window, never toward skipping a flown one.
 * Infinity when the offset never vanishes. */
export function loopInwardMaxMm(loop: Loop, pts: Pt[]): number {
  const nf = loopNonFiniteKind(loop, pts);
  if (nf) return nf === "nan" ? NaN : Infinity;
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  let lo = 0;
  let hi = Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) / 2 + 0.1;
  let guard = 0;
  while (offsetLoop(loop, -hi, { join: "round" }) && guard < 10) { hi = hi * 2 + 0.1; guard++; }
  if (offsetLoop(loop, -hi, { join: "round" })) return Infinity;
  for (let i = 0; i < 16; i++) {
    const mid = (lo + hi) / 2;
    if (offsetLoop(loop, -mid, { join: "round" })) lo = mid; else hi = mid;
    if (hi - lo < 1e-4) break;
  }
  return hi;
}

/** Fill narrow slot notches (moved verbatim from
 * execution/toolpaths.ts, v426filledtrimknots): a notch is
 * three consecutive line segments A->B, B->C, C->D where AB
 * and CD are parallel and opposite (the slot's sides), BC is
 * short and perpendicular (the end wall, whose length is the
 * slot width), and the turns at B and C are concave. A convex
 * protrusion has the opposite turn sense and is NOT filled.
 * The fill replaces A->B->C->D with the straight mouth A->D;
 * the filled slots return as axis-aligned ledge bboxes. The
 * generator offsets this filled loop; the classifier measures
 * filled-loop trim knots on it (filledTrimEvents below) — one
 * implementation so the two filled outlines cannot drift. */
export function fillNarrowSlots(loop: Loop, minWidth: number): { loop: Loop; ledges: { x0: number; y0: number; x1: number; y1: number }[] } {
  const ccw = areaOf(loopPoints(loop)) > 0;
  const ledges: { x0: number; y0: number; x1: number; y1: number }[] = [];
  let segs = [...loop.segs];
  for (let pass = 0; pass < 8; pass++) {
    let filled = false;
    for (let i = 0; i < segs.length; i++) {
      const s0 = segs[i], s1 = segs[(i + 1) % segs.length], s2 = segs[(i + 2) % segs.length];
      if (s0.kind !== "line" || s1.kind !== "line" || s2.kind !== "line") continue;
      const A = s0.p1, B = s0.p2, C = s1.p2, D = s2.p2;
      const ab = { x: B.x - A.x, y: B.y - A.y };
      const bc = { x: C.x - B.x, y: C.y - B.y };
      const cd = { x: D.x - C.x, y: D.y - C.y };
      const lab = Math.hypot(ab.x, ab.y), lbc = Math.hypot(bc.x, bc.y), lcd = Math.hypot(cd.x, cd.y);
      if (lab < 1e-9 || lbc < 1e-9 || lcd < 1e-9) continue;
      if (lbc >= minWidth) continue; // end wall is the slot width
      if (lab <= lbc || lcd <= lbc) continue; // sides longer than the end wall
      const dotAB_CD = (ab.x * cd.x + ab.y * cd.y) / (lab * lcd);
      const dotAB_BC = (ab.x * bc.x + ab.y * bc.y) / (lab * lbc);
      if (dotAB_CD > -0.99 || Math.abs(dotAB_BC) > 0.1) continue;
      const crossB = ab.x * bc.y - ab.y * bc.x;
      const crossC = bc.x * cd.y - bc.y * cd.x;
      const concave = ccw ? crossB < 0 && crossC < 0 : crossB > 0 && crossC > 0;
      if (!concave) continue;
      const ad = { x: D.x - A.x, y: D.y - A.y };
      if (Math.hypot(ad.x, ad.y) > minWidth) continue;
      ledges.push({
        x0: Math.min(A.x, B.x, C.x, D.x), y0: Math.min(A.y, B.y, C.y, D.y),
        x1: Math.max(A.x, B.x, C.x, D.x), y1: Math.max(A.y, B.y, C.y, D.y),
      });
      const mouth: Seg = { kind: "line", p1: A, p2: D };
      if (i + 2 < segs.length) {
        segs.splice(i, 3, mouth);
      } else {
        // The notch triple wraps the wire start (v426midedgestart):
        // splice(i, 3) there removes only the segments from i to
        // the end, leaving the wrapped part of the notch in the
        // loop beside the mouth — the offset then overlaps itself
        // and every ring rejects (the pocket flies 0 moves).
        // Rotate instead: mouth first, then the segments after
        // the triple, wrapping to those before it — the same
        // closed loop, starting at the mouth.
        const rest: Seg[] = [];
        for (let k = 3; k < segs.length; k++) rest.push(segs[(i + k) % segs.length]!);
        segs = [mouth, ...rest];
      }
      filled = true;
      break;
    }
    if (!filled) break;
  }
  // Merge consecutive collinear line segments: filling a slot leaves
  // the mouth collinear with the wall on both sides, and at large
  // offsets the short mouth segment spikes out of the shrunken ring
  // (its endpoints sit past the ring's corners) and the offset
  // self-intersects. A single wall segment has no such spike.
  const mergeCollinear = (ss: Seg[]): Seg[] => {
    let out = [...ss];
    for (let pass = 0; pass < 8; pass++) {
      let merged = false;
      for (let i = 0; i < out.length; i++) {
        const a = out[i], b = out[(i + 1) % out.length];
        if (a.kind !== "line" || b.kind !== "line") continue;
        const v1 = { x: a.p2.x - a.p1.x, y: a.p2.y - a.p1.y };
        const v2 = { x: b.p2.x - b.p1.x, y: b.p2.y - b.p1.y };
        const cross = v1.x * v2.y - v1.y * v2.x;
        const dot = v1.x * v2.x + v1.y * v2.y;
        if (Math.abs(cross) > 1e-9 || dot <= 0) continue;
        const mergedSeg: Seg = { kind: "line", p1: a.p1, p2: b.p2 };
        if (i + 1 < out.length) {
          out.splice(i, 2, mergedSeg);
        } else {
          // The collinear pair wraps the wire start — the outline
          // starts mid-edge, on a split edge (v426midedgestart).
          // splice(i, 2) at the last index removes only that
          // segment, leaving the first segment beside the merged
          // one; the loop then overlaps itself along the split
          // edge and every ring offset rejects, so the pocket
          // flies 0 moves where the corner-start geometry flies
          // in full. Put the merged segment first and drop both
          // halves: the same closed loop, starting at the merge.
          out = [mergedSeg, ...out.slice(1, -1)];
        }
        merged = true;
        break;
      }
      if (!merged) break;
    }
    return out;
  };
  return { loop: { layer: loop.layer, segs: mergeCollinear(segs), closed: loop.closed }, ledges };
}

/** One filled set's trim record (v426filledtrimknots): the
 * filled outline a tool of dia >= min_dia_mm (and below the
 * next record's min_dia_mm) actually offsets — its perimeter
 * and the piecewise-linear contour knots [d, contour, slope]
 * measured on THAT filled loop. events [] means the filled
 * contour is linear (pFilled - shrink*d) at every priced
 * offset: measured, no knots owed. Knots measured on the raw
 * outline must never price a filled site (the raw contour
 * still carries the slot — spike+slot d=3.175 raw 199.909 vs
 * filled 174.635, double-count). */
export interface FilledTrimRecord {
  min_dia_mm: number;
  perim_mm: number;
  events: [number, number, number][];
}

/** Measure filled-loop trim knots for every filled set of a
 * loop's notches (v426filledtrimknots, trimregimepiecewise
 * §4.1). A notch fills for tool dia D iff width < D and
 * mouth <= D, so filled sets nest as D grows: sorted by
 * threshold k = max(mouth, width + 0.001), each cumulative
 * set is the filled outline for D in [k, next k). For each
 * set the filled loop is built with the generator's own
 * fillNarrowSlots at D = k (ledge count and filled perimeter
 * cross-checked against the notch records — any mismatch
 * returns null, never invented), and its contour P(d) =
 * offsetLoopAll(filled, -d) total is screened against the
 * linear form pFilled - shrink*d at the standard radii
 * (shrink is filling-invariant, pocketNotches). Only a set
 * deviating > 0.05 mm earns knots: adaptive subdivision
 * (midpoint chord deviation > 0.05, width >= 0.04) of P(d)
 * to d = 12.7 or its vanish distance, Douglas-Peucker
 * simplified at 0.05. Returns null when no set deviates
 * (conditional emission: linear filled outlines and
 * notch-less loops carry no field, byte-identical), when
 * there are no notches or more than 8 (screen cost bound),
 * or when the inputs are implausible. When it returns
 * records, EVERY nonempty set is present (events [] for a
 * linear set) so a consumer picking the greatest
 * min_dia_mm <= dia can never fall through to a smaller
 * set's knots. */
export function filledTrimEvents(
  loop: Loop,
  notches: { width_mm: number; mouth_mm: number; orig_mm: number }[],
  shrink: number,
): FilledTrimRecord[] | null {
  if (!Array.isArray(notches) || notches.length === 0 || notches.length > 8) return null;
  if (!Number.isFinite(shrink) || shrink < 0 || shrink > 1000) return null;
  for (const n of notches) {
    if (
      !Number.isFinite(n.width_mm) || !Number.isFinite(n.mouth_mm) ||
      !Number.isFinite(n.orig_mm) || n.width_mm < 0 || n.mouth_mm < 0 ||
      n.orig_mm < n.mouth_mm || n.orig_mm > 1e6
    ) return null;
  }
  const rawPerim = loop.segs.reduce((s, seg) => s + segLength(seg), 0);
  if (!(rawPerim > 0) || !Number.isFinite(rawPerim)) return null;
  const sorted = [...notches]
    .map((n) => ({ n, k: Math.round(Math.max(n.mouth_mm, n.width_mm + 0.001) * 1000) / 1000 }))
    .sort((a, b) => a.k - b.k);
  const records: FilledTrimRecord[] = [];
  let anyEvents = false;
  for (let j = 0; j < sorted.length; j++) {
    if (j + 1 < sorted.length && sorted[j + 1]!.k === sorted[j]!.k) continue;
    const set = sorted.slice(0, j + 1);
    const dia = sorted[j]!.k;
    const { loop: filled, ledges } = fillNarrowSlots(loop, dia);
    if (ledges.length !== set.length) return null;
    const pFilled = filled.segs.reduce((s, seg) => s + segLength(seg), 0);
    const expected = rawPerim - set.reduce((s, x) => s + (x.n.orig_mm - x.n.mouth_mm), 0);
    if (!(pFilled > 0) || Math.abs(pFilled - expected) > 0.05) return null;
    const contourCache = new Map<number, number>();
    const contourAt = (d: number): number => {
      const key = Math.round(d * 1e6);
      let v = contourCache.get(key);
      if (v === undefined) {
        v = offsetLoopAll(filled, -d).reduce(
          (s, lobe) => s + lobe.reduce((t, seg) => t + segLength(seg), 0),
          0,
        );
        contourCache.set(key, v);
      }
      return v;
    };
    const screen = [0.8, 1.5875, 3.175, 6.35, 12.7];
    const deviates = screen.some((d) => {
      const p = contourAt(d);
      const lin = pFilled - shrink * d;
      return (p > 0 || lin > 0) && Math.abs(p - lin) > 0.05;
    });
    if (!deviates) {
      records.push({ min_dia_mm: dia, perim_mm: Math.round(pFilled * 1000) / 1000, events: [] });
      continue;
    }
    // Domain cap 12.7 (the largest priced contour offset;
    // deeper ring marches extrapolate the last slope, which
    // is the body shrink there). Vanish inside the cap:
    // P(d) > 0 is monotone (nested erosion), bisect it.
    let dEnd = 12.7;
    if (contourAt(12.7) <= 0) {
      let lo = 0, hi = 12.7;
      for (let i = 0; i < 12; i++) {
        const mid = (lo + hi) / 2;
        if (contourAt(mid) > 0) lo = mid; else hi = mid;
      }
      dEnd = lo;
    }
    const pts: [number, number][] = [[0, pFilled]];
    const subdivide = (a: number, pa: number, b: number, pb: number, depth: number) => {
      const m = (a + b) / 2;
      const pm = contourAt(m);
      if (depth < 12 && b - a >= 0.04 && Math.abs(pm - (pa + pb) / 2) > 0.05) {
        subdivide(a, pa, m, pm, depth + 1);
        subdivide(m, pm, b, pb, depth + 1);
      } else {
        pts.push([m, pm], [b, pb]);
      }
    };
    const bounds = [0, ...screen.filter((d) => d < dEnd), dEnd];
    for (let i = 0; i + 1 < bounds.length; i++) {
      subdivide(bounds[i]!, contourAt(bounds[i]!), bounds[i + 1]!, contourAt(bounds[i + 1]!), 0);
    }
    pts.sort((a, b) => a[0] - b[0]);
    const dedup = pts.filter((p, i) => i === 0 || p[0] - pts[i - 1]![0] > 1e-9);
    // Douglas-Peucker at 0.03 mm contour deviation.
    const keep = new Array<boolean>(dedup.length).fill(false);
    keep[0] = keep[dedup.length - 1] = true;
    const dp = (lo: number, hi: number) => {
      if (hi - lo < 2) return;
      const [ax, ay] = dedup[lo]!;
      const [bx, by] = dedup[hi]!;
      let worst = -1, worstDev = 0.05;
      for (let i = lo + 1; i < hi; i++) {
        const [x, y] = dedup[i]!;
        const dev = Math.abs(y - (ay + ((by - ay) * (x - ax)) / Math.max(bx - ax, 1e-12)));
        if (dev > worstDev) { worstDev = dev; worst = i; }
      }
      if (worst > 0) { keep[worst] = true; dp(lo, worst); dp(worst, hi); }
    };
    dp(0, dedup.length - 1);
    const knots = dedup.filter((p, i) => keep[i] && p[0] >= 0.01);
    if (knots.length === 0 || knots.length > 64) return null;
    const events: [number, number, number][] = knots.map(([d, c], i) => {
      const nxt = knots[i + 1];
      const prv = knots[i - 1];
      const slope = nxt
        ? (nxt[1] - c) / (nxt[0] - d)
        : prv
          ? (c - prv[1]) / (d - prv[0])
          : -shrink;
      return [
        Math.round(d * 1000) / 1000,
        Math.round(c * 1000) / 1000,
        Math.round(slope * 1000) / 1000,
      ];
    });
    anyEvents = true;
    records.push({ min_dia_mm: dia, perim_mm: Math.round(pFilled * 1000) / 1000, events });
  }
  return anyEvents ? records : null;
}


/** Forming intervals above the first proven null
 * (v426pinchbandrecord): offsetLoop null-ness is non-monotone
 * for pinched loops/islands — hairline form bands (<=0.02 mm
 * wide at 0.01 mm census resolution, comb period ~0.02-0.08)
 * hide above the collapse/max single value, and above the
 * last band the pinch-guard scans detect (spike w3: guard
 * return 15.847, bands to 17.32; V40x30 w14dep24 island:
 * 20.967, form at 36.0). A single value cannot carry that:
 * the classifier emits these intervals (collapse_bands_mm /
 * contour_bands_mm) and every estimator skip predicate
 * consults them — a plan offset inside a band forms,
 * whatever the single value says. Bands never lower a price:
 * null gaps between bands are sampled null at scan
 * resolution, not proven null, so no skip is taken on band
 * evidence below/inside the span beyond the single value's
 * own test, and the raised single-value bound stands.
 * Detection mirrors the guard scans' step floors (inward
 * max(0.1, range/256), outward max(0.05, range/256) — half
 * the outward guard's 512 cap, classify cost — over
 * (firstNull, bracketTop]), then a denser tail scan (step/5,
 * half the probe cap) above the last detected form, where the
 * missed hairline bands hide. Forming samples closer than
 * one coarse step merge into one interval (the gap holds no
 * proven null wider than the step — err-toward-charging);
 * interval edges bisect to the proven-null neighbour and
 * round outward (lo floor / hi ceil, 3 dp). At most 32
 * intervals (smallest gaps merge first — hostile records
 * bounded). Empty when no form-after-null is detected (legit
 * monotone loops: records byte-identical), when the bracket
 * doubled past bracketTop (unscanned above it — the single
 * value stays err-charging there), or when the offset never
 * goes null. Classify cost bounded: <=256+256 inward /
 * <=512+512 outward probes plus <=64 edge bisections, and
 * the tail scan runs only when form-after-null was found. */
function loopFormBandsScanZeroMm(
  loop: Loop,
  pts: Pt[],
  dir: -1 | 1,
): [number, number][] {
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  const bw = Math.max(...xs) - Math.min(...xs);
  const bh = Math.max(...ys) - Math.min(...ys);
  if (!Number.isFinite(bw) || !Number.isFinite(bh)) return [];
  const top = dir < 0 ? Math.min(bw, bh) / 2 + 0.1 : Math.max(bw, bh) + 0.1;
  let hi = top;
  let guard = 0;
  const cap = dir < 0 ? 10 : 6;
  while (offsetLoop(loop, dir * hi) && guard < cap) { hi = hi * 2 + 0.1; guard++; }
  if (offsetLoop(loop, dir * hi)) return [];
  if (hi > top) return []; // bracket doubled: unscanned above top
  // Scan from 0 for the first proven null, not bisection:
  // a WIDE band (poly V-notch pocket [3.51,4.68] under a
  // 15.1 bracket) catches the bisection midpoint inside the
  // band and it converges to the band top, scanning above
  // it finds nothing. Guard-step samples from 0 find the
  // first null sample; forming samples after it are bands.
  const probeCap = 256;
  const step = dir < 0
    ? Math.max(0.1, top / probeCap)
    : Math.max(0.05, top / probeCap);
  const samples: { d: number; forms: boolean }[] = [];
  for (let k = 1; k <= probeCap; k++) {
    const d = k * step;
    if (d > top + 1e-9) break;
    samples.push({ d: Math.min(d, top), forms: offsetLoop(loop, dir * Math.min(d, top)) !== null });
  }
  const firstNullIdx = samples.findIndex((s) => !s.forms);
  if (firstNullIdx < 0) return [];
  const firstNull = samples[firstNullIdx]!.d;
  let lastForm = -1;
  for (const s of samples.slice(firstNullIdx)) if (s.forms) lastForm = Math.max(lastForm, s.d);
  if (lastForm < 0) return [];
  const tailStep = step / 5;
  for (let k = 1; k <= probeCap / 2; k++) {
    const d = lastForm + k * tailStep;
    if (d > top + 1e-9) break;
    samples.push({ d: Math.min(d, top), forms: offsetLoop(loop, dir * Math.min(d, top)) !== null });
  }
  samples.sort((a, b) => a.d - b.d);
  interface Span { first: number; last: number; prevNull: number; nextNull: number }
  const spans: Span[] = [];
  let prevNull = firstNull;
  for (let i = 0; i < samples.length; i++) {
    if (samples[i]!.d <= firstNull) continue;
    const s = samples[i]!;
    if (!s.forms) { prevNull = s.d; continue; }
    const cur = spans[spans.length - 1];
    if (cur && s.d - cur.last <= step + 1e-9) {
      cur.last = s.d;
    } else {
      spans.push({ first: s.d, last: s.d, prevNull, nextNull: top });
    }
  }
  for (const span of spans) {
    const after = samples.find((s) => s.d > span.last && !s.forms);
    span.nextNull = after ? after.d : top;
  }
  while (spans.length > 32) {
    let best = 0;
    let bestGap = Infinity;
    for (let i = 0; i + 1 < spans.length; i++) {
      const gap = spans[i + 1]!.first - spans[i]!.last;
      if (gap < bestGap) { bestGap = gap; best = i; }
    }
    spans[best]!.last = spans[best + 1]!.last;
    spans[best]!.nextNull = spans[best + 1]!.nextNull;
    spans.splice(best + 1, 1);
  }
  const bisectEdge = (nullD: number, formD: number): number => {
    let a = nullD, b = formD;
    for (let i = 0; i < 16; i++) {
      const mid = (a + b) / 2;
      if (offsetLoop(loop, dir * mid)) b = mid; else a = mid;
      if (Math.abs(b - a) < 1e-4) break;
    }
    return a; // proven-null side: interval covers the band
  };
  return spans.map((span) => {
    const loEdge = bisectEdge(span.prevNull, span.first);
    const hiEdge = span.nextNull > span.last && offsetLoop(loop, dir * span.nextNull)
      ? span.nextNull
      : bisectEdge(span.nextNull, span.last);
    return [
      Math.max(0, Math.floor(loEdge * 1000) / 1000),
      Math.ceil(hiEdge * 1000) / 1000,
    ] as [number, number];
  });
}

/** Forming intervals above the first proven null
 * (v426pinchbandrecord): offsetLoop null-ness is non-monotone
 * for pinched loops/islands — hairline form bands (<=0.02 mm
 * wide at 0.01 mm census resolution, comb period ~0.02-0.08)
 * hide above the collapse/max single value, and above the
 * last band the pinch-guard scans detect (spike w3: guard
 * return 15.847, bands to 17.32; V40x30 w14dep24 island:
 * 20.967, form at 36.0). A single value cannot carry that:
 * the classifier emits these intervals (collapse_bands_mm /
 * contour_bands_mm) and every estimator skip predicate
 * consults them — a plan offset inside a band forms,
 * whatever the single value says. Bands never lower a price:
 * null gaps between bands are sampled null at scan
 * resolution, not proven null, so no skip is taken on band
 * evidence below/inside the span beyond the single value's
 * own test, and the raised single-value bound stands.
 * Detection mirrors the guard scans' step floors (inward
 * max(0.1, range/256), outward max(0.05, range/256) — half
 * the outward guard's 512 cap, classify cost — over
 * (firstNull, bracketTop]), then a denser tail scan (step/5,
 * half the probe cap) above the last detected form, where the
 * missed hairline bands hide. Forming samples closer than
 * one coarse step merge into one interval (the gap holds no
 * proven null wider than the step — err-toward-charging);
 * interval edges bisect to the proven-null neighbour and
 * round outward (lo floor / hi ceil, 3 dp). At most 32
 * intervals (smallest gaps merge first — hostile records
 * bounded). Empty when no form-after-null is detected (legit
 * monotone loops: records byte-identical), when the bracket
 * doubled past bracketTop (unscanned above it — the single
 * value stays err-charging there), or when the offset never
 * goes null. Classify cost bounded: <=256+256 inward /
 * <=512+512 outward probes plus <=64 edge bisections, and
 * the tail scan runs only when form-after-null was found. */

export function loopFormBandsMm(
  loop: Loop,
  pts: Pt[],
  dir: -1 | 1,
  scanFromZero = false,
): [number, number][] {
  // Poly chord loops (cohort G polyislandbands/
  // polypocketbands): scan-from-0 single-form bands —
  // the wide band under the bracket (V pocket
  // [3.51,4.68]) and monotone spline pockets (no band;
  // the E lobe scan would emit a phantom wide band over
  // a collapse the generator flies no ring past).
  if (scanFromZero) return loopFormBandsScanZeroMm(loop, pts, dir);
  // Stack composition (cohort E): HEAD offsetLoop is null
  // wherever the offset splits into lobes, so the slice's
  // single-form hairline bands no longer exist — the form
  // above the single collapse is the lobe form
  // (offsetLoopAll, what the generator flies). Bands are
  // lobe-forming intervals above the single-offset first
  // null; a skip predicate consulting them never skips a
  // flown lobe ring. Gaps between forming samples merge
  // (err toward charging, never toward skipping).
  // Outward: HEAD loopOutwardMaxMm's pinch-guard scan
  // already raises contour_max_mm past the forming offsets
  // (V-notch 3.173 -> 20.737), and an outward lobe ring
  // forms at every distance — a band would price islands
  // at every tool radius. No outward bands on this tree.
  if (dir > 0) return [];
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  const bw = Math.max(...xs) - Math.min(...xs);
  const bh = Math.max(...ys) - Math.min(...ys);
  if (!Number.isFinite(bw) || !Number.isFinite(bh)) return [];
  const top = Math.min(bw, bh) / 2 + 0.1;
  let hi = top;
  let guard = 0;
  const cap = 10;
  while (offsetLoop(loop, dir * hi) && guard < cap) { hi = hi * 2 + 0.1; guard++; }
  if (offsetLoop(loop, dir * hi)) return [];
  if (hi > top) return []; // bracket doubled: unscanned above top
  let lo = 0;
  for (let i = 0; i < 16; i++) {
    const mid = (lo + hi) / 2;
    if (offsetLoop(loop, dir * mid)) lo = mid; else hi = mid;
    if (hi - lo < 1e-4) break;
  }
  const firstNull = hi;
  if (firstNull >= top) return [];
  const forms = (d: number): boolean => offsetLoopAll(loop, dir * d).length > 0;
  const probeCap = 48;
  const step = (top - firstNull) / probeCap;
  const samples: { d: number; forms: boolean }[] = [];
  for (let k = 1; k <= probeCap; k++) {
    const d = Math.min(firstNull + k * step, top);
    samples.push({ d, forms: forms(d) });
  }
  interface Span { first: number; last: number; prevNull: number; nextNull: number }
  const spans: Span[] = [];
  let prevNull = firstNull;
  for (const s of samples) {
    if (!s.forms) { prevNull = s.d; continue; }
    const cur = spans[spans.length - 1];
    if (cur && s.d - cur.last <= 2 * step + 1e-9) {
      cur.last = s.d;
    } else {
      spans.push({ first: s.d, last: s.d, prevNull, nextNull: top });
    }
  }
  if (!spans.length) return [];
  for (const span of spans) {
    const after = samples.find((s) => s.d > span.last && !s.forms);
    span.nextNull = after ? after.d : top;
  }
  const bisectEdge = (nullD: number, formD: number): number => {
    let a = nullD, b = formD;
    for (let i = 0; i < 10; i++) {
      const mid = (a + b) / 2;
      if (forms(mid)) b = mid; else a = mid;
      if (Math.abs(b - a) < 1e-3) break;
    }
    return a;
  };
  return spans.slice(0, 32).map((span) => {
    const loEdge = span.prevNull <= firstNull ? firstNull : bisectEdge(span.prevNull, span.first);
    const hiEdge = span.nextNull >= top ? top : bisectEdge(span.nextNull, span.last);
    return [
      Math.max(0, Math.floor(loEdge * 1000) / 1000),
      Math.ceil(hiEdge * 1000) / 1000,
    ] as [number, number];
  });
}

// Parameter t in (0,1) when p lies on segment ab (within 1e-7 mm),
// else null. A point at/near an endpoint is already a vertex of
// the walk, so it is not an intersection to insert.
function onSegStrict(p: Pt, a: Pt, b: Pt): number | null {
  const dx = b.x - a.x, dy = b.y - a.y;
  const L2 = dx * dx + dy * dy;
  if (L2 < 1e-18) return null;
  const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2;
  if (t <= 1e-7 || t >= 1 - 1e-7) return null;
  const qx = a.x + t * dx, qy = a.y + t * dy;
  if (Math.hypot(p.x - qx, p.y - qy) > 1e-7) return null;
  return t;
}

// A sampled-polygon vertex key, 1e-7 mm: two vertices are the same
// point iff their keys match. A crossing point is inserted into
// both edges from one computed point, so the two copies key equal.
function vkey(p: Pt): string {
  return `${p.x.toFixed(7)},${p.y.toFixed(7)}`;
}

/** Index for the vanished-arc bridge's midValid cusp scan
 * (v426midvalidcuspscanindex): midValid is consulted only at
 * cusp run vertices, but a cusp chain (r=3 bites, sweep
 * pi+0.002) reaches n-1 cusps against ~37n sampled origPts,
 * so the verbatim distToLoop + pointInLoop scans are
 * quadratic in the chain (n=400: 5.91M edge queries). Built
 * lazily after 16 verbatim calls and only for >= 512 pts, so
 * few-cusp / small forms never pay the build. Both halves
 * preserve the sampled-polygon semantics verbatim: the dist
 * half answers only dd < T and dd <= 0.01 over the sampled
 * edges pts[i] -> pts[i+1] (AABB tree, prune only when the
 * bbox lower bound exceeds T by a margin covering its own
 * rounding at the admitted |coord| <= 1e7 scale, verbatim
 * distToSeg leaf, early true, order-free); the inside half
 * y-bands pointInLoop's own edges (a = pts[i], b = pts[i-1],
 * toggle only for py in [min, max), tall edges always-list,
 * verbatim toggle expression, parity xor order-free).
 * Non-finite / huge pts or query fall back to the verbatim
 * scans per query. Guard keep-one at stack: one AABB /
 * pointInLoopIndexed form, keep-all disjoint sites. */
interface MidValidIndex {
  distBelow: (p: Pt, t: number, orEq: boolean) => boolean;
  inside: (p: Pt) => boolean;
}
function midValidIndex(pts: Pt[]): MidValidIndex | null {
  const n = pts.length;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const p of pts) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
    if (Math.abs(p.x) > 1e7 || Math.abs(p.y) > 1e7) return null;
    x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
    y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
  }
  // Dist half: AABB tree over sampled edges.
  const order = Array.from({ length: n }, (_, i) => i);
  interface Node { bx0: number; by0: number; bx1: number; by1: number; lo: number; hi: number; left: number; right: number }
  const nodes: Node[] = [];
  const build = (lo: number, hi: number): number => {
    let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
    for (let k = lo; k < hi; k++) {
      const a = pts[order[k]!]!, b = pts[(order[k]! + 1) % n]!;
      bx0 = Math.min(bx0, a.x, b.x); bx1 = Math.max(bx1, a.x, b.x);
      by0 = Math.min(by0, a.y, b.y); by1 = Math.max(by1, a.y, b.y);
    }
    const id = nodes.length;
    nodes.push({ bx0, by0, bx1, by1, lo, hi, left: -1, right: -1 });
    if (hi - lo > 8) {
      const axisX = bx1 - bx0 >= by1 - by0;
      const mid = (lo + hi) >> 1;
      const slice = order.slice(lo, hi).sort((i, j) => {
        const ai = pts[i]!, bi = pts[(i + 1) % n]!, aj = pts[j]!, bj = pts[(j + 1) % n]!;
        return axisX
          ? (ai.x + bi.x) - (aj.x + bj.x)
          : (ai.y + bi.y) - (aj.y + bj.y);
      });
      for (let k = lo; k < hi; k++) order[k] = slice[k - lo]!;
      nodes[id]!.left = build(lo, mid);
      nodes[id]!.right = build(mid, hi);
    }
    return id;
  };
  const root = build(0, n);
  const stack: number[] = [];
  const distBelow = (p: Pt, t: number, orEq: boolean): boolean => {
    const prune = t + 1e-7 + 1e-9 * Math.abs(t);
    stack.length = 0;
    stack.push(root);
    while (stack.length) {
      const node = nodes[stack.pop()!]!;
      const dx = Math.max(node.bx0 - p.x, p.x - node.bx1, 0);
      const dy = Math.max(node.by0 - p.y, p.y - node.by1, 0);
      if (Math.hypot(dx, dy) > prune) continue;
      if (node.left >= 0) {
        stack.push(node.left, node.right);
        continue;
      }
      for (let k = node.lo; k < node.hi; k++) {
        const i = order[k]!;
        const dd = distToSeg(p, pts[i]!, pts[(i + 1) % n]!);
        if (orEq ? dd <= t : dd < t) return true;
      }
    }
    return false;
  };
  // Inside half: y-band buckets of pointInLoop's edges.
  const extent = y1 - y0;
  const nb = Math.max(1, Math.min(256, Math.ceil(Math.sqrt(n))));
  const bandH = extent > 0 ? extent / nb : 1;
  const bands: number[][] = Array.from({ length: nb }, () => []);
  const always: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = pts[i]!, b = pts[(i + n - 1) % n]!;
    const lo = Math.min(a.y, b.y), hi = Math.max(a.y, b.y);
    if (!(hi > lo)) continue;
    if (hi - lo > extent / 4) { always.push(i); continue; }
    const b0 = Math.max(0, Math.min(nb - 1, Math.floor((lo - y0) / bandH)));
    const b1 = Math.max(0, Math.min(nb - 1, Math.floor((hi - y0) / bandH)));
    if (b1 - b0 > nb / 4) { always.push(i); continue; }
    for (let k = b0; k <= b1; k++) bands[k]!.push(i);
  }
  const inside = (p: Pt): boolean => {
    if (!(p.y >= y0 && p.y < y1)) return false;
    let result = false;
    const visit = (i: number): void => {
      const a = pts[i]!, b = pts[(i + n - 1) % n]!;
      if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
        result = !result;
      }
    };
    const band = Math.max(0, Math.min(nb - 1, Math.floor((p.y - y0) / bandH)));
    for (const i of bands[band]!) visit(i);
    for (const i of always) visit(i);
    return result;
  };
  return { distBelow, inside };
}

/** The trimming offsetter's pieces (Clipper-style): the offset of
 * a loop, built WITHOUT the join logic — offsetLoopRaw's joins are
 * what scramble a pinched walk (a far miter past a sharp peak, a
 * 5.5 mm join tolerance against 0.01 mm discretised segments), so
 * the split path does not use them at all. Each original segment
 * contributes its exact parallel offset (sampled at 2°), and each
 * vertex where the two neighbouring offsets diverge contributes
 * the arc of radius |d| around the vertex joining them — the
 * offset boundary's round corner. At a vertex where the offsets
 * converge (a concave vertex for an inward offset) they cross
 * instead, and the crossing — found by the intersection pass —
 * is the join; no arc is added there. Which sweep the vertex arc
 * takes is decided by distance: the sweep whose midpoint sits
 * farther from the original boundary is the offset side (the
 * other sweep dives into the strip between the walls). */
function offsetPieces(loop: Loop, d: number): Pt[][] {
  if (!Number.isFinite(d)) return [];
  const ccw = areaOf(loopPoints(loop)) > 0;
  const segs = ccw ? loop.segs : [...loop.segs].reverse().map(segReverse);
  const origPts = loopPoints(loop);
  const offs: (Seg | null)[] = segs.map((s) => offsetSeg(s, d));
  const pieces: Pt[][] = [];
  for (const o of offs) {
    if (!o) continue;
    const pts = segPoints(o, 2);
    if (pts.length >= 2) pieces.push(pts);
  }
  const n = segs.length;
  for (let i = 0; i < n; i++) {
    const prev = offs[(i + n - 1) % n]!;
    const cur = offs[i]!;
    if (!prev || !cur) {
      // Vanished-arc bridge (v426socketnotchnull): an arc whose
      // offset radius vanishes (a concave socket at d >= r
      // outward, a convex arc at |d| >= r inward) drops out, and
      // skipping both its vertices left the kept pieces an open
      // chain whenever another feature forced the split path —
      // socket270+notch4x20 returned [] at d >= 5 though each
      // feature alone flew. The true offset boundary bridges the
      // mouth on arcs of radius |d| around the arc's two
      // vertices, meeting over the void; emit the half at this
      // vertex, from the surviving neighbour's offset end to the
      // direction of the vanished arc's centre (CCW, the loop's
      // winding). A tangent neighbour gives span ~0 (its offset
      // end already lies on the centre direction) and a
      // semicircular mouth gives the quarter arc. The tail past
      // the meeting point with the other vertex's arc dives
      // closer than |d| to the boundary, so the split +
      // validity filter trims it exactly as it trims a notch
      // bridge. Consecutive vanished arcs have no surviving end
      // at the shared vertex and stay unbridged.
      const vanished = !cur ? segs[i]! : segs[(i + n - 1) % n]!;
      const survivor = !cur ? prev : cur;
      if (!survivor || vanished.kind !== "arc") continue;
      const v = segEnd(segs[(i + n - 1) % n]!);
      const p = !cur ? segEnd(prev!) : segStart(cur!);
      const aOff = Math.atan2(p.y - v.y, p.x - v.x);
      const aCentre = Math.atan2(vanished.c.y - v.y, vanished.c.x - v.x);
      const a0 = !cur ? aOff : aCentre;
      const span = norm((!cur ? aCentre : aOff) - a0);
      if (span < 1e-9) continue;
      const steps = Math.max(1, Math.ceil(span / ((2 * Math.PI) / 180)));
      const arc: Pt[] = [];
      for (let k = 0; k <= steps; k++) {
        const a = a0 + (span * k) / steps;
        arc.push({ x: v.x + Math.abs(d) * Math.cos(a), y: v.y + Math.abs(d) * Math.sin(a) });
      }
      // Snap the surviving end exactly onto the neighbour's
      // offset endpoint so the chain matches by key.
      if (!cur) arc[0] = p; else arc[arc.length - 1] = p;
      pieces.push(arc);
      continue;
    }
    const pe = segEnd(prev), cs = segStart(cur);
    if (dist(pe, cs) <= 1e-6) continue;
    // The arc is needed only when the two offset segments do not
    // meet: their lines' intersection must lie within BOTH
    // segments to be the join. A 90° corner's miter does (no arc);
    // a sharp peak's far miter and a concave gap's crossing do
    // not (the arc bridges the gap). When either offset is an arc
    // there is no line intersection to test, so the arc is added
    // and the validity filter drops it if it is spurious.
    let meet = false;
    if (prev.kind === "line" && cur.kind === "line") {
      const m = lineLineIntersect(prev.p1, prev.p2, cur.p1, cur.p2);
      if (m) meet = onSeg(m, prev, 1e-6) && onSeg(m, cur, 1e-6);
    }
    if (meet) continue;
    const v = segEnd(segs[(i + n - 1) % n]!);
    const a0 = Math.atan2(pe.y - v.y, pe.x - v.x);
    const a1 = Math.atan2(cs.y - v.y, cs.x - v.x);
    // The arc spans the smaller angle between the two offset
    // directions: the offset boundary wraps the vertex on the
    // offset side, which is always the <180° sweep (a larger
    // sweep dives back through the strip between the walls — a
    // midpoint-distance rule picks it whenever the long way runs
    // outside the loop, where the distance reads large).
    let span = norm(a1 - a0);
    if (span > Math.PI) span -= TAU;
    // Antiparallel endpoints (span exactly pi — a cusp vertex:
    // the cusp-entry bump's entry, where the prev line offset
    // ends at vertex-|d| and the surviving arc offset starts at
    // vertex+|d|, v426cuspentrybump; likewise a valley cusp
    // shared by two bumps): both sweeps are the smaller angle,
    // so the rule above cannot choose; it always picks CCW,
    // which at a cusp-entry arcs east outside the loop / inside
    // |d| of the arc and is validity-dropped whole, leaving the
    // chain open ([] at every surviving-arc d). Choose by
    // midpoint validity instead — the sweep whose midpoint sits
    // at distance >= |d| on the offset side (inside for d<0,
    // outside for d>0); if both or neither qualify, keep CCW.
    if (Math.abs(Math.abs(span) - Math.PI) < 1e-9) {
      const midOk = (sgn: number): boolean => {
        const a = a0 + (sgn * Math.PI) / 2;
        const m = { x: v.x + Math.abs(d) * Math.cos(a), y: v.y + Math.abs(d) * Math.sin(a) };
        const dd = distToLoop(m, origPts);
        if (dd < Math.abs(d) - 0.02) return false;
        return d < 0 ? pointInLoop(m, origPts) || dd <= 0.01 : !pointInLoop(m, origPts) || dd <= 0.01;
      };
      const ccwOk = midOk(1), cwOk = midOk(-1);
      if (cwOk && !ccwOk) span = -Math.PI;
    }
    const steps = Math.max(1, Math.ceil(Math.abs(span) / ((2 * Math.PI) / 180)));
    const arc: Pt[] = [];
    for (let k = 0; k <= steps; k++) {
      const a = a0 + (span * k) / steps;
      arc.push({ x: v.x + Math.abs(d) * Math.cos(a), y: v.y + Math.abs(d) * Math.sin(a) });
    }
    // Snap the ends exactly onto the offset segments' endpoints
    // so the chain matches by key.
    arc[0] = pe;
    arc[arc.length - 1] = cs;
    pieces.push(arc);
  }
  // Consecutive vanished arcs (v426vanishedarcbridge): a run of
  // >= 2 arcs whose offset radius vanishes (scallop bites at
  // d >= r outward, convex bumps at |d| >= r inward, a tangent
  // chain, a socket split into two arcs) has no surviving end at
  // the shared vertices, so the vertex loop above emitted
  // nothing there and the kept chain stayed open — the whole
  // contour dropped (scallop n>=2 at large d even unpinched,
  // once the raw chord across the run fails the midpoint guard;
  // with a notch pinch from d = r on). Bridge every run vertex
  // — entry, interior, exit — on the radius-|d| arc around the
  // vertex between the two offset directions, where a vanished
  // arc's formal offset direction is toward its centre (its
  // offset endpoint V -/+ |d| toward the centre, past the
  // centre once the radius vanishes). Neighbouring bridge arcs
  // cross over the void and the split + validity filter trims
  // their tails, as it trims a notch bridge. A run of one bridges
  // CW-turn vertices only (v426singlebumpbridge: CCW spans are
  // the socket bridge's exact piece, deduped below);
  // a whole loop of vanished arcs has no survivor to bridge to
  // and stays honestly empty. Sweep direction follows the
  // tangent turn at the vertex (CCW turn, CCW arc — the socket
  // entry; CW turn at a bump entry, CW arc — the long CCW arc
  // there is validity-dropped whole and bridges nothing); at a
  // cusp (tangents antiparallel, span pi) the direction whose
  // midpoint lies on the offset boundary wins. An arc already
  // emitted identically (a stacked single-arc bridge at a run
  // entry/exit) is not duplicated — duplicate pieces chain
  // into sliver faces.
  if (Math.abs(d) > 1e-9 && n >= 2) {
    const vanished = segs.map((s, i) => !offs[i] && s.kind === "arc");
    const pieceKeys = new Set(pieces.map((p) => p.map((q) => vkey(q)).join(";")));
    let midValidCalls = 0;
    let midIndex: MidValidIndex | null | undefined;
    const midValid = (v: Pt, a: number): boolean => {
      const mid = { x: v.x + Math.abs(d) * Math.cos(a), y: v.y + Math.abs(d) * Math.sin(a) };
      // Lazy cusp-scan index (see midValidIndex): first 16
      // calls and small forms keep the verbatim scans.
      // guardDist exact recheck (v426rrectcorneroffsetempty)
      // on chord failure, indexed path included.
      if (midIndex === undefined && ++midValidCalls > 16 && origPts.length >= 512) {
        midIndex = midValidIndex(origPts);
      }
      if (
        midIndex && Number.isFinite(mid.x) && Number.isFinite(mid.y) &&
        Math.abs(mid.x) <= 1e7 && Math.abs(mid.y) <= 1e7
      ) {
        const t = Math.abs(d) - 0.02;
        const side = d < 0 ? midIndex.inside(mid) : !midIndex.inside(mid);
        if (t > 0 && midIndex.distBelow(mid, t, false)) {
          const exact = distToLoopExact(mid, { layer: "", closed: true, segs });
          if (exact < t) return false;
          return side || (exact <= 0.01 && midIndex.distBelow(mid, 0.01, true));
        }
        return side || midIndex.distBelow(mid, 0.01, true);
      }
      const dd = guardDist(mid, origPts, Math.abs(d) - 0.02, { layer: "", closed: true, segs });
      if (dd < Math.abs(d) - 0.02) return false;
      return d < 0 ? pointInLoop(mid, origPts) || dd <= 0.01 : !pointInLoop(mid, origPts) || dd <= 0.01;
    };
    for (let s = 0; s < n; s++) {
      if (!vanished[s] || vanished[(s + n - 1) % n]) continue;
      let len = 0;
      while (len < n && vanished[(s + len) % n]) len++;
      if (len < 1 || len >= n) continue;
      const single = len === 1;
      if (single && n < 3) continue;
      // Vertices s (entry) .. s+len (exit), by starting segment.
      for (let vi = s; vi <= s + len; vi++) {
        const i = vi % n;
        const prevSeg = segs[(i + n - 1) % n]!, curSeg = segs[i]!;
        const prevOff = offs[(i + n - 1) % n]!, curOff = offs[i]!;
        if (single && !prevOff === !curOff) continue;
        const v = segEnd(prevSeg);
        const dirOf = (off: Seg | null, seg: Seg, end: boolean): number => {
          if (off) {
            const p = end ? segEnd(off) : segStart(off);
            return Math.atan2(p.y - v.y, p.x - v.x);
          }
          const c = (seg as Seg & { kind: "arc" }).c;
          return Math.atan2(c.y - v.y, c.x - v.x);
        };
        const a0 = dirOf(prevOff, prevSeg, true);
        const a1 = dirOf(curOff, curSeg, false);
        if (!Number.isFinite(v.x + v.y + a0 + a1)) continue;
        const minor = Math.min(norm(a1 - a0), norm(a0 - a1));
        if (minor < 1e-9) continue;
        const tPrev = segDirEnd(prevSeg), tCur = segDirStart(curSeg);
        const cross = tPrev.x * tCur.y - tPrev.y * tCur.x;
        let span: number;
        if (Math.abs(cross) > 1e-9) {
          span = cross > 0 ? norm(a1 - a0) : -norm(a0 - a1);
        } else {
          const ccwSpan = norm(a1 - a0);
          span = midValid(v, a0 + ccwSpan / 2) || !midValid(v, a0 - (TAU - ccwSpan) / 2)
            ? ccwSpan : -(TAU - ccwSpan);
        }
        if (single ? (span >= -1e-9 || span <= -TAU + 1e-9) : (Math.abs(span) < 1e-9 || Math.abs(span) >= TAU - 1e-9)) continue;
        // Interior arcs sample one step finer than the 2-degree
        // grid (exact-tangency vertex coincidence, see run bridge
        // note); single-bump entry/exit arcs likewise (+1, no
        // dedupe cost — the CCW socket piece is never emitted
        // for a single run). Run entry/exit arcs keep the plain
        // grid so a stacked single-arc bridge dedupes exactly.
        const steps = Math.max(1, Math.ceil(Math.abs(span) / ((2 * Math.PI) / 180)))
          + (single || (!prevOff && !curOff) ? 1 : 0);
        const arc: Pt[] = [];
        for (let k = 0; k <= steps; k++) {
          const a = a0 + (span * k) / steps;
          arc.push({ x: v.x + Math.abs(d) * Math.cos(a), y: v.y + Math.abs(d) * Math.sin(a) });
        }
        if (prevOff) arc[0] = segEnd(prevOff);
        if (curOff) arc[arc.length - 1] = segStart(curOff);
        const key = arc.map((q) => vkey(q)).join(";");
        if (pieceKeys.has(key)) continue;
        pieceKeys.add(key);
        pieces.push(arc);
      }
    }
  }
  return pieces;
}

/** Split every piece at every intersection with every other piece
 * (proper crossings with an epsilon, plus T-junctions / collinear
 * overlaps: a pinched offset's branches meet all three ways).
 * A piece that meets nothing comes back whole; a split at an
 * existing vertex leaves no zero-length run behind.
 *
 * Vertex crossings (v426offsetnullgen): a crossing that falls
 * exactly on a sampled vertex of both pieces (the two mouth arcs
 * of a filled notch at d = notch width cross at 120deg/60deg,
 * exactly a 2deg sample vertex) is invisible to both tests below
 * — the proper-crossing test needs every orientation determinant
 * > eps, and onSegStrict excludes the other edge's endpoints —
 * so neither piece was cut, pieceIsValid rejected each whole arc
 * for the part past the crossing, the valid bridge sub-arcs were
 * lost, and offsetLoopAll returned [] at exactly that d while
 * d+-0.001 flew the full contour. An interior vertex that
 * coincides with any other vertex (another piece's, or a
 * non-adjacent one of its own) is therefore a cut point of its
 * piece, as is an interior vertex lying strictly inside another
 * piece's edge (the T-junction split the other piece; this piece
 * must cut at its own vertex too). Endpoint-endpoint coincidence
 * is the ordinary chain joint and cuts nothing.
 *

 * Exact tangencies deliberately get NO cut (v426trimtangency-
 * cross census, 56-case grid, decision pins in offset.test.ts):
 * when two branches kiss at a non-sampled angle (zero
 * determinant, no shared vertex) neither piece needs splitting —
 * unlike a transversal crossing, where each piece dives inside
 * the other feature's clearance past the crossing and the cut
 * separates the valid run from the invalid one, at a kiss the
 * touch point is the distance minimum along both branches, so
 * both pieces are valid whole, chain around the outside, and
 * the face closes with the kiss approximated by the sampled
 * chord gap (area/length continuous through the kiss, lobe
 * count transitioning on the far side; the fallback family's
 * empty-inset skip never engages on a tangency inset). Adding
 * a closest-approach tangency cut would only risk merging
 * legit near-tangent branches that must stay separate. */
function splitPiecesAtIntersections(pieces: Pt[][]): Pt[][] {
  const splits: { seg: number; t: number; p: Pt }[][] = pieces.map(() => []);
  const vertexCuts: Set<string>[] = pieces.map(() => new Set());
  const byKey = new Map<string, { pi: number; vi: number }[]>();
  pieces.forEach((P, pi) => P.forEach((p, vi) => {
    const k = vkey(p);
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k)!.push({ pi, vi });
  }));
  for (const [k, occ] of byKey) {
    if (occ.length < 2) continue;
    for (const o of occ) {
      const P = pieces[o.pi]!;
      if (o.vi === 0 || o.vi === P.length - 1) continue;
      if (occ.some((q) => q.pi !== o.pi || Math.abs(q.vi - o.vi) > 1)) {
        vertexCuts[o.pi]!.add(k);
      }
    }
  }
  const orient = (p: Pt, q: Pt, r: Pt) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const addSplit = (pi: number, seg: number, t: number, p: Pt) => {
    const list = splits[pi]!;
    if (list.some((s) => s.seg === seg && Math.abs(s.t - t) < 1e-9)) return;
    list.push({ seg, t, p });
  };
  for (let pi = 0; pi < pieces.length; pi++) {
    for (let pj = pi; pj < pieces.length; pj++) {
      const A = pieces[pi]!, B = pieces[pj]!;
      for (let i = 0; i + 1 < A.length; i++) {
        const a1 = A[i]!, a2 = A[i + 1]!;
        const j0 = pj === pi ? i + 1 : 0;
        for (let j = j0; j + 1 < B.length; j++) {
          const b1 = B[j]!, b2 = B[j + 1]!;
          // Adjacent edges of the same piece share a vertex;
          // the shared endpoint is not an intersection.
          if (pj === pi && j === i + 1) continue;
          const d1 = orient(b1, b2, a1), d2 = orient(b1, b2, a2);
          const d3 = orient(a1, a2, b1), d4 = orient(a1, a2, b2);
          const eps = 1e-9;
          if (Math.min(Math.abs(d1), Math.abs(d2), Math.abs(d3), Math.abs(d4)) > eps
            && ((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0))) {
            const p = lineLineIntersect(a1, a2, b1, b2);
            if (!p) continue;
            const dx1 = a2.x - a1.x, dy1 = a2.y - a1.y;
            const dx2 = b2.x - b1.x, dy2 = b2.y - b1.y;
            const t1 = ((p.x - a1.x) * dx1 + (p.y - a1.y) * dy1) / (dx1 * dx1 + dy1 * dy1);
            const t2 = ((p.x - b1.x) * dx2 + (p.y - b1.y) * dy2) / (dx2 * dx2 + dy2 * dy2);
            if (t1 <= 1e-9 || t1 >= 1 - 1e-9 || t2 <= 1e-9 || t2 >= 1 - 1e-9) continue;
            addSplit(pi, i, t1, p);
            addSplit(pj, j, t2, p);
            continue;
          }
          // T-junction / collinear overlap: an endpoint lying
          // strictly inside the other edge is a split point.
          // The mirror case matters too: an INTERIOR vertex of
          // one piece lying on the other piece (endpoints
          // included) is a split point of its OWN piece —
          // onSegStrict rejects it as an endpoint, and the
          // proper-crossing test above sees a zero determinant,
          // so without this the piece never splits there. At
          // exactly d = notch width the two mouth arcs cross at
          // 120°/60°, a sampled vertex of each; unsplit, each
          // whole arc fails pieceIsValid and the lobe drops
          // (v426trimoffsetd4). A piece endpoint needs no cut —
          // it is already a vertex of the walk.
          for (const [p, a, b, e, s, own, vIdx] of [[a1, b1, b2, pj, j, pi, i], [a2, b1, b2, pj, j, pi, i + 1], [b1, a1, a2, pi, i, pj, j], [b2, a1, a2, pi, i, pj, j + 1]] as [Pt, Pt, Pt, number, number, number, number][]) {
            const t = onSegStrict(p, a, b);
            if (t !== null) addSplit(e, s, t, p);
            // Both cuts can be owed at once: p strictly inside
            // the other edge splits that edge (above) and, as an
            // interior vertex of its own piece, splits its own
            // piece too (a mouth arc crossing a shallow notch's
            // bottom offset exactly at a sampled vertex).
            if (vIdx <= 0 || vIdx >= pieces[own]!.length - 1) continue;
            if (p.x < Math.min(a.x, b.x) - 1e-7 || p.x > Math.max(a.x, b.x) + 1e-7
              || p.y < Math.min(a.y, b.y) - 1e-7 || p.y > Math.max(a.y, b.y) + 1e-7) continue;
            const dx = b.x - a.x, dy = b.y - a.y;
            const L2 = dx * dx + dy * dy;
            if (L2 < 1e-18) continue;
            const u = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2));
            if (Math.hypot(p.x - (a.x + u * dx), p.y - (a.y + u * dy)) <= 1e-7) {
              addSplit(own, vIdx - 1, 1, p);
            }
          }
        }
      }
    }
  }
  const out: Pt[][] = [];
  for (let pi = 0; pi < pieces.length; pi++) {
    const P = pieces[pi]!;
    const ss = [...splits[pi]!].sort((a, b) => (a.seg - b.seg) || (a.t - b.t));
    const pts: Pt[] = [P[0]!];
    let si = 0;
    for (let i = 0; i + 1 < P.length; i++) {
      while (si < ss.length && ss[si]!.seg === i) { pts.push(ss[si]!.p); si++; }
      pts.push(P[i + 1]!);
    }
    const cutKeys = new Set([...ss.map((s) => vkey(s.p)), ...vertexCuts[pi]!]);
    let cur: Pt[] = [pts[0]!];
    for (let k = 1; k < pts.length; k++) {
      cur.push(pts[k]!);
      if (k < pts.length - 1 && cutKeys.has(vkey(pts[k]!))) {
        out.push(cur);
        cur = [pts[k]!];
      }
    }
    out.push(cur);
  }
  return out.filter((p) => {
    const dd: Pt[] = [];
    for (const q of p) if (!dd.length || dist(q, dd[dd.length - 1]!) > 1e-9) dd.push(q);
    if (dd.length < 2) return false;
    // A two-point piece shorter than 1e-7 mm is a degenerate run
    // between two detections of the same crossing (near-tangent
    // arcs cross twice a hair apart); its endpoints key equal to
    // the neighbours' endpoints, so dropping it breaks no chain.
    if (dd.length === 2 && dist(dd[0]!, dd[1]!) <= 1e-7) return false;
    return true;
  });
}

/** True when a split piece lies on the offset boundary: every
 * interior sample point (segment midpoints sampled at <= 0.25 mm
 * plus interior vertices — the endpoints are crossings or joints
 * shared with the next piece, and a pinch crossing sits closer
 * than |d| to the wall by construction) is at distance
 * >= |d| - 0.02 from the original boundary and on the right side
 * of it. A piece that leaves the loop between two inside vertices
 * (the snake's bridge edge) fails on its interior samples. */
/** Shared repeated queries for pieceIsValid samples
 * (v426piecevalidgrid): one lazy dist/point index over
 * origPts for every split piece, instead of distToLoop +
 * pointInLoop full scans per sample. Helpers are the
 * guard-grid texts verbatim (midpointDistTree from
 * midpointsdisttree, pointInLoopIndexed from
 * pointinloopgrid/midpointspointgrid/midvalidpointgrid —
 * keep ONE helper each at stack, keep all call sites):
 * identical distance value and identical boolean for
 * every input, verbatim predicate/candidates. Built
 * lazily on first query so an early-exit piece pays
 * nothing; gates keep few-check, small, non-finite,
 * degenerate and tall-edge forms on the verbatim scans
 * (the helpers' own fallbacks cover small/non-finite/
 * zero-extent/huge; tall comb teeth degrade the y-band
 * toward the scan, as at offsetMidpointsValid). */
type PieceValidQueries = { dist: (p: Pt) => number; inside: (p: Pt) => boolean };
function pieceCheckEstimate(pieces: Pt[][]): number {
  let total = 0;
  for (const piece of pieces) {
    total += Math.max(0, piece.length - 2);
    for (let i = 0; i + 1 < piece.length; i++) {
      const len = dist(piece[i]!, piece[i + 1]!);
      if (!Number.isFinite(len)) return NaN;
      total += Math.max(1, Math.ceil(len / 0.25));
      if (total > 1e9) return total;
    }
  }
  return total;
}
function pieceValidQueries(origPts: Pt[], checks: number): PieceValidQueries {
  let distQ: ((p: Pt) => number) | null = null;
  let insideQ: ((p: Pt) => boolean) | null = null;
  return {
    dist: (p) => {
      if (!distQ) {
        distQ = checks >= 32
          ? midpointDistTree(origPts, checks)
          : (q) => distToLoop(q, origPts);
      }
      return distQ(p);
    },
    inside: (p) => {
      if (!insideQ) {
        let yMin = Infinity, yMax = -Infinity, finite = origPts.length > 0;
        for (const q of origPts) {
          if (!Number.isFinite(q.x) || !Number.isFinite(q.y)) { finite = false; break; }
          if (q.y < yMin) yMin = q.y;
          if (q.y > yMax) yMax = q.y;
        }
        let tall = 0;
        if (finite && yMax > yMin) {
          for (let i = 0; i < origPts.length; i++) {
            if (Math.abs(origPts[i]!.y - origPts[(i + 1) % origPts.length]!.y) > (yMax - yMin) / 4) tall++;
          }
        }
        insideQ = finite && checks * 2 > Math.sqrt(origPts.length) + 4 && tall * 4 <= origPts.length
          ? pointInLoopIndexed(origPts)
          : (q) => pointInLoop(q, origPts);
      }
      return insideQ(p);
    },
  };
}
function pieceIsValid(
  piece: Pt[], origPts: Pt[], d: number, loop?: Loop,
  queries: PieceValidQueries = pieceValidQueries(origPts, pieceCheckEstimate([piece])),
): boolean {
  const check = (p: Pt): boolean => {
    // Chord recheck (v426piecesidechordempty, HEAD): chord
    // polygon flips side inside the chord/arc lens; distance
    // is max(chord, exact) only on chord failure and a
    // chord-side failure rechecks TRUE segments — rescue
    // only. Chord dist/inside read the shared indexed
    // queries (v426piecevalidgrid, identical values).
    const chordDd = queries.dist(p);
    const thr = Math.abs(d) - 0.02;
    const dd = chordDd >= thr || !loop
      ? chordDd
      : Math.max(chordDd, distToLoopExact(p, loop));
    if (dd < thr) return false;
    if (d < 0 ? !queries.inside(p) && chordDd > 0.01 : queries.inside(p) && chordDd > 0.01) {
      if (!loop) return false;
      if (distToLoopExact(p, loop) <= 0.01) return true;
      const exactInside = pointInLoopExact(p, loop);
      return d < 0 ? exactInside : !exactInside;
    }
    return true;
  };
  for (let i = 0; i + 1 < piece.length; i++) {
    const a = piece[i]!, b = piece[i + 1]!;
    const len = dist(a, b);
    const steps = Math.max(1, Math.ceil(len / 0.25));
    for (let k = 1; k < steps; k++) {
      if (!check({ x: a.x + ((b.x - a.x) * k) / steps, y: a.y + ((b.y - a.y) * k) / steps })) return false;
    }
    if (!check({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })) return false;
  }
  for (let i = 1; i + 1 < piece.length; i++) {
    if (!check(piece[i]!)) return false;
  }
  return true;
}

/** Chain kept pieces into closed faces (the lobes): a half-edge
 * walk — at each vertex the outgoing edges are sorted by angle
 * and the walk takes the edge next clockwise from the direction
 * it arrived on, which keeps the face on the left. Each directed
 * edge is walked once, so every face of the arrangement is found
 * exactly once per direction; a dangling piece end retraces
 * itself (a zero-area spur the caller drops). */
function extractFaces(pieces: Pt[][]): Pt[][] {
  type DEdge = { from: Pt; to: Pt; pts: Pt[]; angle: number };
  const edges: DEdge[] = [];
  const byVertex = new Map<string, number[]>();
  const addDir = (pts: Pt[], flip: boolean) => {
    const p = flip ? [...pts].reverse() : pts;
    const from = p[0]!, to = p[p.length - 1]!;
    // Half-edge order at a vertex is by TANGENT direction (the
    // first sub-segment), not the chord to the far endpoint: a
    // split piece of a sampled arc carries many points and its
    // chord can sit tens of degrees off the tangent at the
    // shared vertex, so chord ordering took the reverse edge at
    // arc junctions and every face retraced itself to zero area
    // (B18 drone bay: offsetLoopAll [] at EM6.35 profile radius,
    // 4mm profiles 0 moves — v427b18droneprofile).
    const nxt = p[1] ?? to;
    const angle = norm(Math.atan2(nxt.y - from.y, nxt.x - from.x));
    const idx = edges.length;
    edges.push({ from, to, pts: p, angle });
    const k = vkey(from);
    if (!byVertex.has(k)) byVertex.set(k, []);
    byVertex.get(k)!.push(idx);
  };
  for (const piece of pieces) {
    if (piece.length < 2) continue;
    addDir(piece, false);
    addDir(piece, true);
  }
  for (const list of byVertex.values()) list.sort((a, b) => edges[a]!.angle - edges[b]!.angle);
  const visited = new Set<number>();
  const faces: Pt[][] = [];
  for (let start = 0; start < edges.length; start++) {
    if (visited.has(start)) continue;
    const face: Pt[] = [];
    let e = start;
    for (let guard = 0; guard < edges.length + 2; guard++) {
      if (visited.has(e)) break;
      visited.add(e);
      const edge = edges[e]!;
      face.push(...edge.pts.slice(0, -1));
      // Next edge at `to`: the outgoing edge next clockwise from
      // the reverse arrival direction — back along the last
      // sub-segment (tangent), matching the ordering above.
      const prevPt = edge.pts[edge.pts.length - 2] ?? edge.from;
      const backAngle = norm(Math.atan2(prevPt.y - edge.to.y, prevPt.x - edge.to.x));
      const outs = byVertex.get(vkey(edge.to)) ?? [];
      let next = -1;
      for (let k = outs.length - 1; k >= 0; k--) {
        if (edges[outs[k]!]!.angle < backAngle - 1e-12) { next = outs[k]!; break; }
      }
      if (next === -1) next = outs.length ? outs[outs.length - 1]! : -1;
      if (next === -1) break;
      e = next;
      if (e === start) break;
    }
    if (face.length >= 3) faces.push(face);
  }
  return faces;
}

/** True when every segment midpoint of an offset sits at distance
 * >= |d| - 0.02 from the original boundary and on the right side
 * of it (mid-arc point for arcs — the chord midpoint of a round
 * join would sit inside the arc and read short). The vertex
 * guards in offsetLoop cannot see an edge that leaves the loop
 * between two inside vertices: a pinched offset can pass them as
 * a snake whose bridge edges cross outside the loop (a 0.36 mm
 * neck takes the snake: bridge midpoints 0.11 mm from the wall).
 * A single offset that fails here is not returned as-is; the
 * caller splits it instead. */
function offsetMidpointsValid(off: Seg[], loop: Loop, d: number): boolean {
  const pts = loopPoints(loop);
  // Indexed point query (v426midvalidpointgrid), built lazily
  // on the first midpoint that reaches the side check so a
  // dd-gate early exit pays nothing, and only when the query
  // count amortises the band insertions (bound pts*(nb/4+1)
  // with nb ~ sqrt(pts)): few-query shapes keep the verbatim
  // scan. Both forms return the identical boolean.
  let insideLoop: ((p: Pt) => boolean) | null = null;
  const inside = (p: Pt): boolean => {
    if (!insideLoop) {
      // Tall-edge forms (comb teeth spanning most of the y
      // extent) put a large fraction of edges on the index's
      // always-scanned list and degrade toward the scan;
      // keep those on the verbatim form.
      let yMin = Infinity, yMax = -Infinity, finite = pts.length > 0;
      for (const q of pts) {
        if (!Number.isFinite(q.x) || !Number.isFinite(q.y)) { finite = false; break; }
        if (q.y < yMin) yMin = q.y;
        if (q.y > yMax) yMax = q.y;
      }
      let tall = 0;
      if (finite && yMax > yMin) {
        for (let i = 0; i < pts.length; i++) {
          if (Math.abs(pts[i]!.y - pts[(i + 1) % pts.length]!.y) > (yMax - yMin) / 4) tall++;
        }
      }
      insideLoop = finite && off.length * 2 > Math.sqrt(pts.length) + 4 && tall * 4 <= pts.length
        ? pointInLoopIndexed(pts)
        : (q) => pointInLoop(q, pts);
    }
    return insideLoop(p);
  };
  for (const s of off) {
    let mid: Pt;
    if (s.kind === "line") {
      mid = { x: (s.p1.x + s.p2.x) / 2, y: (s.p1.y + s.p2.y) / 2 };
    } else {
      const span = s.ccw ? norm(s.a1 - s.a0) || TAU : -(norm(s.a0 - s.a1) || TAU);
      const a = s.a0 + span / 2;
      mid = { x: s.c.x + s.r * Math.cos(a), y: s.c.y + s.r * Math.sin(a) };
    }
    const dd = guardDist(mid, pts, Math.abs(d) - 0.02, loop);
    if (dd < Math.abs(d) - 0.02) return false;
    if (d < 0 ? !inside(mid) && dd > 0.01 : inside(mid) && dd > 0.01) return false;
  }
  return true;
}

/** Offset a closed loop by d, trimming/splitting when it pinches
 * (Clipper-style): the plain offset is returned when it is valid;
 * when it self-intersects at a neck narrower than the tool, the
 * offset is rebuilt from pieces (offsetPieces), split at every
 * crossing, kept only where it lies on the true offset boundary,
 * and chained into lobes — so the cuttable parts still cut
 * instead of the whole loop dropping. Loops that still cannot be
 * cut after trimming return [] — the caller records offset_failed
 * exactly as before; nothing here fakes a cut.
 *
 * A lobe is kept only if it has the original's winding (an
 * inverted sliver is the offset's shadow, not a lobe) and real
 * area (>= 0.001 mm2 — a 0.03 mm feature, below anything the tool
 * can resolve; smaller faces are crossing artifacts, e.g. the
 * 0.004 mm lens where a peak's arc grazes the top edge's offset).
 * The pinch itself is where the two offset branches cross at the
 * neck: the tool disc kisses the wall there (|d| - neck/2 away —
 * 0.005 mm at a 0.01 mm waist) over a point, not a span. Lobes
 * come back as line segments (sampled at 2° — chord error
 * ~0.0003 mm at the tool radii this serves); the un-pinched fast
 * path below keeps the exact arcs. */
function offsetLoopAll(loop: Loop, d: number, opts?: { join?: "round" | "miter" }): Seg[][] {
  // Hostile non-finite d: offsetLoop already returns null, but
  // the split path built infinite pieces and never returned
  // (measured hang on base) -- no contour, promptly. Same for
  // non-finite loop coords: offsetLoop refuses them (chunk17)
  // and the split path hung on an Infinity vertex (measured
  // >300 s, chevron/midvalid hostile tests) -- no lobe.
  if (!Number.isFinite(d) || loopNonFiniteKind(loop)) return [];
  const single = offsetLoop(loop, d, opts);
  if (single && offsetMidpointsValid(single, loop, d)) return [single];
  return offsetLoopSplit(loop, d);
}

/** The split path alone (no single-offset fast path): rebuilds the
 * offset from pieces and chains the valid ones into lobes. The
 * V-carve fallback family calls it directly on loops with a concave
 * vertex, where the single offset's mitered concave corner cuts
 * across the clearance level set (the level set arcs around the
 * vertex at radius |d|; the miter leaves the pocket between arc and
 * miter outside every contour — a 1.68 mm ridge on a staircase
 * outline, measured battery_v426f4fallback §0). */
function offsetLoopSplit(loop: Loop, d: number): Seg[][] {
  // A non-finite offset invents nothing (offsetLoop already
  // refuses it; the split path sampled arcs at infinite radius
  // and hung — v426offsetnullgen hostile pin). Non-finite loop
  // coords likewise: offsetPieces never returned on them.
  if (!Number.isFinite(d) || loopNonFiniteKind(loop)) return [];
  // The split path does not use the raw walk (its joins scramble a
  // pinched offset — see offsetPieces) — it rebuilds the offset
  // from pieces and chains the valid ones into lobes.
  const pieces = offsetPieces(loop, d);
  if (!pieces.length) return [];
  // The pieces normalise the loop to CCW; the lobe-winding check
  // must use the same orientation.
  const ccw = areaOf(loopPoints(loop)) > 0;
  const normLoop = ccw ? loop : { ...loop, segs: [...loop.segs].reverse().map(segReverse) };
  const origPts = loopPoints(normLoop);
  const split = splitPiecesAtIntersections(pieces);
  const queries = pieceValidQueries(origPts, pieceCheckEstimate(split));
  const kept = split.filter((p) => pieceIsValid(p, origPts, d, normLoop, queries));
  const faces = extractFaces(kept);
  const lobes: Seg[][] = [];
  for (const face of faces) {
    if (face.length < 3) continue;
    const a = areaOf(face);
    if (Math.abs(a) < 1e-3) continue;
    if (Math.sign(a) !== Math.sign(areaOf(origPts))) continue;
    // Mean-width filter: a lobe narrower than 0.01 mm mean width
    // (2A/P — the width of a long thin lobe) is a lens sliver
    // between two nearly-parallel offset branches that cross twice
    // (e.g. the 0.004 mm2 lens where two steep diagonals' offsets
    // meet at a miter and again at the tooth arc) — genuinely in
    // the eroded set, but 1/50 of the tool and below the DXF's own
    // precision; cutting it would be a meaningless contour. The
    // real pockets (0.022 mm2, mean width ~0.05) pass easily.
    let per = 0;
    for (let i = 0; i < face.length; i++) per += dist(face[i]!, face[(i + 1) % face.length]!);
    if (per > 0 && (2 * Math.abs(a)) / per < 0.01) continue;
    // Edge-midpoint side check (backstop — the piece filter
    // already checked these, but a chained face can join pieces
    // across a gap the pieces never saw).
    // Chord recheck (v426facemidchordempty): face midpoints in
    // the 5-degree chord/arc lens read chord-outside with
    // chord dd > 0.01 though truly inside at exact |d|, so
    // after the piece rescue the chained lobe still dropped
    // (slit D r600 d=-0.25, sagitta 0.571; plain D r600
    // span175 small d, D r200 span175 d=-0.1). A chord-side
    // failure rechecks against the TRUE segments — rescue
    // only, no previously-accepted face is newly rejected
    // (the chord dd > 0.01 gate keeps its original reading),
    // and the exact pass runs only on chord failures.
    let ok = true;
    for (let i = 0; i < face.length; i++) {
      const p = face[i]!, q = face[(i + 1) % face.length]!;
      const mid = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
      const dd = distToLoop(mid, origPts);
      if (d < 0 ? !pointInLoop(mid, origPts) && dd > 0.01 : pointInLoop(mid, origPts) && dd > 0.01) {
        if (distToLoopExact(mid, normLoop) <= 0.01) continue;
        const exactInside = pointInLoopExact(mid, normLoop);
        if (d < 0 ? !exactInside : exactInside) { ok = false; break; }
      }
    }
    if (!ok) continue;
    lobes.push(face.map((p, i) => ({ kind: "line", p1: p, p2: face[(i + 1) % face.length]! }) as Seg));
  }
  return lobes;
}

function segsCross(a1: Pt, a2: Pt, b1: Pt, b2: Pt): boolean {
  // A crossing must be PROPER: each segment's endpoints lie on
  // opposite sides of the other segment's line, clearing it by
  // more than CROSS_EPS. A touch is not a crossing — a shared
  // endpoint (the round-join detour returns to the miter it
  // left), a T-touch (an endpoint exactly on the other segment:
  // the crossed-spike V-notch mouth miter lies on the far
  // top-offset line by construction, v426segscrosstolerance),
  // and a collinear overlap (the dogbone waist) all read as
  // touches here; whether a touch rejects the raw loop is
  // offsetLoop's direction-dependent call (segsTouch below).
  // CROSS_EPS is a perpendicular distance in mm: the measured
  // float noise on the exact T-touch is <=1.42e-14 mm, so 1e-9
  // sits five orders above the noise and three below a 1e-6 mm
  // penetration, which still crosses — the verdict no longer
  // flips on the sign of float rounding or on translation.
  const CROSS_EPS = 1e-9;
  if (
    dist(a1, b1) < 1e-9 || dist(a1, b2) < 1e-9 ||
    dist(a2, b1) < 1e-9 || dist(a2, b2) < 1e-9
  ) return false;
  const d = (p: Pt, q: Pt, r: Pt) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const lenA = dist(a1, a2), lenB = dist(b1, b2);
  // Signed perpendicular distances of each endpoint from the
  // other segment's line (determinant / segment length).
  const s1 = d(b1, b2, a1) / lenB, s2 = d(b1, b2, a2) / lenB;
  const s3 = d(a1, a2, b1) / lenA, s4 = d(a1, a2, b2) / lenA;
  const opp = (u: number, v: number) =>
    (u > CROSS_EPS && v < -CROSS_EPS) || (u < -CROSS_EPS && v > CROSS_EPS);
  return opp(s1, s2) && opp(s3, s4);
}
// A touch between non-adjacent segments: an endpoint lying on
// the other segment (T-touch, or the endpoint of a collinear
// overlap) within the same 1e-9 mm tolerance segsCross uses,
// excluding a shared endpoint (the round-join detour's miter).
function segsTouch(a1: Pt, a2: Pt, b1: Pt, b2: Pt): boolean {
  const shared = (p: Pt, q: Pt) => dist(p, q) < 1e-9;
  const on = (p: Pt, q1: Pt, q2: Pt) =>
    !shared(p, q1) && !shared(p, q2) && distToSeg(p, q1, q2) < 1e-9;
  return on(a1, b1, b2) || on(a2, b1, b2) || on(b1, a1, a2) || on(b2, a1, a2);
}
function selfIntersects(segs: Seg[], rejectTouches = false): boolean {
  const fp = loopPoints({ segs });
  // Exact bbox prefilter (v426polybandscancost): a proper
  // crossing needs overlapping segment bboxes and a touch
  // needs an endpoint within 1e-9 of the other segment, so
  // pairs whose bboxes are disjoint by more than 1e-9 can
  // neither cross nor touch. NaN comparisons never skip.
  const bb = fp.map((a, i) => {
    const b = fp[(i + 1) % fp.length]!;
    return {
      minX: Math.min(a.x, b.x), maxX: Math.max(a.x, b.x),
      minY: Math.min(a.y, b.y), maxY: Math.max(a.y, b.y),
    };
  });
  for (let i = 0; i < fp.length; i++) {
    const a1 = fp[i]!, a2 = fp[(i + 1) % fp.length]!;
    for (let j = i + 2; j < fp.length; j++) {
      if (i === 0 && j === fp.length - 1) continue;
      const ba = bb[i]!, bj = bb[j]!;
      if (
        ba.maxX < bj.minX - 1e-9 || bj.maxX < ba.minX - 1e-9 ||
        ba.maxY < bj.minY - 1e-9 || bj.maxY < ba.minY - 1e-9
      ) continue;
      const b1 = fp[j]!, b2 = fp[(j + 1) % fp.length]!;
      if (segsCross(a1, a2, b1, b2)) return true;
      if (rejectTouches && segsTouch(a1, a2, b1, b2)) return true;
    }
  }
  return false;
}

/** Is a loop inside another loop's sampled outline? The probe
 * is the loop's first point not on the other's boundary: a
 * point-touching (pinch/tangent) loop's first point can lie
 * exactly on the boundary, where ray casting is arbitrary —
 * tangent circles grouped as outer-plus-island that way. A
 * loop coincident with the boundary everywhere falls back to
 * its first point, the historical probe. */
function loopInsideLoop(pts: Pt[], poly: Pt[]): boolean {
  const p = pts.find((q) => distToLoop(q, poly) >= 0.01) ?? pts[0];
  return p !== undefined && pointInLoop(p, poly);
}

// Nesting: depth = number of other loops containing this loop.
// Even depth = outer boundary, odd = island.
function nestingDepth(loops: Loop[], pts: Pt[][]): number[] {
  return loops.map((_, i) => {
    let depth = 0;
    for (let j = 0; j < loops.length; j++) {
      if (i === j) continue;
      if (loopInsideLoop(pts[i], pts[j])) depth++;
    }
    return depth;
  });
}

/** The generator's REVERSED first bottom-traversal segment
 * length at offset distance d (v426grainfirstseg,
 * tabbedfirstseg §4.1): the contour buildProfile flies
 * when the loop is flipped from the climb default —
 * grain-aligned conventional or a conventional layer
 * default (decideLoopCutDirection). Through-cut: the
 * inward offset reversed, so the first segment is the
 * climb contour's LAST segment. Outer: the outward offset
 * UNreversed (climb reverses it), then rotated to its
 * farthest point like every outer contour — the
 * farthest/rotate steps mirror execution/toolpaths.ts
 * (farthestPoint's epsilon tie-break, rotateLoopStart's
 * split); geometry cannot import execution, the flown pin
 * in grain_firstseg.test.ts holds the mirror. Null when
 * the offset does not form exactly one lobe. */
function profileFirstSegRevAt(loop: Loop, d: number, outer: boolean): number | null {
  const offs = offsetLoopAll(loop, outer ? d : -d);
  if (offs.length !== 1 || !offs[0]!.length) return null;
  let segs = canonicalFirstSegContour(
    outer ? offs[0]! : [...offs[0]!].reverse().map(segReverse),
  );
  if (outer) {
    const pts = loopPoints({ segs });
    if (!pts.length) return null;
    const c = {
      x: pts.reduce((a, p) => a + p.x, 0) / pts.length,
      y: pts.reduce((a, p) => a + p.y, 0) / pts.length,
    };
    const ds = pts.map((p) => dist(p, c));
    const R = Math.max(...ds);
    const eps = 1e-6 * Math.max(R, 1);
    let p = pts[0]!;
    for (let i = 0; i < pts.length; i++) {
      if (ds[i]! >= R - eps) { p = pts[i]!; break; }
    }
    let hit = -1, hitT = 0, hitD = Infinity;
    segs.forEach((sg, i) => {
      if (sg.kind === "line") {
        const dx = sg.p2.x - sg.p1.x, dy = sg.p2.y - sg.p1.y;
        const L2 = dx * dx + dy * dy;
        if (L2 < 1e-12) return;
        const t = ((p.x - sg.p1.x) * dx + (p.y - sg.p1.y) * dy) / L2;
        if (t < -0.001 || t > 1.001) return;
        const dd = dist(p, { x: sg.p1.x + t * dx, y: sg.p1.y + t * dy });
        if (dd < hitD) { hit = i; hitT = Math.min(1, Math.max(0, t)); hitD = dd; }
      } else {
        if (Math.abs(dist(p, sg.c) - sg.r) > 0.05) return;
        const a = Math.atan2(p.y - sg.c.y, p.x - sg.c.x);
        const span = norm(sg.ccw ? sg.a1 - sg.a0 : sg.a0 - sg.a1) || TAU;
        const rel = sg.ccw ? norm(a - sg.a0) : norm(sg.a0 - a);
        if (rel > span + 0.01) return;
        if (Math.abs(dist(p, sg.c) - sg.r) < hitD) {
          hit = i; hitT = rel / span; hitD = Math.abs(dist(p, sg.c) - sg.r);
        }
      }
    });
    if (hit >= 0 && hitD <= 0.05) {
      const sg = segs[hit]!;
      const before = segs.slice(0, hit), after = segs.slice(hit + 1);
      if (hitT < 0.01) segs = [...segs.slice(hit), ...before];
      else if (hitT > 0.99) segs = [...after, ...segs.slice(0, hit + 1)];
      else if (sg.kind === "line") {
        segs = [
          { kind: "line", p1: p, p2: sg.p2 },
          ...after, ...before,
          { kind: "line", p1: sg.p1, p2: p },
        ];
      } else {
        const span = norm(sg.ccw ? sg.a1 - sg.a0 : sg.a0 - sg.a1) || TAU;
        const aMid = sg.ccw ? sg.a0 + span * hitT : sg.a0 - span * hitT;
        segs = [
          { kind: "arc", c: sg.c, r: sg.r, a0: aMid, a1: sg.a1, ccw: sg.ccw },
          ...after, ...before,
          { kind: "arc", c: sg.c, r: sg.r, a0: sg.a0, a1: aMid, ccw: sg.ccw },
        ];
      }
    }
  }
  const len = segLength(segs[0]!);
  return Number.isFinite(len) && len > 0 ? len : null;
}

/** The reversed first-segment record [a, b, dMax]
 * (v426grainfirstseg): seg(d) = a + b*d for the flipped
 * traversal, fit at d = 0.25/0.5 and verified at ascending
 * samples until the linear regime breaks (same window
 * discipline as the climb record, v426tabbedfirstseg);
 * the estimator prices the exact diagonal inside the
 * window when flipped, the tabThick/feed bound outside
 * it or absent. Null when no window verifies. */
export function profileFirstSegRevRecord(
  loop: Loop,
  outer: boolean,
): [number, number, number] | null {
  const SAMPLES = [0.25, 0.5, 0.794, 1, 1.588, 2, 2.381, 3.175, 4, 4.763, 6.35, 8, 9.525, 12];
  const s0 = profileFirstSegRevAt(loop, SAMPLES[0]!, outer);
  const s1 = profileFirstSegRevAt(loop, SAMPLES[1]!, outer);
  if (s0 === null || s1 === null) return null;
  const b = (s1 - s0) / (SAMPLES[1]! - SAMPLES[0]!);
  const a = s0 - b * SAMPLES[0]!;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  if (Math.abs(b) > 7 || a < -0.02 || a > 10000) return null;
  let dMax = SAMPLES[1]!;
  for (let i = 2; i < SAMPLES.length; i++) {
    const d = SAMPLES[i]!;
    const sg = profileFirstSegRevAt(loop, d, outer);
    if (sg === null || Math.abs(sg - (a + b * d)) > 0.02) break;
    dMax = d;
  }
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  return [r3(Math.max(0, a)), r3(b), Math.floor(dMax * 1000) / 1000];
}

/** The piecewise first-segment record
 * (v426firstsegpiecewise, tabbedfirstseg §4.2 +
 * grainfirstseg §4.2): pieces [dLo, dHi, a, b] with
 * seg(d) = a + b*d on [dLo, dHi], measured on the
 * generator contour at ascending sample radii (standard
 * tool radii and between). seg(d) is linear within a
 * regime; where the regime breaks (through rounded rect
 * corner arcs vanish at d > r: 30 const, then 40 - 2d)
 * a new piece starts — the boundary is bisected between
 * the last on-old-line and first on-new-line probes, and
 * any unresolved interval stays a gap (bound). Where a
 * single sample jumps off the regime line and the next
 * returns (the outer farthest-point selection alternates
 * corners in narrow d bands: outer rounded rect climb
 * seg 9.988 at d = 3.175 vs regime 2.854), the sample is
 * recorded as a degenerate point piece [d, d, seg, 0]
 * and the interval piece continues under it; the
 * estimator prices point pieces first. Tolerance
 * 0.02 mm of seg (price error < 0.02/feed s). At most 8
 * pieces; coverage stops at the first vanished/split
 * sample or implausible fit (|b| > 7 — a circle's 2*pi
 * is the legit extreme). Null when the first window does
 * not verify. a/b/seg round to 3 dp; dHi floors and
 * regime dLo ceils to 3 dp so a piece never claims
 * unverified d. */
export function profileFirstSegPwRecord(
  loop: Loop,
  outer: boolean,
  rev: boolean,
): [number, number, number, number][] | null {
  const SAMPLES = [
    0.25, 0.5, 0.794, 1, 1.588, 2, 2.381, 3.175, 4, 4.763,
    5, 6.35, 7.5, 8, 9.525, 10, 12,
  ];
  const TOL = 0.02;
  const cache = new Map<number, number | null>();
  const at = (d: number): number | null => {
    if (!cache.has(d)) cache.set(d, rev ? profileFirstSegRevAt(loop, d, outer) : profileFirstSegAt(loop, d, outer));
    return cache.get(d)!;
  };
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  const pieces: [number, number, number, number][] = [];
  let i = 0;
  let nextDLo: number | null = null;
  while (i + 1 < SAMPLES.length && pieces.length < 8) {
    const d0 = SAMPLES[i]!, d1 = SAMPLES[i + 1]!;
    const s0 = at(d0), s1 = at(d1);
    if (s0 === null || s1 === null) break;
    const b = (s1 - s0) / (d1 - d0);
    const a = s0 - b * d0;
    if (!Number.isFinite(a) || !Number.isFinite(b)) break;
    if (Math.abs(b) > 7 || a < -0.02 || a > 10000) break;
    const piece: [number, number, number, number] = [
      nextDLo ?? (i === 0 ? 0 : Math.ceil(d0 * 1000) / 1000),
      d1,
      r3(Math.max(0, a)),
      r3(b),
    ];
    nextDLo = null;
    pieces.push(piece);
    let lastVerified = d1;
    let restart = -1;
    for (let j = i + 2; j < SAMPLES.length; j++) {
      const d = SAMPLES[j]!;
      const s = at(d);
      if (s === null) break;
      if (Math.abs(s - (a + b * d)) <= TOL) {
        lastVerified = d;
        continue;
      }
      const dNext = SAMPLES[j + 1];
      const sNext = dNext !== undefined ? at(dNext) : null;
      if (
        sNext !== null && dNext !== undefined &&
        Math.abs(sNext - (a + b * dNext)) <= TOL
      ) {
        // Isolated jump sample: point knot, piece continues.
        if (pieces.length < 8 && s <= 10000) {
          pieces.push([d, d, r3(s), 0]);
        }
        continue;
      }
      // Regime break (or unverifiable tail): close this
      // piece; restart at j when a new fit is possible,
      // bisecting the boundary between the lines. A probe
      // on neither line stops the bisection (gap stands).
      if (sNext !== null && dNext !== undefined) {
        const b2 = (sNext - s) / (dNext - d);
        const a2 = s - b2 * d;
        if (Math.abs(b2) <= 7 && a2 >= -0.02 && a2 <= 10000) {
          let lo = lastVerified, hi = d;
          for (let k = 0; k < 5 && hi - lo > 0.01; k++) {
            const mid = (lo + hi) / 2;
            const sm = at(mid);
            if (sm === null) break;
            if (Math.abs(sm - (a + b * mid)) <= TOL) lo = mid;
            else if (Math.abs(sm - (a2 + b2 * mid)) <= TOL) hi = mid;
            else break;
          }
          lastVerified = lo;
          nextDLo = Math.ceil(hi * 1000) / 1000;
          restart = j;
        }
      }
      break;
    }
    piece[1] = Math.floor(lastVerified * 1000) / 1000;
    if (restart < 0) break;
    i = restart;
  }
  return pieces.length ? pieces : null;
}

export {
  branchAngle,
  distToLoop,
  distToLoopExact,
  distToSeg,
  distToSegFull,
  fmtTrace,
  lineLineIntersect,
  loopInsideLoop,
  nestingDepth,
  offsetLoop,
  offsetLoopAll,
  offsetLoopRaw,
  offsetPieces,
  splitPiecesAtIntersections,
  pieceIsValid,
  extractFaces,
  offsetSeg,
  onSeg,
  pointInLoop,
  pointInLoopExact,
  segIntersectCandidates,
  segsCross,
  selfIntersects,
};
