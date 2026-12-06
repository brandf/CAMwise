// geometry/offset.ts — the exact offsetter + distance queries
// (re-homed from ts/offset.ts in V4.10, no logic change).
//
// The loop primitives (Pt/Seg/Loop, segPoints, loopPoints,
// areaOf, assemble, repairArcsInLayer) live in ./loops.ts and
// the DXF parsing (parseDxf, entitiesToSegs, parseLwpl) in
// ./dxf_read.ts — this file is only the offset + the queries
// the generator and the sim ask about loops: point-in-polygon,
// point-to-segment/loop distance, the exact offsetter
// (offsetLoop, Candidate B — see docs-v3/offset_spike.md),
// and nesting depth. The toolpath generator (execution/) is
// the only consumer of offsetLoop.

import {
  TAU,
  areaOf,
  dist,
  loopPoints,
  norm,
  segDirEnd,
  segDirStart,
  segEnd,
  segReverse,
  segStart,
  type Loop,
  type Pt,
  type Seg,
} from "./loops.ts";

const fmtTrace = (n: number) => (Math.round(n * 1000) / 1000).toString();

/** Ray casting: is the point inside the (sampled) loop? */
function pointInLoop(p: Pt, poly: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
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
  let md = Infinity;
  for (let j = 0; j < loopPts.length; j++) md = Math.min(md, distToSeg(p, loopPts[j], loopPts[(j + 1) % loopPts.length]));
  return md;
}

/** Exact distance from a point to a loop's TRUE segments (lines and
 * arcs honoured — the radial foot when the projection falls inside
 * the span, else the nearer endpoint). The sampled-polygon distToLoop
 * above is cheaper per call but its chord error (~0.01 mm on arcs)
 * is a systematic bias; the verifiers and the V-carve centerline
 * use this form so the checked surface is the generated surface. */
function distToLoopExact(p: Pt, loop: Loop): number {
  let md = Infinity;
  for (const s of loop.segs) {
    if (s.kind === "line") {
      md = Math.min(md, distToSeg(p, s.p1, s.p2));
    } else {
      const a = Math.atan2(p.y - s.c.y, p.x - s.c.x);
      const span = norm(s.ccw ? s.a1 - s.a0 : s.a0 - s.a1) || TAU;
      const rel = s.ccw ? norm(a - s.a0) : norm(s.a0 - a);
      if (rel <= span + 1e-9) {
        md = Math.min(md, Math.abs(dist(p, s.c) - s.r));
      } else {
        md = Math.min(md, dist(p, segStart(s)), dist(p, segEnd(s)));
      }
    }
  }
  return md;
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
/** Offset a closed loop by d (positive = outward for a CCW loop;
 * the loop is normalised to CCW first, so the sign is
 * orientation-independent for the caller). Joins default to the
 * true parallel curve ("round": a convex corner gets an arc of
 * radius |d| — the path a tool centre traces). "miter" keeps the
 * sharp corner where the two offset lines meet — the join a
 * SOLID boundary takes (two wall planes meet at a miter, not a
 * round): the classifier's pocket-wall outline (V4.17) is the
 * mitered outward offset of the floor outline, and a round join
 * would round the pocket's plan corners by the fillet radius. */
function offsetLoop(loop: Loop, d: number, opts?: { join?: "round" | "miter" }): Seg[] | null {
  const pts = loopPoints(loop);
  const ccw = areaOf(pts) > 0;
  let segs = loop.segs;
  if (!ccw) segs = [...segs].reverse().map(segReverse);
  // Offset each segment; an arc whose offset radius vanishes is
  // dropped (its neighbours meet at a miter) — only an empty loop dies.
  const kept: { orig: Seg; off: Seg; idx: number }[] = [];
  for (let si = 0; si < segs.length; si++) {
    const o = offsetSeg(segs[si], d);
    if (o) kept.push({ orig: segs[si], off: o, idx: si });
  }
  if (!kept.length) { trace(`${d} empty after arc drops`); return null; }
  const out: Seg[] = [];
  const n = kept.length;
  for (let i = 0; i < n; i++) {
    const prev = kept[(i + n - 1) % n].off!, cur = kept[i].off!;
    const vertex = segEnd(kept[(i + n - 1) % n].orig);
    const joinTol = 2 * Math.abs(d) + 5;
    const cands = segIntersectCandidates(prev, cur)
      .filter((p) => onSeg(p, prev, joinTol) && onSeg(p, cur, joinTol));
    cands.sort((a, b) => dist(a, vertex) - dist(b, vertex));
    let join = cands[0];
    const adjacent = kept[i].idx === (kept[(i + n - 1) % n].idx + 1) % segs.length;
    // A round join is only valid if the arc stays clear of the rest
    // of the boundary ... (miter joins keep the sharp corner — see
    // the header comment — so this block is skipped for them).
    if (join && d > 0 && adjacent && opts?.join !== "miter") {
      // A round join is only valid if the arc stays clear of the rest
      // of the boundary: a convex corner shadowed by a nearby wall
      // (Kookabus P02 profile: the corner next to the 4 mm notch)
      // gouges with a round join, but the miter is clear — keep the
      // miter then. (The min-distance guard remains the backstop.)
      const pe = segEnd(prev), cs = segStart(cur);
      const v = vertex;
      const a0 = Math.atan2(pe.y - v.y, pe.x - v.x);
      const a1 = Math.atan2(cs.y - v.y, cs.x - v.x);
      const span = norm(a1 - a0) || TAU;
      const steps = Math.max(1, Math.ceil(span / (Math.PI / 36)));
      let gouges = false;
      for (let k = 0; k <= steps; k++) {
        const a = a0 + (span * k) / steps;
        const p = { x: v.x + Math.abs(d) * Math.cos(a), y: v.y + Math.abs(d) * Math.sin(a) };
        if (distToLoop(p, pts) < Math.abs(d) - 0.05) { gouges = true; break; }
      }
      if (!gouges) {
      // convex corner? (CCW loop: left turn at the vertex). Only at a
      // genuine sharp vertex: where an arc was dropped between the two
      // neighbours its offset radius went negative and the corner
      // becomes sharp, so the miter IS the join (a round arc around
      // the dropped arc's centre would gouge the corner).
      const inDir = segDirEnd(kept[(i + n - 1) % n].orig);
      const outDir = segDirStart(kept[i].orig);
      const cross = inDir.x * outDir.y - inDir.y * outDir.x;
      if (cross > 0 && dist(join, vertex) > Math.abs(d) + 0.01) join = undefined as unknown as Pt;
      }
    }
    if (join) {
      if (out.length) {
        const last = out[out.length - 1];
        if (last.kind === "line") last.p2 = join;
        else last.a1 = branchAngle(Math.atan2(join.y - last.c.y, join.x - last.c.x), last.a1);
      }
      if (cur.kind === "line") out.push({ kind: "line", p1: join, p2: cur.p2 });
      else out.push({ kind: "arc", c: cur.c, r: cur.r, a0: branchAngle(Math.atan2(join.y - cur.c.y, join.x - cur.c.x), cur.a0), a1: cur.a1, ccw: cur.ccw });
    } else {
      const pe = segEnd(prev), cs = segStart(cur);
      if (dist(pe, cs) > 1e-6) {
        const a0 = Math.atan2(pe.y - vertex.y, pe.x - vertex.x);
        const a1 = Math.atan2(cs.y - vertex.y, cs.x - vertex.x);
        out.push({ kind: "arc", c: vertex, r: Math.abs(d), a0, a1, ccw: true });
      }
      out.push(cur);
    }
  }
  // close: trim the last segment's end to the first segment's start
  // (the i=0 join set the first start but never trimmed the last end)
  const first = out[0], last = out[out.length - 1];
  const gap = dist(segEnd(last), segStart(first));
  if (gap > 0.01) {
    if (gap > 2 * Math.abs(d) + 1) { trace(`${d} closing gap ${fmtTrace(gap)}`); return null; }
    const p = segStart(first);
    if (last.kind === "line") last.p2 = p;
    else last.a1 = branchAngle(Math.atan2(p.y - last.c.y, p.x - last.c.x), last.a1);
  }
  // Fix arc sweep directions (see above) before the guards run.
  for (const o of out) {
    if (o.kind !== "arc") continue;
    const orig = kept.find((k) => k.orig.kind === "arc" && dist(k.orig.c, o.c) < 0.01 && Math.abs(Math.abs(o.r - k.orig.r) - Math.abs(d)) < 0.05);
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
  let trimmed = true;
  while (trimmed) {
    trimmed = false;
    for (let i = 0; i < out.length; i++) {
      const o = out[i];
      if (o.kind !== "arc") continue;
      const prev = out[(i + out.length - 1) % out.length];
      const next = out[(i + 1) % out.length];
      if (prev.kind !== "line" || next.kind !== "line") continue;
      for (const p of segIntersectCandidates(prev, next)) {
        if (onSeg(p, prev, 0.01) && onSeg(p, next, 0.01) && distToLoop(p, pts) >= Math.abs(d) - 0.05) {
          prev.p2 = p; next.p1 = p;
          out.splice(i, 1);
          trimmed = true;
          break;
        }
      }
      if (trimmed) break;
    }
  }
  if (Math.abs(areaOf(loopPoints({ segs: out }))) < 1e-6) { trace(`${d} zero area`); return null; }
  if (out.length > 1 && selfIntersects(out)) {
    trace(`${d} self-intersects`);
    if (TRACE) for (const o of out) console.error("    si", o.kind === "line" ? `L(${fmtTrace(o.p1.x)},${fmtTrace(o.p1.y)})->(${fmtTrace(o.p2.x)},${fmtTrace(o.p2.y)})` : `A c(${fmtTrace(o.c.x)},${fmtTrace(o.c.y)}) r${fmtTrace(o.r)} a0=${fmtTrace(o.a0)} a1=${fmtTrace(o.a1)} ccw=${o.ccw}`);
    return null;
  }
  // Parallel-curve guard: every point of a valid offset lies at
  // distance >= |d| from the original boundary (miter vertices lie
  // farther; round-join points lie exactly |d| from the vertex).
  // When the offset distance exceeds the local half-width the offset
  // lines cross and the joins build a spurious inverted loop whose
  // points sit closer than |d| to the wall — reject it here.
  for (const p of loopPoints({ segs: out })) {
    if (distToLoop(p, pts) < Math.abs(d) - 0.05) { trace(`${d} min-dist guard at (${fmtTrace(p.x)},${fmtTrace(p.y)}) dist=${fmtTrace(distToLoop(p, pts))}`); return null; }
    // an inward offset must stay inside the loop, an outward one
    // outside it: at a tooth where the strip is ~2|d| wide the
    // erosion pinches off and the miter lands on the wrong side.
    if (d < 0 ? !pointInLoop(p, pts) && distToLoop(p, pts) > 0.01 : pointInLoop(p, pts) && distToLoop(p, pts) > 0.01) { trace(`${d} side guard at (${fmtTrace(p.x)},${fmtTrace(p.y)})`); return null; }
  }
  return out;
}
function segsCross(a1: Pt, a2: Pt, b1: Pt, b2: Pt): boolean {
  const d = (p: Pt, q: Pt, r: Pt) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = d(b1, b2, a1), d2 = d(b1, b2, a2), d3 = d(a1, a2, b1), d4 = d(a1, a2, b2);
  return ((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0));
}
function selfIntersects(segs: Seg[]): boolean {
  const fp = loopPoints({ segs });
  for (let i = 0; i < fp.length; i++) {
    const a1 = fp[i], a2 = fp[(i + 1) % fp.length];
    for (let j = i + 2; j < fp.length; j++) {
      if (i === 0 && j === fp.length - 1) continue;
      if (segsCross(a1, a2, fp[j], fp[(j + 1) % fp.length])) return true;
    }
  }
  return false;
}

// Nesting: depth = number of other loops containing this loop's
// first point. Even depth = outer boundary, odd = island.
function nestingDepth(loops: Loop[], pts: Pt[][]): number[] {
  return loops.map((_, i) => {
    let depth = 0;
    for (let j = 0; j < loops.length; j++) {
      if (i === j) continue;
      if (pointInLoop(pts[i][0], pts[j])) depth++;
    }
    return depth;
  });
}

export {
  branchAngle,
  distToLoop,
  distToLoopExact,
  distToSeg,
  fmtTrace,
  lineLineIntersect,
  nestingDepth,
  offsetLoop,
  offsetSeg,
  onSeg,
  pointInLoop,
  segIntersectCandidates,
  segsCross,
  selfIntersects,
};
