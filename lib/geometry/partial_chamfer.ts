// geometry/partial_chamfer.ts — partial-arc / partial-
// edge chamfer span geometry (v428partialarcchamfer,
// pocket-rim inward arc v428pocketrimpartialarc),
// shared by the generator and both sim legs so the flown
// axis, the design surface, and the groove surface are
// one definition derived from the measured span record
// + plan tool — never from the moves.
//
// A partial span is the measured chamfered portion of an
// edge: a straight segment of the top contour (endpoints
// + outward normal) or a circular arc of a ring contour
// (centre/radii on the chamfer record, endpoint angles +
// sweep here). The V-bit axis flies offset outward from
// the span exactly as a full chamfer (axisOffset), but
// only over the span — never extended past the measured
// endpoints. Entry/exit feather: the tip depth at an
// axis point is capped by its distance to the top
// contour / tan(half-angle), so the cone disc at the top
// plane never overlaps the top face. At a convex flat
// termination that distance is the full axis offset all
// the way to the endpoint (exact); at a reflex step
// termination it shrinks toward the step corner and the
// chamfer feathers out over the last groove-reach of
// span, leaving a decomposed residual wedge instead of
// gouging the sharp remainder.

import type { Loop, Pt } from "./loops.ts";
import { distToLoopExact } from "./offset.ts";

export interface PartialChamferSpan {
  kind: "straight" | "arc";
  span_length_mm: number;
  endpoints_mm: [[number, number], [number, number]];
  /** Straight only: unit outward normal (away from the
   * part material, toward the wall/waste side). */
  normal_mm?: [number, number];
  /** Termination kind per endpoint, in endpoint order:
   * "step" | "flat" | "corner" | "pocket". */
  termination: [string, string];
  /** Arc only: endpoint angles + swept angle, degrees. */
  start_angle_deg?: number;
  end_angle_deg?: number;
  sweep_deg?: number;
  ccw?: boolean;
}

export interface PartialChamferGeom {
  widthMm: number;
  heightMm: number;
  tipMarginMm: number;
  /** V-bit included angle, degrees. */
  angleDeg: number;
  centreMm?: [number, number];
  contourRadiusMm?: number;
  wallRadiusMm?: number;
  /** Arc only: "outer" = axis outward from the contour
   * (wall radius outside it); "pocket" = pocket-rim arc,
   * axis inward from the opening (wall radius inside
   * it). Absent on a straight span. */
  ring?: "outer" | "pocket";
}

export function partialAxisOffsetMm(g: PartialChamferGeom): number {
  const tanHalf = Math.tan(((g.angleDeg / 2) * Math.PI) / 180);
  return g.tipMarginMm * tanHalf + Math.max(g.heightMm * tanHalf, g.widthMm);
}

/** Groove reach from the span contour: axis offset plus
 * the cone radius at the top plane. */
export function partialGrooveReachMm(g: PartialChamferGeom): number {
  const tanHalf = Math.tan(((g.angleDeg / 2) * Math.PI) / 180);
  return partialAxisOffsetMm(g) + (g.heightMm + g.tipMarginMm) * tanHalf;
}

/** Shortest span the entry/exit feather can fly: both
 * feather zones (one groove reach each) must fit with
 * full-depth span between them. Shorter is named
 * ambiguous/not-flown, never guessed. */
export function partialMinSpanMm(g: PartialChamferGeom): number {
  return 2 * partialGrooveReachMm(g);
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);

/** Structural validation of a stored partial-span record
 * against the chamfer geometry. Returns the span, or a
 * named reason it is hostile/inconsistent (the caller
 * refuses by name; sim treats it as no record). Contour
 * agreement (endpoints on the layer loop, normal
 * outward) is the generator's check — it owns the loop. */
export function validatePartialSpan(
  raw: unknown,
  g: PartialChamferGeom,
): { span: PartialChamferSpan } | { error: string } {
  if (!raw || typeof raw !== "object") return { error: "partial span record is not an object" };
  const o = raw as Record<string, unknown>;
  if (o.kind !== "straight" && o.kind !== "arc") {
    return { error: `partial span kind ${JSON.stringify(o.kind)} is not straight/arc` };
  }
  if (!finite(o.span_length_mm) || o.span_length_mm <= 0 || o.span_length_mm > 10000) {
    return { error: "partial span_length_mm is not a usable length" };
  }
  const eps = o.endpoints_mm;
  if (
    !Array.isArray(eps) || eps.length !== 2 ||
    !eps.every((e) => Array.isArray(e) && e.length === 2 && e.every(finite))
  ) {
    return { error: "partial endpoints_mm is not two finite points" };
  }
  const term = o.termination;
  if (
    !Array.isArray(term) || term.length !== 2 ||
    !term.every((t) => typeof t === "string" && t.length > 0 && t.length <= 32)
  ) {
    return { error: "partial termination is not two named kinds" };
  }
  const span: PartialChamferSpan = {
    kind: o.kind,
    span_length_mm: o.span_length_mm,
    endpoints_mm: [
      [eps[0][0] as number, eps[0][1] as number],
      [eps[1][0] as number, eps[1][1] as number],
    ],
    termination: [term[0] as string, term[1] as string],
  };
  const [e1, e2] = span.endpoints_mm;
  if (span.kind === "straight") {
    const n = o.normal_mm;
    if (!Array.isArray(n) || n.length !== 2 || !n.every(finite)) {
      return { error: "partial straight span carries no finite normal_mm" };
    }
    const nl = Math.hypot(n[0] as number, n[1] as number);
    if (Math.abs(nl - 1) > 0.01) return { error: "partial normal_mm is not a unit vector" };
    span.normal_mm = [n[0] as number, n[1] as number];
    const dx = e2[0] - e1[0];
    const dy = e2[1] - e1[1];
    const chord = Math.hypot(dx, dy);
    if (Math.abs(chord - span.span_length_mm) > 0.2) {
      return {
        error: `partial span_length_mm ${span.span_length_mm} does not match its endpoints (${chord.toFixed(2)} mm apart) — over-extended or stale span record`,
      };
    }
    if (chord > 0 && Math.abs((dx * span.normal_mm[0] + dy * span.normal_mm[1]) / chord) > 0.02) {
      return { error: "partial normal_mm is not perpendicular to the span" };
    }
  } else {
    if (!finite(o.start_angle_deg) || !finite(o.end_angle_deg) ||
        !finite(o.sweep_deg) || typeof o.ccw !== "boolean") {
      return { error: "partial arc span carries no usable start/end/sweep/ccw" };
    }
    if (o.sweep_deg <= 0 || o.sweep_deg >= 360) {
      return { error: `partial arc sweep ${o.sweep_deg} deg is not a partial arc` };
    }
    span.start_angle_deg = o.start_angle_deg;
    span.end_angle_deg = o.end_angle_deg;
    span.sweep_deg = o.sweep_deg;
    span.ccw = o.ccw;
    if (!g.centreMm || !finite(g.contourRadiusMm) || !(g.contourRadiusMm! > 0)) {
      return { error: "partial arc span has no ring centre/contour radius on the chamfer record" };
    }
    if (g.ring !== "outer" && g.ring !== "pocket") {
      return { error: "partial arc span carries no outer/pocket ring disposition on the chamfer record" };
    }
    if (!finite(g.wallRadiusMm) || !(g.wallRadiusMm! > 0) ||
        Math.abs(Math.abs(g.wallRadiusMm! - g.contourRadiusMm!) - g.widthMm) > 0.2 ||
        (g.ring === "pocket") !== (g.wallRadiusMm! < g.contourRadiusMm!)) {
      return {
        error: `partial arc ${g.ring} ring radii contour R${g.contourRadiusMm} / wall R${g.wallRadiusMm} do not bracket the ${g.widthMm} mm width on the ${g.ring === "pocket" ? "inside" : "outside"}`,
      };
    }
    const [cx, cy] = g.centreMm;
    for (const [i, e] of span.endpoints_mm.entries()) {
      const r = Math.hypot(e[0] - cx, e[1] - cy);
      if (Math.abs(r - g.contourRadiusMm!) > 0.2) {
        return { error: `partial arc endpoint ${i} is R${r.toFixed(2)} from the ring centre, not the contour R${g.contourRadiusMm}` };
      }
      const ang = ((Math.atan2(e[1] - cy, e[0] - cx) * 180) / Math.PI + 360) % 360;
      const want = i === 0 ? span.start_angle_deg! : span.end_angle_deg!;
      let dAng = Math.abs(ang - ((want % 360) + 360) % 360);
      if (dAng > 180) dAng = 360 - dAng;
      if (dAng > 1) {
        return { error: `partial arc endpoint ${i} angle ${ang.toFixed(1)} deg does not match the record ${want} deg` };
      }
    }
    const arcLen = g.contourRadiusMm! * ((span.sweep_deg! * Math.PI) / 180);
    if (Math.abs(arcLen - span.span_length_mm) > 0.5) {
      return {
        error: `partial span_length_mm ${span.span_length_mm} does not match the arc (${arcLen.toFixed(2)} mm) — over-extended or stale span record`,
      };
    }
    // Sweep direction must land start -> end.
    const dir = span.ccw ? 1 : -1;
    const landed = span.start_angle_deg! + dir * span.sweep_deg!;
    let dLand = Math.abs(((landed - span.end_angle_deg!) % 360 + 360) % 360);
    if (dLand > 180) dLand = 360 - dLand;
    if (dLand > 1) return { error: "partial arc start + sweep does not land on its end angle" };
  }
  const minSpan = partialMinSpanMm(g);
  if (span.span_length_mm < minSpan - 1e-9) {
    return {
      error: `partial span ${span.span_length_mm.toFixed(2)} mm is too short for V-bit entry/exit (feather zones need ${minSpan.toFixed(2)} mm)`,
    };
  }
  return { span };
}

/** Span-on-contour check: endpoints and interior span
 * points must lie on the layer contour loop (the inset
 * chamfer contour). An over-extended or wrongly-mirrored
 * span record leaves the contour into the sharp
 * remainder / opposite edge — its feathered groove
 * surface would otherwise excuse the uncut design band
 * as entry/exit residual, so the sim loader drops such
 * a record (chamfer_record_missing by name) exactly as
 * the generator refuses it
 * (chamfer_partial_span_mismatch). Returns the named
 * error or null. */
export function partialSpanContourError(
  span: PartialChamferSpan,
  g: PartialChamferGeom,
  contour: Loop,
): string | null {
  const pts: { x: number; y: number }[] = span.endpoints_mm.map(
    ([x, y]) => ({ x, y }),
  );
  if (span.kind === "straight") {
    const [e1, e2] = span.endpoints_mm;
    for (const f of [0.25, 0.5, 0.75]) {
      pts.push({
        x: e1[0] + (e2[0] - e1[0]) * f,
        y: e1[1] + (e2[1] - e1[1]) * f,
      });
    }
  } else if (g.centreMm && g.contourRadiusMm) {
    const [cx, cy] = g.centreMm;
    for (const f of [0.25, 0.5, 0.75]) {
      const ang = (span.start_angle_deg! +
        (span.ccw ? 1 : -1) * span.sweep_deg! * f) * (Math.PI / 180);
      pts.push({
        x: cx + g.contourRadiusMm * Math.cos(ang),
        y: cy + g.contourRadiusMm * Math.sin(ang),
      });
    }
  }
  for (const p of pts) {
    const d = distToLoopExact(p, contour);
    if (d > 0.2) {
      return `partial span point (${p.x.toFixed(2)},${p.y.toFixed(2)}) sits ${d.toFixed(2)} mm off the layer contour — over-extended or wrongly-mirrored span record`;
    }
  }
  return null;
}

/** Mirror a partial span through the flip datum
 * (v428bottompartialchamfer): endpoints map through
 * mp, the straight normal reflects across the flip
 * axis, arc endpoint angles reflect (vertical flip
 * theta -> 180-theta, horizontal theta -> -theta) and
 * the sweep direction inverts. The mirror is an
 * involution — the same helper maps a flipped-frame
 * span back to the side-A frame. Termination order
 * stays endpoint order. */
export function mirrorPartialChamferSpan(
  span: PartialChamferSpan,
  vertical: boolean,
  mp: (x: number, y: number) => [number, number],
): PartialChamferSpan {
  const norm360 = (a: number) => ((a % 360) + 360) % 360;
  const out: PartialChamferSpan = {
    ...span,
    endpoints_mm: [
      mp(span.endpoints_mm[0][0], span.endpoints_mm[0][1]),
      mp(span.endpoints_mm[1][0], span.endpoints_mm[1][1]),
    ],
    termination: [span.termination[0], span.termination[1]],
  };
  if (span.normal_mm) {
    const [nx, ny] = span.normal_mm;
    out.normal_mm = vertical
      ? [nx === 0 ? 0 : -nx, ny]
      : [nx, ny === 0 ? 0 : -ny];
  }
  if (span.kind === "arc") {
    const ang = (a: number) => norm360(vertical ? 180 - a : -a);
    out.start_angle_deg = ang(span.start_angle_deg ?? 0);
    out.end_angle_deg = ang(span.end_angle_deg ?? 0);
    out.ccw = !(span.ccw ?? true);
  }
  return out;
}

/** Angle (deg, [0,360)) of a point about the arc centre,
 * and whether it lies within the swept span (tolDeg
 * slack at both ends). */
export function partialArcAngleInSweep(
  span: PartialChamferSpan,
  angDeg: number,
  tolDeg = 0,
): boolean {
  const start = span.start_angle_deg ?? 0;
  const sweep = span.sweep_deg ?? 0;
  let rel = span.ccw ? angDeg - start : start - angDeg;
  rel = ((rel % 360) + 360) % 360;
  return rel <= sweep + tolDeg || rel >= 360 - tolDeg;
}

/** Axis points over exactly the measured span, tip Z
 * feathered by the contour-distance cap. Sampled fine
 * in the feather zones, coarser mid-span. */
export function partialAxisPoints(
  span: PartialChamferSpan,
  g: PartialChamferGeom,
  contour: Loop,
  zTopMm: number,
): { x: number; y: number; z: number }[] {
  const tanHalf = Math.tan(((g.angleDeg / 2) * Math.PI) / 180);
  const axisOffset = partialAxisOffsetMm(g);
  const fullDepth = g.heightMm + g.tipMarginMm;
  const reach = partialGrooveReachMm(g);
  const pts: Pt[] = [];
  if (span.kind === "straight") {
    const [e1, e2] = span.endpoints_mm;
    const [nx, ny] = span.normal_mm!;
    const L = span.span_length_mm;
    const ux = (e2[0] - e1[0]) / L;
    const uy = (e2[1] - e1[1]) / L;
    const ss = new Set<number>([0, L, L / 2]);
    const feather = Math.min(L / 2, reach + 0.5);
    for (let s = 0; s <= feather; s += 0.1) {
      ss.add(Math.min(s, L));
      ss.add(Math.max(L - s, 0));
    }
    for (let s = feather; s <= L - feather; s += 2) ss.add(s);
    for (const s of [...ss].sort((a, b) => a - b)) {
      pts.push({
        x: e1[0] + ux * s + nx * axisOffset,
        y: e1[1] + uy * s + ny * axisOffset,
      });
    }
  } else {
    const [cx, cy] = g.centreMm!;
    const ra = g.contourRadiusMm! +
      (g.ring === "pocket" ? -axisOffset : axisOffset);
    const sweep = span.sweep_deg!;
    const stepDeg = Math.max(0.25, Math.min(1, (0.75 / ra) * (180 / Math.PI)));
    const n = Math.max(2, Math.ceil(sweep / stepDeg));
    for (let i = 0; i <= n; i++) {
      const ang = (span.start_angle_deg! +
        (span.ccw ? 1 : -1) * (sweep * i) / n) * (Math.PI / 180);
      pts.push({ x: cx + ra * Math.cos(ang), y: cy + ra * Math.sin(ang) });
    }
  }
  return pts.map((p) => {
    const cap = distToLoopExact(p, contour) / tanHalf;
    const depth = Math.min(fullDepth, cap);
    return { x: p.x, y: p.y, z: zTopMm - depth };
  });
}

/** Design chamfer surface floor at a column, or null
 * outside the span band (sharp remainder / waste). */
export function partialDesignFloorMm(
  span: PartialChamferSpan,
  g: PartialChamferGeom,
  zTopMm: number,
  p: Pt,
): number | null {
  const tol = 0.02;
  if (span.kind === "straight") {
    const [e1, e2] = span.endpoints_mm;
    const [nx, ny] = span.normal_mm!;
    const L = span.span_length_mm;
    const ux = (e2[0] - e1[0]) / L;
    const uy = (e2[1] - e1[1]) / L;
    const t = (p.x - e1[0]) * ux + (p.y - e1[1]) * uy;
    const d = (p.x - e1[0]) * nx + (p.y - e1[1]) * ny;
    if (t < -tol || t > L + tol || d < -tol || d > g.widthMm + tol) return null;
    const dc = Math.max(0, Math.min(g.widthMm, d));
    return zTopMm - (dc * g.heightMm) / g.widthMm;
  }
  const [cx, cy] = g.centreMm!;
  const r = Math.hypot(p.x - cx, p.y - cy);
  const contourR = g.contourRadiusMm!;
  const pocket = g.ring === "pocket";
  const wallR = g.wallRadiusMm ??
    (pocket ? contourR - g.widthMm : contourR + g.widthMm);
  if (pocket ? (r < wallR - tol || r > contourR + tol)
             : (r < contourR - tol || r > wallR + tol)) return null;
  const ang = ((Math.atan2(p.y - cy, p.x - cx) * 180) / Math.PI + 360) % 360;
  const tolDeg = (tol / Math.max(r, 1)) * (180 / Math.PI);
  if (!partialArcAngleInSweep(span, ang, tolDeg)) {
    // Pocket-rim termination wedge: the modeled cone
    // surface widens toward the wall (bottom sweep >
    // opening sweep at a flat clip), so design material
    // stands beyond the opening sweep on the span side
    // of the terminating chord, out to the wall-arc
    // endpoint angle. The feathered groove legitimately
    // cuts that wedge; without it in the design surface
    // the cut reads as oopsie on the sharp remainder.
    if (!pocket) return null;
    const [e1, e2] = span.endpoints_mm;
    const chordX = e2[0] - e1[0];
    const chordY = e2[1] - e1[1];
    const chordLen = Math.hypot(chordX, chordY);
    if (!(chordLen > 0)) return null;
    const dChord = Math.abs(
      ((cx - e1[0]) * chordY - (cy - e1[1]) * chordX) / chordLen,
    );
    if (dChord >= wallR) return null;
    const extDeg = Math.abs(
      Math.acos(Math.min(1, dChord / contourR)) -
      Math.acos(Math.min(1, dChord / wallR)),
    ) * (180 / Math.PI);
    if (!partialArcAngleInSweep(span, ang, tolDeg + extDeg)) return null;
    const midAng = ((span.start_angle_deg ?? 0) +
      (span.ccw ? 1 : -1) * (span.sweep_deg ?? 0) / 2) * (Math.PI / 180);
    const midX = cx + contourR * Math.cos(midAng);
    const midY = cy + contourR * Math.sin(midAng);
    const sideP = chordX * (p.y - e1[1]) - chordY * (p.x - e1[0]);
    const sideMid = chordX * (midY - e1[1]) - chordY * (midX - e1[0]);
    if (sideP * sideMid < 0) return null;
  }
  const dc = Math.max(0, Math.min(g.widthMm,
    pocket ? contourR - r : r - contourR));
  return zTopMm - (dc * g.heightMm) / g.widthMm;
}

/** Axis-point spatial buckets for partialGrooveFloorMm,
 * keyed by the axisPts array identity (callers reuse one
 * array over a whole grid fill). Cell = reach, so the
 * 3x3 neighbourhood holds every point the exact scan
 * would not reject on |dx|/|dy| — the envelope minimum
 * is identical, only the scan is pruned (a 261 deg arc
 * carries ~262 axis points over ~1.4M grid columns). */
const grooveBuckets = new WeakMap<
  { x: number; y: number; z: number }[],
  { reach: number; cells: Map<string, { x: number; y: number; z: number }[]> }
>();

/** V-bit groove floor at a column: the cone envelope
 * over the feathered axis points, capped at the top
 * plane. Derived from the span record + tool, never
 * the moves. */
export function partialGrooveFloorMm(
  span: PartialChamferSpan,
  g: PartialChamferGeom,
  contour: Loop,
  zTopMm: number,
  p: Pt,
  axisPts?: { x: number; y: number; z: number }[],
): number {
  const tanHalf = Math.tan(((g.angleDeg / 2) * Math.PI) / 180);
  const pts = axisPts ?? partialAxisPoints(span, g, contour, zTopMm);
  const reach = partialGrooveReachMm(g) + 1;
  let best = zTopMm;
  const scan = (c: { x: number; y: number; z: number }) => {
    const dx = p.x - c.x;
    if (dx > reach || dx < -reach) return;
    const dy = p.y - c.y;
    if (dy > reach || dy < -reach) return;
    const fl = c.z + Math.hypot(dx, dy) / tanHalf;
    if (fl < best) best = fl;
  };
  if (axisPts && pts.length > 32) {
    let bucket = grooveBuckets.get(axisPts);
    if (!bucket || bucket.reach !== reach) {
      const cells = new Map<string, { x: number; y: number; z: number }[]>();
      for (const c of pts) {
        const key = `${Math.floor(c.x / reach)},${Math.floor(c.y / reach)}`;
        const cell = cells.get(key) ?? [];
        cell.push(c);
        cells.set(key, cell);
      }
      bucket = { reach, cells };
      grooveBuckets.set(axisPts, bucket);
    }
    const ci = Math.floor(p.x / reach);
    const cj = Math.floor(p.y / reach);
    for (let i = ci - 1; i <= ci + 1; i++) {
      for (let j = cj - 1; j <= cj + 1; j++) {
        for (const c of bucket.cells.get(`${i},${j}`) ?? []) scan(c);
      }
    }
    return best;
  }
  for (const c of pts) scan(c);
  return best;
}

/** Distance from a point to the span contour itself
 * (segment / arc), for neighbour/clamp reach checks:
 * only the span's groove can cut, not the sharp
 * remainder's outline. */
export function partialSpanDistanceMm(
  span: PartialChamferSpan,
  g: PartialChamferGeom,
  p: Pt,
): number {
  if (span.kind === "straight") {
    const [e1, e2] = span.endpoints_mm;
    const L = span.span_length_mm;
    const ux = (e2[0] - e1[0]) / L;
    const uy = (e2[1] - e1[1]) / L;
    const t = Math.max(0, Math.min(L, (p.x - e1[0]) * ux + (p.y - e1[1]) * uy));
    return Math.hypot(p.x - (e1[0] + ux * t), p.y - (e1[1] + uy * t));
  }
  const [cx, cy] = g.centreMm!;
  const r = Math.hypot(p.x - cx, p.y - cy);
  const ang = ((Math.atan2(p.y - cy, p.x - cx) * 180) / Math.PI + 360) % 360;
  if (partialArcAngleInSweep(span, ang)) return Math.abs(r - g.contourRadiusMm!);
  return Math.min(
    Math.hypot(p.x - span.endpoints_mm[0][0], p.y - span.endpoints_mm[0][1]),
    Math.hypot(p.x - span.endpoints_mm[1][0], p.y - span.endpoints_mm[1][1]),
  );
}
