// geometry/partial_roundover.ts — partial internal
// roundover span geometry (v428partialinternalroundover),
// shared by classifier, generator, geometry plausibility
// and both sim legs so the flown axis, the design arc
// and the groove envelope are one definition derived
// from the measured span record + plan tool — never
// from the moves.
//
// A partial span is the measured filleted portion of a
// pocket-top / hole-edge ring: a straight segment of
// the opening contour (endpoints + inward normal, the
// direction passes offset into the pocket/hole air) or
// a circular arc of the opening ring (centre, contour
// radius = opening, wall radius = contour - R,
// endpoint angles + sweep). Ball passes fly the usual
// arc-centre locus offset inward from the opening, but
// only over the span — never extended past the measured
// endpoints. Entry/exit feather: a straight axis
// segment is shortened by each pass offset at both
// ends (miter-like, exactly as a full ring's corner
// locus), so the ball never dips into the sharp
// remainder past a termination; the corner/step
// residual is decomposed in sim extra/envelope. An arc
// axis flies to the endpoint angles: the ball centre
// locus is tangent to the wall circle everywhere, so
// the sphere past a flat radial termination stays in
// the pocket/hole air. A span too short for both
// feather zones (2*(R+rb)) is named not flown, never
// guessed.

import type { Loop, Pt } from "./loops.ts";
import { distToLoopExact } from "./offset.ts";

export interface PartialRoundoverSpan {
  kind: "straight" | "arc";
  span_length_mm: number;
  endpoints_mm: [[number, number], [number, number]];
  /** Straight only: unit inward normal (from the
   * opening contour toward the wall / pocket air). */
  normal_mm?: [number, number];
  /** Termination kind per endpoint, in endpoint order:
   * "corner" | "step" | "flat". */
  termination: [string, string];
  /** Arc only: ring centre + opening/wall radii. */
  centre_mm?: [number, number];
  contour_radius_mm?: number;
  wall_radius_mm?: number;
  /** Arc only: endpoint angles + swept angle, degrees. */
  start_angle_deg?: number;
  end_angle_deg?: number;
  sweep_deg?: number;
  ccw?: boolean;
}

export interface PartialRoundoverGeom {
  radiusMm: number;
  ballDiaMm: number;
}

/** Shortest span the entry/exit feather can fly: both
 * feather zones (one max centre offset R+rb each) must
 * fit inside the span. */
export function partialRoundoverMinSpanMm(g: PartialRoundoverGeom): number {
  return 2 * (g.radiusMm + g.ballDiaMm / 2);
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);

/** Structural validation of a stored partial-span record
 * against the roundover geometry. Returns the span, or
 * a named reason it is hostile/inconsistent (generator
 * refuses by name; sim geometry drops the record so it
 * fails roundover_record_missing). Contour agreement
 * is partialRoundoverContourError — it owns the loop. */
export function validatePartialRoundoverSpan(
  raw: unknown,
  g: PartialRoundoverGeom,
): { span: PartialRoundoverSpan } | { error: string } {
  if (!raw || typeof raw !== "object") {
    return { error: "partial roundover span record is not an object" };
  }
  const o = raw as Record<string, unknown>;
  if (o.kind !== "straight" && o.kind !== "arc") {
    return { error: `partial roundover span kind ${JSON.stringify(o.kind)} is not straight/arc` };
  }
  if (!finite(o.span_length_mm) || o.span_length_mm <= 0 || o.span_length_mm > 10000) {
    return { error: "partial roundover span_length_mm is not a usable length" };
  }
  const eps = o.endpoints_mm;
  if (
    !Array.isArray(eps) || eps.length !== 2 ||
    !eps.every((e) => Array.isArray(e) && e.length === 2 && e.every(finite))
  ) {
    return { error: "partial roundover endpoints_mm is not two finite points" };
  }
  const term = o.termination;
  if (
    !Array.isArray(term) || term.length !== 2 ||
    !term.every((t) => t === "corner" || t === "step" || t === "flat")
  ) {
    return { error: "partial roundover termination is not two corner/step/flat kinds (ledge/blend/draft terminations are never flown)" };
  }
  const span: PartialRoundoverSpan = {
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
      return { error: "partial roundover straight span carries no finite normal_mm" };
    }
    const nl = Math.hypot(n[0] as number, n[1] as number);
    if (Math.abs(nl - 1) > 0.01) {
      return { error: "partial roundover normal_mm is not a unit vector" };
    }
    span.normal_mm = [n[0] as number, n[1] as number];
    const dx = e2[0] - e1[0];
    const dy = e2[1] - e1[1];
    const chord = Math.hypot(dx, dy);
    if (Math.abs(chord - span.span_length_mm) > 0.2) {
      return {
        error: `partial roundover span_length_mm ${span.span_length_mm} does not match its endpoints (${chord.toFixed(2)} mm apart) — over-extended or stale span record`,
      };
    }
    if (chord > 0 && Math.abs((dx * span.normal_mm[0] + dy * span.normal_mm[1]) / chord) > 0.02) {
      return { error: "partial roundover normal_mm is not perpendicular to the span" };
    }
  } else {
    if (!finite(o.start_angle_deg) || !finite(o.end_angle_deg) ||
        !finite(o.sweep_deg) || typeof o.ccw !== "boolean") {
      return { error: "partial roundover arc span carries no usable start/end/sweep/ccw" };
    }
    if (o.sweep_deg <= 0 || o.sweep_deg >= 360) {
      return { error: `partial roundover arc sweep ${o.sweep_deg} deg is not a partial arc` };
    }
    const centre = o.centre_mm;
    if (!Array.isArray(centre) || centre.length !== 2 || !centre.every(finite) ||
        !finite(o.contour_radius_mm) || !(o.contour_radius_mm > 0) ||
        !finite(o.wall_radius_mm) || !(o.wall_radius_mm > 0)) {
      return { error: "partial roundover arc span carries no usable centre/contour/wall radii" };
    }
    if (Math.abs((o.contour_radius_mm - o.wall_radius_mm) - g.radiusMm) > 0.2) {
      return {
        error: `partial roundover arc radii contour R${o.contour_radius_mm} / wall R${o.wall_radius_mm} do not bracket the measured R${g.radiusMm} mm — wrong-R span record`,
      };
    }
    span.centre_mm = [centre[0] as number, centre[1] as number];
    span.contour_radius_mm = o.contour_radius_mm;
    span.wall_radius_mm = o.wall_radius_mm;
    span.start_angle_deg = o.start_angle_deg;
    span.end_angle_deg = o.end_angle_deg;
    span.sweep_deg = o.sweep_deg;
    span.ccw = o.ccw;
    const [cx, cy] = span.centre_mm;
    for (const [i, e] of span.endpoints_mm.entries()) {
      const r = Math.hypot(e[0] - cx, e[1] - cy);
      if (Math.abs(r - span.contour_radius_mm) > 0.2) {
        return { error: `partial roundover arc endpoint ${i} is R${r.toFixed(2)} from the ring centre, not the contour R${span.contour_radius_mm}` };
      }
      const ang = ((Math.atan2(e[1] - cy, e[0] - cx) * 180) / Math.PI + 360) % 360;
      const want = i === 0 ? span.start_angle_deg : span.end_angle_deg;
      let dAng = Math.abs(ang - ((want % 360) + 360) % 360);
      if (dAng > 180) dAng = 360 - dAng;
      if (dAng > 1) {
        return { error: `partial roundover arc endpoint ${i} angle ${ang.toFixed(1)} deg does not match the record ${want} deg` };
      }
    }
    const arcLen = span.contour_radius_mm * ((span.sweep_deg * Math.PI) / 180);
    if (Math.abs(arcLen - span.span_length_mm) > 0.5) {
      return {
        error: `partial roundover span_length_mm ${span.span_length_mm} does not match the arc (${arcLen.toFixed(2)} mm) — over-extended or stale span record`,
      };
    }
    const dir = span.ccw ? 1 : -1;
    const landed = span.start_angle_deg + dir * span.sweep_deg;
    let dLand = Math.abs(((landed - span.end_angle_deg) % 360 + 360) % 360);
    if (dLand > 180) dLand = 360 - dLand;
    if (dLand > 1) {
      return { error: "partial roundover arc start + sweep does not land on its end angle" };
    }
  }
  const minSpan = partialRoundoverMinSpanMm(g);
  if (span.span_length_mm < minSpan - 1e-9) {
    return {
      error: `partial roundover span ${span.span_length_mm.toFixed(2)} mm is too short for ball entry/exit feather (feather zones need ${minSpan.toFixed(2)} mm)`,
    };
  }
  return { span };
}

/** Span-on-contour check: endpoints and interior span
 * points must lie on the layer opening contour. An
 * over-extended span leaves the contour into the sharp
 * remainder — its design/envelope band would otherwise
 * excuse cutting the sharp edge. Returns the named
 * error or null. */
export function partialRoundoverContourError(
  span: PartialRoundoverSpan,
  contour: Loop,
): string | null {
  const pts: Pt[] = span.endpoints_mm.map(([x, y]) => ({ x, y }));
  if (span.kind === "straight") {
    const [e1, e2] = span.endpoints_mm;
    for (const f of [0.25, 0.5, 0.75]) {
      pts.push({
        x: e1[0] + (e2[0] - e1[0]) * f,
        y: e1[1] + (e2[1] - e1[1]) * f,
      });
    }
  } else if (span.centre_mm && span.contour_radius_mm) {
    const [cx, cy] = span.centre_mm;
    for (const f of [0.25, 0.5, 0.75]) {
      const ang = (span.start_angle_deg! +
        (span.ccw ? 1 : -1) * span.sweep_deg! * f) * (Math.PI / 180);
      pts.push({
        x: cx + span.contour_radius_mm * Math.cos(ang),
        y: cy + span.contour_radius_mm * Math.sin(ang),
      });
    }
  }
  for (const p of pts) {
    const d = distToLoopExact(p, contour);
    if (d > 0.2) {
      return `partial roundover span point (${p.x.toFixed(2)},${p.y.toFixed(2)}) sits ${d.toFixed(2)} mm off the opening contour — over-extended span record`;
    }
  }
  return null;
}

/** Angle (deg, [0,360)) within the swept arc span. */
export function partialRoundoverArcInSweep(
  span: PartialRoundoverSpan,
  angDeg: number,
  tolDeg = 0,
): boolean {
  const start = span.start_angle_deg ?? 0;
  const sweep = span.sweep_deg ?? 0;
  let rel = span.ccw ? angDeg - start : start - angDeg;
  rel = ((rel % 360) + 360) % 360;
  return rel <= sweep + tolDeg || rel >= 360 - tolDeg;
}

/** Distance from a point to the span curve itself
 * (finite segment / arc on the opening contour): the
 * design-arc coordinate s for sim fill/void and the
 * neighbour/clamp groove-reach coordinate. Columns
 * past a termination measure to the endpoint, so the
 * feather groove band is a capsule around the span,
 * never the whole ring. */
export function partialRoundoverSpanDistanceMm(
  span: PartialRoundoverSpan,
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
  const [cx, cy] = span.centre_mm!;
  const r = Math.hypot(p.x - cx, p.y - cy);
  const ang = ((Math.atan2(p.y - cy, p.x - cx) * 180) / Math.PI + 360) % 360;
  if (partialRoundoverArcInSweep(span, ang)) {
    return Math.abs(r - span.contour_radius_mm!);
  }
  return Math.min(
    Math.hypot(p.x - span.endpoints_mm[0][0], p.y - span.endpoints_mm[0][1]),
    Math.hypot(p.x - span.endpoints_mm[1][0], p.y - span.endpoints_mm[1][1]),
  );
}

/** Ball-centre axis points for one pass at centre
 * offset `offsetMm` inward from the opening span
 * (offset = (R+rb) sin(phi)), tip Z supplied by the
 * caller. Straight: segment shortened by the offset at
 * both ends (feather). Arc: axis arc at contour
 * radius - offset, endpoint angles exact, sampled so
 * chord sagitta stays small. */
export function partialRoundoverAxisPoints(
  span: PartialRoundoverSpan,
  offsetMm: number,
): Pt[] {
  if (span.kind === "straight") {
    const [e1, e2] = span.endpoints_mm;
    const [nx, ny] = span.normal_mm!;
    const L = span.span_length_mm;
    const ux = (e2[0] - e1[0]) / L;
    const uy = (e2[1] - e1[1]) / L;
    const inset = Math.min(offsetMm, L / 2);
    // Sampled fine in the feather zones (the generator
    // lifts the ball there by its distance to the sharp
    // remainder), coarser mid-span.
    const ts = new Set<number>([inset, L - inset, L / 2]);
    const feather = Math.min(L / 2, inset + 6);
    for (let t = inset; t <= feather; t += 0.25) {
      ts.add(t);
      ts.add(L - t);
    }
    for (let t = feather; t <= L - feather; t += 2) ts.add(t);
    return [...ts].sort((a, b) => a - b).map((t) => ({
      x: e1[0] + ux * t + nx * offsetMm,
      y: e1[1] + uy * t + ny * offsetMm,
    }));
  }
  const [cx, cy] = span.centre_mm!;
  const ra = span.contour_radius_mm! - offsetMm;
  const sweep = span.sweep_deg!;
  const stepDeg = Math.max(0.25, Math.min(2, (0.25 / Math.max(ra, 0.5)) * (180 / Math.PI)));
  const n = Math.max(2, Math.ceil(sweep / stepDeg));
  const pts: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const ang = (span.start_angle_deg! +
      (span.ccw ? 1 : -1) * (sweep * i) / n) * (Math.PI / 180);
    pts.push({ x: cx + ra * Math.cos(ang), y: cy + ra * Math.sin(ang) });
  }
  return pts;
}
