// model/side_b.ts — side-B toolpaths shared geometry
// (v428sidebtoolpaths, F2c).
//
// F2a censuses bottom features (footprint/depth/area), F2b
// computes the flip datum (dowel pair + fence + mirrored
// frame). This module is the pure geometry both the plan
// synthesis (pipeline) and the generator (execution) read:
// the mirror transform, the rectangular-pocket proof, and
// the hostile collision checks (dowel / fence / through
// feature). No I/O, no recomputation of census or datum.
//
// Rectangularity: area == bbox area proves the floor fills
// its bbox (a planar face inside its bbox with the bbox's
// area is the rectangle, up to measure zero), so clearing
// the mirrored rectangle is exact and no outline is
// recorded (byte-identical to F2c). A non-rectangular
// floor (L shape, boss island, round recess, filleted
// corners) carries its outline polygon in the census
// (v428sidebnonrect, F2e); it flies only when the outline
// validates against the census footprint + floor area
// (validateBottomPocketOutline) — a missing or degenerate
// outline is named not-flown, never bbox-cut, never
// guessed.

import type {
  BottomFeature, BottomOutline, FlipSheetPlan, JobLayer,
} from "./job.ts";

export function round3(n: number): number {
  const r = Math.round(n * 1000) / 1000;
  return r === 0 ? 0 : r;
}

/** Mirror a sheet point through the flip frame. Exact:
 * x' = W - x (vertical) or y' = H - y (horizontal). */
export function mirrorPoint(
  sheet: FlipSheetPlan,
  x: number,
  y: number,
): [number, number] {
  if (sheet.sheet_mm === null) {
    throw new Error("mirrorPoint: sheet plan has no sheet size (refused plan)");
  }
  const [w, h] = sheet.sheet_mm;
  return sheet.frame.axis === "vertical"
    ? [round3(w - x), round3(y)]
    : [round3(x), round3(h - y)];
}

/** Mirror a footprint [x1,y1,x2,y2] into the side-B frame,
 * renormalised to min/max corners. */
export function mirrorFootprint(
  sheet: FlipSheetPlan,
  fp: [number, number, number, number],
): [number, number, number, number] {
  const [ax, ay] = mirrorPoint(sheet, fp[0], fp[1]);
  const [bx, by] = mirrorPoint(sheet, fp[2], fp[3]);
  return [
    Math.min(ax, bx),
    Math.min(ay, by),
    Math.max(ax, bx),
    Math.max(ay, by),
  ];
}

/** True when the census proves this bottom pocket's floor
 * is exactly its footprint rectangle (area == bbox area
 * within rounding). Drills are exact by centre/dia and
 * never pass through here. */
export function isRectangularBottomPocket(f: BottomFeature): boolean {
  if (f.type !== "pocket" || f.area_mm2 === undefined) return false;
  const [x1, y1, x2, y2] = f.footprint_mm;
  const bboxArea = Math.abs((x2 - x1) * (y2 - y1));
  if (!(bboxArea > 0)) return false;
  return Math.abs(f.area_mm2 - bboxArea) <= Math.max(0.01, bboxArea * 0.001);
}

/** A censused bottom feature that reaches the top face is
 * a through feature — cutting it on side B would
 * double-cut work side A already flies. */
export function isThroughBottomFeature(
  f: BottomFeature,
  thicknessMm: number,
): boolean {
  const start = f.start_depth_mm ?? 0;
  return (
    f.floor_z_mm >= thicknessMm - 0.001 ||
    start + f.depth_mm >= thicknessMm - 0.001
  );
}

/** The side-A layer that already cuts this census feature,
 * if any (v428sidebplanmissing): a pocket/drill layer on
 * the same part whose footprint + depth match the census
 * record is that layer's floor censused from below —
 * side A already cuts it, never again on side B. A
 * non-rectangular census floor sharing a side-A layer's
 * bbox+depth is that layer only when the areas also agree
 * (an L under a rect pocket's bbox is different work, not
 * a double-cut). Synthetic side-B layers never match
 * themselves. This is the one predicate plan synthesis,
 * the generator's plan-missing gate, and side-B sim all
 * read — the three copies it replaces disagreed on
 * whether the disposition existed. */
export function bottomFeatureAlreadyCutLayer(
  layers: readonly JobLayer[],
  part: string,
  f: BottomFeature,
): JobLayer | null {
  if (!Array.isArray(f.footprint_mm) || f.footprint_mm.length !== 4) {
    return null;
  }
  return (
    layers.find(
      (l) =>
        l.part === part &&
        l.side !== "bottom" &&
        (l.operation === "pocket" || l.operation === "drill") &&
        l.est?.bbox_mm != null &&
        l.est.bbox_mm.every(
          (v, i) => Math.abs(v - f.footprint_mm[i]!) <= 0.01,
        ) &&
        Math.abs(l.cut_depth - f.depth_mm) <= 0.01 &&
        (f.outline_mm === undefined ||
          typeof l.est.area_mm2 !== "number" ||
          Math.abs(l.est.area_mm2 - (f.area_mm2 ?? 0)) <=
            Math.max(1, (f.area_mm2 ?? 0) * 0.02)),
    ) ?? null
  );
}

export interface SideBCollision {
  kind: "dowel" | "fence";
  detail: string;
}

/** Hostile checks for one bottom feature in the side-B
 * frame: its mirrored footprint must clear every dowel
 * hole (the pin disc plus 0.5 mm — the side-B tool cutting
 * the footprint edge must never reach the pin) and must
 * not cross the fence datum edge or leave the sheet.
 * Returns the first collision, named, or null when clear. */
export function sideBFeatureCollision(
  sheet: FlipSheetPlan,
  f: BottomFeature,
): SideBCollision | null {
  if (sheet.sheet_mm === null) return null;
  const [w, h] = sheet.sheet_mm;
  const [x1, y1, x2, y2] = mirrorFootprint(sheet, f.footprint_mm);
  const fenceEdge = sheet.fence_datum.edge;
  const crossesFence =
    fenceEdge === "bottom" ? y1 < -0.001 : x1 < -0.001;
  if (crossesFence) {
    return {
      kind: "fence",
      detail:
        `mirrored footprint (${x1},${y1})..(${x2},${y2}) crosses the fence datum ` +
        `edge (${sheet.fence_datum.edge}, ${sheet.fence_datum.line}) — the feature ` +
        "would cut through the datum edge the sheet registers against",
    };
  }
  if (x1 < -0.001 || y1 < -0.001 || x2 > w + 0.001 || y2 > h + 0.001) {
    return {
      kind: "fence",
      detail:
        `mirrored footprint (${x1},${y1})..(${x2},${y2}) leaves the ${w}x${h} sheet — ` +
        "the feature has no stock under it in the flipped frame",
    };
  }
  for (const hole of sheet.registration_holes) {
    const dx = Math.max(x1 - hole.x_mm, 0, hole.x_mm - x2);
    const dy = Math.max(y1 - hole.y_mm, 0, hole.y_mm - y2);
    const dist = Math.hypot(dx, dy);
    const keepOut = hole.diameter_mm / 2 + 0.5;
    if (dist < keepOut) {
      return {
        kind: "dowel",
        detail:
          `mirrored footprint (${x1},${y1})..(${x2},${y2}) comes within ` +
          `${round3(dist)} mm of the D${hole.diameter_mm} registration hole at ` +
          `(${hole.x_mm}, ${hole.y_mm}) (keep-out ${keepOut} mm = pin radius + 0.5) — ` +
          "the side-B tool would cut into the dowel pin",
      };
    }
  }
  return null;
}

// ---- non-rectangular bottom pocket outline (F2e) ----

export type OutlinePt = [number, number];

/** Signed polygon area (shoelace; CCW positive). */
export function outlinePolygonArea(poly: OutlinePt[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i]!;
    const [x2, y2] = poly[(i + 1) % poly.length]!;
    a += x1 * y2 - x2 * y1;
  }
  return a / 2;
}

export function outlinePolygonPerimeter(poly: OutlinePt[]): number {
  let p = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i]!;
    const [x2, y2] = poly[(i + 1) % poly.length]!;
    p += Math.hypot(x2 - x1, y2 - y1);
  }
  return p;
}

/** Net floor area: outer minus island inners. */
export function bottomOutlineArea(outline: BottomOutline): number {
  return (
    Math.abs(outlinePolygonArea(outline.outer)) -
    outline.inners.reduce((s, p) => s + Math.abs(outlinePolygonArea(p)), 0)
  );
}

export function bottomOutlinePerimeter(outline: BottomOutline): number {
  return (
    outlinePolygonPerimeter(outline.outer) +
    outline.inners.reduce((s, p) => s + outlinePolygonPerimeter(p), 0)
  );
}

function distToSegment(
  px: number, py: number,
  ax: number, ay: number, bx: number, by: number,
): number {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Ray-cast point in polygon; boundary counts as inside
 * when within `boundaryTol` of an edge. */
export function pointInOutlinePolygon(
  x: number, y: number, poly: OutlinePt[], boundaryTol = 0,
): boolean {
  if (boundaryTol > 0) {
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
      if (distToSegment(x, y, a[0], a[1], b[0], b[1]) <= boundaryTol) return true;
    }
  }
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!, b = poly[j]!;
    if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) {
      inside = !inside;
    }
  }
  return inside;
}

/** Inside the floor region: inside outer, outside inners. */
export function pointInBottomOutline(
  x: number, y: number, outline: BottomOutline, boundaryTol = 0,
): boolean {
  if (!pointInOutlinePolygon(x, y, outline.outer, boundaryTol)) return false;
  return !outline.inners.some((p) => pointInOutlinePolygon(x, y, p, -boundaryTol));
}

/** Distance to the nearest outline edge (outer + inners). */
export function distToBottomOutline(
  x: number, y: number, outline: BottomOutline,
): number {
  let d = Infinity;
  for (const poly of [outline.outer, ...outline.inners]) {
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
      d = Math.min(d, distToSegment(x, y, a[0], a[1], b[0], b[1]));
    }
  }
  return d;
}

function segmentsCross(
  a: OutlinePt, b: OutlinePt, c: OutlinePt, d: OutlinePt,
): boolean {
  const orient = (p: OutlinePt, q: OutlinePt, r: OutlinePt) =>
    (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const o1 = orient(a, b, c), o2 = orient(a, b, d);
  const o3 = orient(c, d, a), o4 = orient(c, d, b);
  const eps = 1e-9;
  if (((o1 > eps && o2 < -eps) || (o1 < -eps && o2 > eps)) &&
      ((o3 > eps && o4 < -eps) || (o3 < -eps && o4 > eps))) return true;
  // Touching / collinear overlap between non-adjacent edges
  // is also degenerate (a pinched or doubled-back outline).
  const onSeg = (p: OutlinePt, q: OutlinePt, r: OutlinePt) =>
    Math.abs(orient(p, q, r)) <= 1e-7 &&
    r[0] >= Math.min(p[0], q[0]) - 1e-7 && r[0] <= Math.max(p[0], q[0]) + 1e-7 &&
    r[1] >= Math.min(p[1], q[1]) - 1e-7 && r[1] <= Math.max(p[1], q[1]) + 1e-7;
  return onSeg(a, b, c) || onSeg(a, b, d) || onSeg(c, d, a) || onSeg(c, d, b);
}

function polygonSelfIntersects(poly: OutlinePt[]): boolean {
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i]!, b = poly[(i + 1) % n]!;
    for (let j = i + 1; j < n; j++) {
      if (j === i + 1 || (i === 0 && j === n - 1)) continue; // adjacent
      const c = poly[j]!, d = poly[(j + 1) % n]!;
      if (segmentsCross(a, b, c, d)) return true;
    }
  }
  return false;
}

function polygonsCross(p: OutlinePt[], q: OutlinePt[]): boolean {
  for (let i = 0; i < p.length; i++) {
    const a = p[i]!, b = p[(i + 1) % p.length]!;
    for (let j = 0; j < q.length; j++) {
      const c = q[j]!, d = q[(j + 1) % q.length]!;
      if (segmentsCross(a, b, c, d)) return true;
    }
  }
  return false;
}

function normalizePolygon(raw: unknown): OutlinePt[] | null {
  if (!Array.isArray(raw) || raw.length < 3 || raw.length > 8192) return null;
  const pts: OutlinePt[] = [];
  for (const p of raw) {
    if (!Array.isArray(p) || p.length !== 2) return null;
    const [x, y] = p as unknown[];
    if (typeof x !== "number" || typeof y !== "number" ||
        !Number.isFinite(x) || !Number.isFinite(y) ||
        Math.abs(x) > 1e6 || Math.abs(y) > 1e6) return null;
    const prev = pts[pts.length - 1];
    if (!prev || Math.hypot(x - prev[0], y - prev[1]) > 1e-9) {
      pts.push([x, y]);
    }
  }
  if (pts.length > 1) {
    const first = pts[0]!, last = pts[pts.length - 1]!;
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= 1e-9) pts.pop();
  }
  return pts.length >= 3 ? pts : null;
}

export interface ValidatedBottomOutline {
  outline: BottomOutline;
  area_mm2: number;
  perimeter_mm: number;
  /** Twice the largest inscribed-circle radius (grid
   * sampled): the narrowest leg / frame width a pocket
   * tool must fit — the bbox min dimension overstates it
   * for an L leg or a boss frame. */
  min_width_mm: number;
  /** Narrowest passage around an island inner (inner to
   * outer wall, inner to inner): the largest tool disc
   * that can clear the floor without gouging an island.
   * The inscribed width overstates it whenever a rib /
   * boss stands near a wall (kookabus cavity EM9.53,
   * island_too_small, rib destroyed). Null: no inners. */
  island_clearance_mm: number | null;
}

function polygonDistance(p: OutlinePt[], q: OutlinePt[]): number {
  let d = Infinity;
  for (let i = 0; i < p.length; i++) {
    const a = p[i]!, b = p[(i + 1) % p.length]!;
    for (let j = 0; j < q.length; j++) {
      const c = q[j]!, e = q[(j + 1) % q.length]!;
      d = Math.min(
        d,
        distToSegment(a[0], a[1], c[0], c[1], e[0], e[1]),
        distToSegment(b[0], b[1], c[0], c[1], e[0], e[1]),
        distToSegment(c[0], c[1], a[0], a[1], b[0], b[1]),
        distToSegment(e[0], e[1], a[0], a[1], b[0], b[1]),
      );
    }
  }
  return d;
}

function islandClearance(outline: BottomOutline): number | null {
  if (!outline.inners.length) return null;
  let d = Infinity;
  for (let i = 0; i < outline.inners.length; i++) {
    d = Math.min(d, polygonDistance(outline.inners[i]!, outline.outer));
    for (let j = i + 1; j < outline.inners.length; j++) {
      d = Math.min(d, polygonDistance(outline.inners[i]!, outline.inners[j]!));
    }
  }
  return round3(d);
}

function inscribedWidth(outline: BottomOutline, fp: [number, number, number, number]): number {
  const [x1, y1, x2, y2] = fp;
  const w = Math.abs(x2 - x1), h = Math.abs(y2 - y1);
  // Bounded grid (~20k probes): step from the bbox, never
  // finer than 0.25 mm — tool choice needs ~0.5 mm truth.
  const step = Math.max(0.25, Math.sqrt((w * h) / 20000), Math.min(w, h) / 80);
  let best = 0;
  for (let x = x1 + step / 2; x < x2; x += step) {
    for (let y = y1 + step / 2; y < y2; y += step) {
      if (!pointInBottomOutline(x, y, outline)) continue;
      best = Math.max(best, distToBottomOutline(x, y, outline));
    }
  }
  return round3(2 * best);
}

/** Validate a non-rectangular bottom pocket's outline
 * against its census record. Returns the normalized
 * outline + measured area/perimeter/min-width, or the
 * degenerate reason by name. The outline must be simple
 * polygons, inners inside the outer, its bbox the census
 * footprint, and its net area the census floor area
 * (sampled arcs under-read a circle by <0.2% at the
 * classifier's sampling; 2% is the proof bound, far
 * inside any bbox-cut discrepancy). */
export function validateBottomPocketOutline(
  f: BottomFeature,
): ValidatedBottomOutline | { error: string } {
  const raw = f.outline_mm as BottomOutline | undefined;
  if (!raw || typeof raw !== "object") {
    return {
      error:
        "the census carries no floor outline (legacy census or " +
        "unrecorded shape), so the floor shape cannot be proved",
    };
  }
  const outer = normalizePolygon(raw.outer);
  if (!outer) return { error: "degenerate outline: outer polygon is missing, non-finite, or has fewer than 3 distinct vertices" };
  if (!Array.isArray(raw.inners) || raw.inners.length > 256) {
    return { error: "degenerate outline: inners is not a bounded array" };
  }
  const inners: OutlinePt[][] = [];
  for (const innerRaw of raw.inners) {
    const inner = normalizePolygon(innerRaw);
    if (!inner) return { error: "degenerate outline: an island inner polygon is missing, non-finite, or has fewer than 3 distinct vertices" };
    inners.push(inner);
  }
  const outline: BottomOutline = { outer, inners };
  if (polygonSelfIntersects(outer)) {
    return { error: "degenerate outline: outer polygon self-intersects (bowtie/pinched)" };
  }
  for (const inner of inners) {
    if (polygonSelfIntersects(inner)) {
      return { error: "degenerate outline: an island inner polygon self-intersects" };
    }
    if (polygonsCross(outer, inner) ||
        !inner.every(([x, y]) => pointInOutlinePolygon(x, y, outer, 1e-6))) {
      return { error: "degenerate outline: an island inner polygon is not inside the outer polygon" };
    }
  }
  for (let i = 0; i < inners.length; i++) {
    for (let j = i + 1; j < inners.length; j++) {
      const a = inners[i]!, b = inners[j]!;
      if (polygonsCross(a, b) ||
          a.some(([x, y]) => pointInOutlinePolygon(x, y, b)) ||
          b.some(([x, y]) => pointInOutlinePolygon(x, y, a))) {
        return { error: "degenerate outline: island inner polygons overlap" };
      }
    }
  }
  const xs = outer.map((p) => p[0]), ys = outer.map((p) => p[1]);
  const bbox: [number, number, number, number] = [
    Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys),
  ];
  const fp = f.footprint_mm;
  if (!Array.isArray(fp) || fp.length !== 4 || fp.some((v) => !Number.isFinite(v))) {
    return { error: "degenerate outline: census footprint is not finite" };
  }
  if (bbox.some((v, i) => Math.abs(v - fp[i]!) > 0.05)) {
    return {
      error:
        `degenerate outline: outline bbox (${bbox.map(round3).join(",")}) ` +
        `disagrees with the census footprint (${fp.join(",")})`,
    };
  }
  const area = bottomOutlineArea(outline);
  if (!(area > 0.01)) {
    return { error: "degenerate outline: net floor area is not positive" };
  }
  if (f.area_mm2 !== undefined &&
      Math.abs(area - f.area_mm2) > Math.max(1, f.area_mm2 * 0.02)) {
    return {
      error:
        `degenerate outline: outline area ${round3(area)} mm2 disagrees ` +
        `with the census floor area ${f.area_mm2} mm2`,
    };
  }
  return {
    outline,
    area_mm2: round3(area),
    perimeter_mm: round3(bottomOutlinePerimeter(outline)),
    min_width_mm: inscribedWidth(outline, fp),
    island_clearance_mm: islandClearance(outline),
  };
}

/** True when this bottom pocket flies on side B: proven
 * rectangle, or non-rectangular with a validated outline. */
export function bottomPocketFlown(f: BottomFeature): boolean {
  return (
    f.type === "pocket" &&
    (isRectangularBottomPocket(f) ||
      !("error" in validateBottomPocketOutline(f)))
  );
}

/** Mirror an outline through the flip frame (vertex order
 * preserved; orientation flips with the mirror — loop
 * builders renormalize). */
export function mirrorBottomOutline(
  sheet: FlipSheetPlan, outline: BottomOutline,
): BottomOutline {
  const map = (poly: OutlinePt[]): OutlinePt[] =>
    poly.map(([x, y]) => mirrorPoint(sheet, x, y));
  return { outer: map(outline.outer), inners: outline.inners.map(map) };
}

/** Outline polygons as closed line loops for buildPocket /
 * check-B overlay (structurally geometry Loop): outer CCW,
 * island inners CW, whatever the mirror did to winding. */
export function bottomOutlineLoops(
  layer: string, outline: BottomOutline,
): { layer: string; closed: true; segs: { kind: "line"; p1: { x: number; y: number }; p2: { x: number; y: number } }[] }[] {
  const loop = (poly: OutlinePt[], ccw: boolean) => {
    const pts = (outlinePolygonArea(poly) > 0) === ccw ? poly : [...poly].reverse();
    return {
      layer,
      closed: true as const,
      segs: pts.map(([x, y], i) => {
        const [nx, ny] = pts[(i + 1) % pts.length]!;
        return {
          kind: "line" as const,
          p1: { x, y },
          p2: { x: nx, y: ny },
        };
      }),
    };
  };
  return [loop(outline.outer, true), ...outline.inners.map((p) => loop(p, false))];
}

/** Cavity residual area estimate (v428em1cavityrest): the
 * floor area a bulk disc of bulkDiaMm cannot cover —
 * dilation(erosion(R), R) complement inside the outline,
 * on a bounded grid (~120k cells, step 0.2-0.5 mm).
 * Erosion threshold R-0.75*step and dilation R+0.5*step
 * keep thin centreline channels (a 3.2 mm moat flown by
 * EM3.17) from vanishing between grid points; the
 * estimate ranks bulk candidates and prices the rest
 * pass with a contour floor — flown residual is the
 * generator's exact disc-coverage keep test, never this
 * grid. Field cached per outline object (the validated
 * outline is shared across candidate plans). */
interface CavityField {
  step: number;
  nx: number;
  ny: number;
  inside: Uint8Array;
  dist: Float32Array;
}
const cavityFields = new WeakMap<BottomOutline, CavityField>();

function cavityField(
  outline: BottomOutline,
  fp: [number, number, number, number],
): CavityField {
  const hit = cavityFields.get(outline);
  if (hit) return hit;
  const [x1, y1, x2, y2] = fp;
  const w = Math.abs(x2 - x1), h = Math.abs(y2 - y1);
  const step = Math.max(0.2, Math.min(0.5, Math.sqrt((w * h) / 120000)));
  const nx = Math.max(1, Math.ceil(w / step));
  const ny = Math.max(1, Math.ceil(h / step));
  const inside = new Uint8Array(nx * ny);
  const polys = [outline.outer, ...outline.inners];
  // Scanline fill: parity spans across outer+inners
  // (inners disjoint and inside the outer — validated).
  for (let j = 0; j < ny; j++) {
    const yc = y1 + (j + 0.5) * step;
    const xs: number[] = [];
    for (const poly of polys) {
      for (let i = 0; i < poly.length; i++) {
        const [ax, ay] = poly[i]!;
        const [bx, by] = poly[(i + 1) % poly.length]!;
        if ((ay <= yc && yc < by) || (by <= yc && yc < ay)) {
          xs.push(ax + ((bx - ax) * (yc - ay)) / (by - ay));
        }
      }
    }
    xs.sort((a, b) => a - b);
    for (let s = 0; s + 1 < xs.length; s += 2) {
      const i0 = Math.max(0, Math.ceil((xs[s]! - x1) / step - 0.5));
      const i1 = Math.min(nx - 1, Math.floor((xs[s + 1]! - x1) / step - 0.5));
      for (let i = i0; i <= i1; i++) inside[j * nx + i] = 1;
    }
  }
  // Distance to boundary, capped at 8 mm (largest bulk
  // radius + tolerance), via segment buckets.
  const CAP = 8;
  const cell = CAP;
  const buckets = new Map<string, [number, number, number, number][]>();
  for (const poly of polys) {
    for (let i = 0; i < poly.length; i++) {
      const [ax, ay] = poly[i]!;
      const [bx, by] = poly[(i + 1) % poly.length]!;
      const seg: [number, number, number, number] = [ax, ay, bx, by];
      const cx0 = Math.floor((Math.min(ax, bx) - CAP - x1) / cell);
      const cx1 = Math.floor((Math.max(ax, bx) + CAP - x1) / cell);
      const cy0 = Math.floor((Math.min(ay, by) - CAP - y1) / cell);
      const cy1 = Math.floor((Math.max(ay, by) + CAP - y1) / cell);
      for (let cx = cx0; cx <= cx1; cx++) {
        for (let cy = cy0; cy <= cy1; cy++) {
          const k = `${cx},${cy}`;
          let arr = buckets.get(k);
          if (!arr) buckets.set(k, (arr = []));
          arr.push(seg);
        }
      }
    }
  }
  const dist = new Float32Array(nx * ny).fill(CAP);
  for (let j = 0; j < ny; j++) {
    const yc = y1 + (j + 0.5) * step;
    for (let i = 0; i < nx; i++) {
      if (!inside[j * nx + i]) continue;
      const xc = x1 + (i + 0.5) * step;
      const cand = buckets.get(
        `${Math.floor((xc - x1) / cell)},${Math.floor((yc - y1) / cell)}`,
      ) ?? [];
      let d2 = CAP * CAP;
      for (const [ax, ay, bx, by] of cand) {
        // Bbox precheck against the current best.
        const d = Math.sqrt(d2);
        if (xc < Math.min(ax, bx) - d || xc > Math.max(ax, bx) + d ||
            yc < Math.min(ay, by) - d || yc > Math.max(ay, by) + d) continue;
        const dx = bx - ax, dy = by - ay;
        const l2 = dx * dx + dy * dy;
        const t = l2 > 0
          ? Math.max(0, Math.min(1, ((xc - ax) * dx + (yc - ay) * dy) / l2))
          : 0;
        const ex = xc - (ax + t * dx), ey = yc - (ay + t * dy);
        d2 = Math.min(d2, ex * ex + ey * ey);
        if (d2 <= 0) break;
      }
      dist[j * nx + i] = Math.sqrt(d2);
    }
  }
  const field = { step, nx, ny, inside, dist };
  cavityFields.set(outline, field);
  return field;
}

export function cavityResidualAreaMm2(
  outline: BottomOutline,
  fp: [number, number, number, number],
  bulkDiaMm: number,
): number {
  const { step, nx, ny, inside, dist } = cavityField(outline, fp);
  const R = bulkDiaMm / 2;
  const dt = new Float32Array(nx * ny).fill(1e9);
  for (let k = 0; k < nx * ny; k++) {
    if (inside[k] && dist[k]! >= R - 0.75 * step) dt[k] = 0;
  }
  // Two-pass chamfer distance transform (forward mask,
  // then backward mask — exact for the chamfer metric).
  const diag = 1.4142 * step;
  for (let j = 0; j < ny; j++) {
    const row = j * nx;
    for (let i = 0; i < nx; i++) {
      const k = row + i;
      let m = dt[k]!;
      if (i > 0) m = Math.min(m, dt[k - 1]! + step);
      if (j > 0) {
        m = Math.min(m, dt[k - nx]! + step);
        if (i > 0) m = Math.min(m, dt[k - nx - 1]! + diag);
        if (i + 1 < nx) m = Math.min(m, dt[k - nx + 1]! + diag);
      }
      dt[k] = m;
    }
  }
  for (let j = ny - 1; j >= 0; j--) {
    const row = j * nx;
    for (let i = nx - 1; i >= 0; i--) {
      const k = row + i;
      let m = dt[k]!;
      if (i + 1 < nx) m = Math.min(m, dt[k + 1]! + step);
      if (j + 1 < ny) {
        m = Math.min(m, dt[k + nx]! + step);
        if (i + 1 < nx) m = Math.min(m, dt[k + nx + 1]! + diag);
        if (i > 0) m = Math.min(m, dt[k + nx - 1]! + diag);
      }
      dt[k] = m;
    }
  }
  let resid = 0;
  for (let k = 0; k < nx * ny; k++) {
    if (inside[k] && dt[k]! > R + 0.5 * step) resid++;
  }
  return Math.round(resid * step * step * 10) / 10;
}
