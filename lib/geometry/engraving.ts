// geometry/engraving.ts — modeled engraving groove
// geometry (v428engraving + v428arcengraving arc
// centrelines + v428bottomengraving bottom face),
// shared by the classifier
// census, the planner, the generator and both sim legs
// so the measured groove, the flown centreline passes
// and the declared sim groove are one definition
// derived from the record + plan tool — never from the
// moves.
//
// A modeled engraving groove is a shallow narrow
// channel stroke on a face (lettering/logo): V profile
// (paired slanted walls meeting at an apex line),
// U-round (semicircular channel, radius = width/2 =
// depth) or U-flat (vertical walls, flat floor). It
// flies only under explicit opt-in (config engraving)
// with a recorded tool matching the profile (V-bit
// included angle + reach, ball dia = width, endmill
// dia <= width; tool data never invented), along the
// measured centreline at the measured depth. An arc
// stroke (curved logo stroke, circular text baseline)
// carries its measured centre/radius/start/end/sweep
// and flies as true arc moves, never a silent polyline
// approximation. The layer contour is the centreline
// segment set itself (open line/arc segments), so a
// hostile record whose strokes leave the contour (a
// wrong radius, an off-centreline arc) refuses by name.

import { segEnd, segStart, type Loop } from "./loops.ts";

export type EngravingProfile = "v" | "u-flat" | "u-round";
export type EngravingToolKind = "v-bit" | "ball-nose" | "endmill";

/** One measured arc centreline: centre, radius,
 * start/end angles and signed sweep (deg, CCW
 * positive, |sweep| <= 360; end = start + sweep). */
export interface EngravingArc {
  centre_mm: [number, number];
  radius_mm: number;
  start_deg: number;
  end_deg: number;
  sweep_deg: number;
}

/** One measured groove stroke: centreline polyline
 * (endpoints + any bend points) and its length; an
 * arc stroke's points are its two endpoints and the
 * arc carries the measured curve between them. */
export interface EngravingStroke {
  points_mm: [number, number][];
  length_mm: number;
  arc?: EngravingArc;
}

const normDeg = (d: number): number => ((d % 360) + 360) % 360;

/** Is angle `deg` inside the signed sweep from
 * `startDeg` (tolerance in deg at both ends)? */
export function engravingAngleInSweep(
  deg: number, startDeg: number, sweepDeg: number, tolDeg = 0,
): boolean {
  if (Math.abs(sweepDeg) >= 360 - 1e-9) return true;
  const rel = sweepDeg >= 0
    ? normDeg(deg - startDeg)
    : normDeg(startDeg - deg);
  return rel <= Math.abs(sweepDeg) + tolDeg || rel >= 360 - tolDeg;
}

export function engravingArcPoint(
  arc: EngravingArc, deg: number,
): [number, number] {
  const a = (deg * Math.PI) / 180;
  return [
    arc.centre_mm[0] + arc.radius_mm * Math.cos(a),
    arc.centre_mm[1] + arc.radius_mm * Math.sin(a),
  ];
}

/** Centreline sample points along a stroke (arc:
 * stepped so the chord sagitta stays <= 0.01 mm —
 * the proven chord/arc deviation bound for collision
 * bands, opening proofs and sim probes; the flown
 * move itself is a true arc, never these chords). */
export function engravingStrokeSamplePoints(
  stroke: EngravingStroke,
): [number, number][] {
  if (!stroke.arc) return stroke.points_mm.map(([x, y]) => [x, y]);
  const arc = stroke.arc;
  const sagStep = arc.radius_mm > 0.01
    ? 2 * Math.acos(Math.max(-1, 1 - 0.01 / arc.radius_mm)) * 180 / Math.PI
    : 5;
  const n = Math.max(2, Math.min(720,
    Math.ceil(Math.abs(arc.sweep_deg) / Math.max(0.5, sagStep))));
  const pts: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    pts.push(engravingArcPoint(arc, arc.start_deg + (arc.sweep_deg * i) / n));
  }
  return pts;
}

/** The classifier record on an engraving layer
 * (opt-in only; absent = default-off byte-identical).
 * width/depth are the measured groove at the face;
 * included_angle_deg is V-only (twice the wall angle
 * from vertical); tool_* is the recorded config/crib
 * tool the groove flies with. */
export interface EngravingRecord {
  profile: EngravingProfile;
  width_mm: number;
  depth_mm: number;
  /** Measured face ownership: "top" flies side A,
   * "bottom" (v428bottomengraving) flies side B only
   * in a ready flip setup, mirrored through the flip
   * datum — never guessed into the other setup. */
  face: "top" | "bottom";
  included_angle_deg?: number;
  tool_kind: EngravingToolKind;
  tool_dia_mm: number;
  tool_angle_deg?: number;
  tool_source: string;
  strokes: EngravingStroke[];
}

/** Engraving bounds: a channel wider/deeper than this
 * is pocket/v-carve work, not a lettering stroke —
 * named, never flown as engraving. */
export const ENGRAVING_MAX_WIDTH_MM = 4;
export const ENGRAVING_MAX_DEPTH_MM = 2;

const isNum = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const isPair = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && isNum(v[0]) && isNum(v[1]);

export function engravingStrokeLengthMm(
  points: [number, number][],
  arc?: EngravingArc,
): number {
  if (arc) return arc.radius_mm * Math.abs(arc.sweep_deg) * Math.PI / 180;
  let len = 0;
  for (let i = 0; i + 1 < points.length; i++) {
    len += Math.hypot(
      points[i + 1]![0] - points[i]![0],
      points[i + 1]![1] - points[i]![1],
    );
  }
  return len;
}

/** Distance from a point to a stroke polyline. */
export function engravingStrokeDistanceMm(
  stroke: EngravingStroke,
  x: number,
  y: number,
): number {
  if (stroke.arc) {
    const arc = stroke.arc;
    const dx = x - arc.centre_mm[0];
    const dy = y - arc.centre_mm[1];
    const rho = Math.hypot(dx, dy);
    const deg = Math.atan2(dy, dx) * 180 / Math.PI;
    if (engravingAngleInSweep(deg, arc.start_deg, arc.sweep_deg)) {
      return Math.abs(rho - arc.radius_mm);
    }
    return Math.min(
      ...stroke.points_mm.map(([px, py]) => Math.hypot(x - px, y - py)),
    );
  }
  let best = Infinity;
  const pts = stroke.points_mm;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [ax, ay] = pts[i]!;
    const [bx, by] = pts[i + 1]!;
    const dx = bx - ax;
    const dy = by - ay;
    const l2 = dx * dx + dy * dy;
    const t = l2 > 0
      ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2))
      : 0;
    best = Math.min(best, Math.hypot(x - (ax + t * dx), y - (ay + t * dy)));
  }
  return best;
}

/** Design groove floor Z at a point, or null outside
 * the groove. The groove is the union of its strokes:
 * within width/2 of a centreline segment's rectangle
 * (square ends at the measured endpoints — the modeled
 * end wall), floored by the profile surface. Square
 * ends are modelled by clamping the along-stroke
 * coordinate: a point past an endpoint along the
 * stroke direction is outside unless another stroke
 * covers it (a join). */
export function engravingGrooveFloorMm(
  rec: EngravingRecord,
  zTopMm: number,
  x: number,
  y: number,
): number | null {
  const half = rec.width_mm / 2;
  let best: number | null = null;
  const floorAt = (perp: number): number => {
    if (rec.profile === "v") {
      // Apex at centreline depth, rising to the face
      // at the opening edge.
      return zTopMm - rec.depth_mm * (1 - perp / half);
    }
    if (rec.profile === "u-round") {
      return zTopMm - Math.sqrt(Math.max(0, half * half - perp * perp));
    }
    return zTopMm - rec.depth_mm;
  };
  for (const stroke of rec.strokes) {
    if (stroke.arc) {
      // Radial profile about the arc centreline, square
      // radial ends at the measured start/end angles.
      const arc = stroke.arc;
      const dx = x - arc.centre_mm[0];
      const dy = y - arc.centre_mm[1];
      const perp = Math.abs(Math.hypot(dx, dy) - arc.radius_mm);
      if (perp <= half + 1e-9 &&
          engravingAngleInSweep(
            Math.atan2(dy, dx) * 180 / Math.PI,
            arc.start_deg, arc.sweep_deg, 1e-7)) {
        const floor = floorAt(perp);
        if (best === null || floor < best) best = floor;
      }
      continue;
    }
    const pts = stroke.points_mm;
    for (let i = 0; i + 1 < pts.length; i++) {
      const [ax, ay] = pts[i]!;
      const [bx, by] = pts[i + 1]!;
      const dx = bx - ax;
      const dy = by - ay;
      const len = Math.hypot(dx, dy);
      if (!(len > 0)) continue;
      const ux = dx / len;
      const uy = dy / len;
      const along = (x - ax) * ux + (y - ay) * uy;
      if (along < -1e-9 || along > len + 1e-9) continue;
      const perp = Math.abs((x - ax) * -uy + (y - ay) * ux);
      if (perp > half + 1e-9) continue;
      const floor = floorAt(perp);
      if (best === null || floor < best) best = floor;
    }
  }
  return best;
}

/** Validate a stored engraving record (hostile-record
 * gate shared by generator + sim): shape, bounds,
 * profile/tool consistency, stroke lengths, and —
 * when the layer contour loops are given — every
 * stroke point on the contour (the contour IS the
 * centreline set; an off-centreline record refuses).
 * Returns the record or a named error string. */
export function validateEngravingRecord(
  raw: unknown,
  loops?: Loop[],
): { record: EngravingRecord } | { error: string } {
  const err = (m: string) => ({ error: `engraving_record_missing: ${m}` });
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return err("no usable est.engraving record — refusing to guess the groove geometry; re-plan from the STEP");
  }
  const r = raw as Record<string, unknown>;
  const profile = r.profile;
  if (profile !== "v" && profile !== "u-flat" && profile !== "u-round") {
    return err(`est.engraving.profile ${JSON.stringify(profile)} is not v/u-flat/u-round — refusing to guess the groove profile`);
  }
  const width = r.width_mm;
  const depth = r.depth_mm;
  if (!isNum(width) || width <= 0 || width > ENGRAVING_MAX_WIDTH_MM + 0.05) {
    return err(`est.engraving.width_mm ${JSON.stringify(width)} is outside the engraving bound (0, ${ENGRAVING_MAX_WIDTH_MM}] mm — a wider channel is pocket/v-carve work, not an engraving stroke`);
  }
  if (!isNum(depth) || depth <= 0 || depth > ENGRAVING_MAX_DEPTH_MM + 0.05) {
    return err(`est.engraving.depth_mm ${JSON.stringify(depth)} is outside the engraving bound (0, ${ENGRAVING_MAX_DEPTH_MM}] mm — an over-deep record refuses, never plunges a guessed groove`);
  }
  if (r.face !== "top" && r.face !== "bottom") {
    return err(`est.engraving.face ${JSON.stringify(r.face)} is not "top"/"bottom" — face ownership is measured from the solid, never guessed into a setup`);
  }
  const toolKind = r.tool_kind;
  const toolDia = r.tool_dia_mm;
  if (toolKind !== "v-bit" && toolKind !== "ball-nose" && toolKind !== "endmill") {
    return err(`est.engraving.tool_kind ${JSON.stringify(toolKind)} is not a recorded engraving tool kind`);
  }
  if (!isNum(toolDia) || toolDia <= 0 || toolDia > 1000) {
    return err(`est.engraving.tool_dia_mm ${JSON.stringify(toolDia)} is not a recorded tool diameter (tool data is never invented)`);
  }
  if (typeof r.tool_source !== "string" || !r.tool_source) {
    return err("est.engraving.tool_source is missing — the recorded tool source is part of the design");
  }
  let included: number | undefined;
  let toolAngle: number | undefined;
  if (profile === "v") {
    if (toolKind !== "v-bit") {
      return err(`V groove names tool_kind ${JSON.stringify(toolKind)} — a V groove flies only with a recorded V-bit`);
    }
    if (!isNum(r.included_angle_deg) || r.included_angle_deg <= 0 || r.included_angle_deg >= 180) {
      return err("est.engraving.included_angle_deg is missing/unusable — refusing to guess the groove angle");
    }
    included = r.included_angle_deg;
    const wantWidth = 2 * depth * Math.tan(((included / 2) * Math.PI) / 180);
    if (Math.abs(width - wantWidth) > 0.08) {
      return err(
        `est.engraving width ${width} mm / depth ${depth} mm do not match the measured V groove at included angle ${included} deg ` +
        `(width ${wantWidth.toFixed(2)} mm) — an over-deep/off-profile record refuses; re-plan from the STEP`,
      );
    }
    if (!isNum(r.tool_angle_deg) || r.tool_angle_deg <= 0 || r.tool_angle_deg >= 180) {
      return err("est.engraving.tool_angle_deg is missing — the recorded V-bit angle is part of the design");
    }
    toolAngle = r.tool_angle_deg;
    if (Math.abs(toolAngle - included) > 2.5) {
      return err(
        `recorded V-bit angle ${toolAngle} deg does not match the measured groove included angle ${included} deg — refusing to fly a mismatched bit`,
      );
    }
    if (toolDia / 2 < width / 2 - 1e-9) {
      return err(
        `groove width ${width} mm is wider than the recorded V-bit reach (dia ${toolDia} mm) — name a larger-diameter V-bit`,
      );
    }
  } else if (profile === "u-round") {
    if (toolKind !== "ball-nose") {
      return err(`U-round groove names tool_kind ${JSON.stringify(toolKind)} — it flies only with a recorded ball-nose`);
    }
    if (Math.abs(width - 2 * depth) > 0.08) {
      return err(
        `est.engraving width ${width} mm / depth ${depth} mm are not a semicircular U groove (width = 2*depth) — refusing a guessed profile`,
      );
    }
    if (Math.abs(toolDia - width) > 0.08) {
      return err(
        `recorded ball dia ${toolDia} mm does not match the U-round groove width ${width} mm — name a radius-matched ball-nose`,
      );
    }
  } else {
    if (toolKind !== "endmill") {
      return err(`U-flat groove names tool_kind ${JSON.stringify(toolKind)} — it flies only with a recorded endmill`);
    }
    if (toolDia > width + 0.01) {
      return err(
        `groove width ${width} mm is narrower than the recorded endmill dia ${toolDia} mm — name a smaller endmill`,
      );
    }
  }
  if (!Array.isArray(r.strokes) || r.strokes.length < 1 || r.strokes.length > 256) {
    return err("est.engraving.strokes is missing/empty/oversized — refusing to guess the stroke centrelines");
  }
  const strokes: EngravingStroke[] = [];
  for (const [si, sRaw] of r.strokes.entries()) {
    if (!sRaw || typeof sRaw !== "object" || Array.isArray(sRaw)) {
      return err(`est.engraving.strokes[${si}] is not a stroke record`);
    }
    const s = sRaw as Record<string, unknown>;
    if (!Array.isArray(s.points_mm) || s.points_mm.length < 2 || s.points_mm.length > 64 ||
        !s.points_mm.every(isPair)) {
      return err(`est.engraving.strokes[${si}].points_mm is not a centreline polyline`);
    }
    const points = (s.points_mm as [number, number][]).map(
      ([x, y]) => [x, y] as [number, number],
    );
    let arc: EngravingArc | undefined;
    if (s.arc !== undefined) {
      const a = s.arc as Record<string, unknown> | null;
      if (!a || typeof a !== "object" || Array.isArray(a) ||
          !isPair(a.centre_mm) || !isNum(a.radius_mm) ||
          !isNum(a.start_deg) || !isNum(a.end_deg) || !isNum(a.sweep_deg)) {
        return err(`est.engraving.strokes[${si}].arc is not a measured arc centreline (centre/radius/start/end/sweep) — refusing to guess the curve`);
      }
      arc = {
        centre_mm: [a.centre_mm[0], a.centre_mm[1]],
        radius_mm: a.radius_mm,
        start_deg: a.start_deg,
        end_deg: a.end_deg,
        sweep_deg: a.sweep_deg,
      };
      if (!(arc.radius_mm > 0) || arc.radius_mm > 10000 ||
          Math.abs(arc.sweep_deg) < 0.5 || Math.abs(arc.sweep_deg) > 360) {
        return err(
          `est.engraving.strokes[${si}].arc radius ${arc.radius_mm} mm / sweep ${arc.sweep_deg} deg is outside the measured-arc bound — refusing a guessed curve`,
        );
      }
      const endWant = normDeg(arc.start_deg + arc.sweep_deg);
      if (Math.abs(normDeg(arc.end_deg) - endWant) > 0.5 &&
          Math.abs(normDeg(arc.end_deg) - endWant) < 359.5) {
        return err(
          `est.engraving.strokes[${si}].arc end ${arc.end_deg} deg does not match start ${arc.start_deg} deg + sweep ${arc.sweep_deg} deg — a stale/hostile record refuses`,
        );
      }
      if (points.length !== 2) {
        return err(`est.engraving.strokes[${si}] arc stroke carries ${points.length} points, not its two endpoints — refusing to guess the curve`);
      }
      const p0 = engravingArcPoint(arc, arc.start_deg);
      const p1 = engravingArcPoint(arc, arc.start_deg + arc.sweep_deg);
      if (Math.hypot(points[0]![0] - p0[0], points[0]![1] - p0[1]) > 0.06 ||
          Math.hypot(points[1]![0] - p1[0], points[1]![1] - p1[1]) > 0.06) {
        return err(
          `est.engraving.strokes[${si}] endpoints do not sit on its arc (centre ${arc.centre_mm}, radius ${arc.radius_mm} mm) — an off-centreline record refuses; re-plan from the STEP`,
        );
      }
      // Radius vs the flown tool disc + short sweep: the
      // disc (groove half-width, or the U-flat endmill
      // radius) inset at each free end must leave a
      // flown arc — a radius too small for the disc, or
      // a sweep too short to engrave, refuses by name
      // (join ends are re-checked below once every
      // stroke is parsed; this is the free-end bound).
      const discR = profile === "u-flat" ? toolDia / 2 : width / 2;
      if (arc.radius_mm <= discR) {
        return err(
          `est.engraving.strokes[${si}] arc radius ${arc.radius_mm} mm is too small for the tool disc (radius ${discR.toFixed(2)} mm at the face) — the disc would cross the arc centre; remodel with a larger radius or engrave by hand`,
        );
      }
    }
    const len = engravingStrokeLengthMm(points, arc);
    if (!(len > 0.5)) {
      return err(`est.engraving.strokes[${si}] length ${len.toFixed(2)} mm is too short to be a measured stroke`);
    }
    if (arc && len < Math.max(3, 2.5 * width) - 0.08) {
      return err(
        `est.engraving.strokes[${si}] arc sweep ${Math.abs(arc.sweep_deg).toFixed(1)} deg at radius ${arc.radius_mm} mm is too short to engrave (centreline ${len.toFixed(2)} mm < ${Math.max(3, 2.5 * width).toFixed(2)} mm) — remodel a longer stroke or engrave by hand`,
      );
    }
    if (!isNum(s.length_mm) || Math.abs(s.length_mm - len) > 0.08) {
      return err(
        `est.engraving.strokes[${si}].length_mm ${JSON.stringify(s.length_mm)} does not match its centreline length ${len.toFixed(2)} mm — a stale/hostile record refuses`,
      );
    }
    strokes.push({
      points_mm: points, length_mm: s.length_mm,
      ...(arc ? { arc } : {}),
    });
  }
  // Free-end inset consumption (arc): each free end is
  // inset by asin(discR/R) so the plunge disc is tangent
  // to the radial end wall; if the insets meet, no flown
  // arc remains — radius too small for the tool disc at
  // this sweep, refused by name. Join ends (endpoint on
  // another stroke) and closed sweeps take no inset.
  {
    const discR = profile === "u-flat" ? toolDia / 2 : width / 2;
    for (const [si, stroke] of strokes.entries()) {
      if (!stroke.arc || Math.abs(stroke.arc.sweep_deg) >= 360 - 1e-9) continue;
      const joins = (pt: [number, number]): boolean =>
        strokes.some((other, oi) => oi !== si &&
          engravingStrokeDistanceMm(other, pt[0], pt[1]) <= width / 2 + 0.01);
      const freeEnds =
        (joins(stroke.points_mm[0]!) ? 0 : 1) +
        (joins(stroke.points_mm[1]!) ? 0 : 1);
      const insetDeg = Math.asin(Math.min(1, discR / stroke.arc.radius_mm)) *
        180 / Math.PI;
      if (freeEnds * insetDeg >= Math.abs(stroke.arc.sweep_deg) - 0.5) {
        return err(
          `est.engraving.strokes[${si}] arc radius ${stroke.arc.radius_mm} mm / sweep ` +
          `${Math.abs(stroke.arc.sweep_deg).toFixed(1)} deg is too small for the tool disc ` +
          `(radius ${discR.toFixed(2)} mm): the free-end insets (${insetDeg.toFixed(1)} deg each) ` +
          `consume the sweep, leaving no flown arc — remodel with a larger radius/sweep or engrave by hand`,
        );
      }
    }
  }
  if (loops && loops.length) {
    // The layer contour is the centreline set: every
    // stroke sample must sit on a contour segment (line
    // or arc — an arc contour is measured radially,
    // never by its chord), and every contour segment
    // must be claimed by a stroke (an off-centreline,
    // wrong-radius or extra-stroke record refuses).
    const contourSegs = loops.flatMap((loop) => loop.segs);
    const contourPts: [number, number][] = [];
    for (const seg of contourSegs) {
      const a = segStart(seg);
      const b = segEnd(seg);
      contourPts.push([a.x, a.y], [b.x, b.y]);
      if (seg.kind === "arc") {
        // Mid-arc point: a wrong-radius record whose
        // endpoints happen to sit on the contour still
        // leaves the contour mid-sweep.
        const sweep = seg.ccw
          ? normDeg((seg.a1 - seg.a0) * 180 / Math.PI) || 360
          : -(normDeg((seg.a0 - seg.a1) * 180 / Math.PI) || 360);
        const mid = (seg.a0 * 180 / Math.PI) + sweep / 2;
        contourPts.push(engravingArcPoint(
          { centre_mm: [seg.c.x, seg.c.y], radius_mm: seg.r,
            start_deg: 0, end_deg: 0, sweep_deg: 0 }, mid));
      }
    }
    if (!contourSegs.length) {
      return err("engraving layer contour is empty — refusing to fly strokes with no contour");
    }
    const distToContour = (x: number, y: number): number => {
      let best = Infinity;
      for (const seg of contourSegs) {
        if (seg.kind === "arc") {
          const sweep = seg.ccw
            ? normDeg((seg.a1 - seg.a0) * 180 / Math.PI) || 360
            : -(normDeg((seg.a0 - seg.a1) * 180 / Math.PI) || 360);
          const dx = x - seg.c.x;
          const dy = y - seg.c.y;
          const deg = Math.atan2(dy, dx) * 180 / Math.PI;
          if (engravingAngleInSweep(deg, seg.a0 * 180 / Math.PI, sweep)) {
            best = Math.min(best, Math.abs(Math.hypot(dx, dy) - seg.r));
          } else {
            const a = segStart(seg);
            const b = segEnd(seg);
            best = Math.min(best,
              Math.hypot(x - a.x, y - a.y), Math.hypot(x - b.x, y - b.y));
          }
          continue;
        }
        const ax = seg.p1.x, ay = seg.p1.y, bx = seg.p2.x, by = seg.p2.y;
        const dx = bx - ax;
        const dy = by - ay;
        const l2 = dx * dx + dy * dy;
        const t = l2 > 0
          ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2))
          : 0;
        best = Math.min(best, Math.hypot(x - (ax + t * dx), y - (ay + t * dy)));
      }
      return best;
    };
    for (const [si, stroke] of strokes.entries()) {
      // Sample along the stroke too: a chord between two
      // on-contour points that leaves the contour (a
      // guessed shortcut), or an arc of the wrong radius
      // between on-contour endpoints, refuses like an
      // off point.
      const samples: [number, number][] = stroke.arc
        ? engravingStrokeSamplePoints(stroke)
        : [];
      if (!stroke.arc) {
        for (let i = 0; i + 1 < stroke.points_mm.length; i++) {
          const [ax, ay] = stroke.points_mm[i]!;
          const [bx, by] = stroke.points_mm[i + 1]!;
          for (const f of [0, 0.25, 0.5, 0.75, 1]) {
            samples.push([ax + (bx - ax) * f, ay + (by - ay) * f]);
          }
        }
      }
      for (const [x, y] of samples) {
        const d = distToContour(x, y);
        if (d > 0.06) {
          return err(
            `est.engraving.strokes[${si}] point (${x.toFixed(2)},${y.toFixed(2)}) sits ${d.toFixed(2)} mm off the layer centreline contour — an off-centreline/wrong-radius record refuses; re-plan from the STEP`,
          );
        }
      }
    }
    for (const [cx, cy] of contourPts) {
      const d = Math.min(...strokes.map((s) => engravingStrokeDistanceMm(s, cx, cy)));
      if (d > 0.06) {
        return err(
          `layer centreline contour point (${cx.toFixed(2)},${cy.toFixed(2)}) is claimed by no engraving stroke — refusing to guess which strokes fly`,
        );
      }
    }
  }
  return {
    record: {
      profile,
      width_mm: width,
      depth_mm: depth,
      face: r.face as "top" | "bottom",
      ...(included !== undefined ? { included_angle_deg: included } : {}),
      tool_kind: toolKind,
      tool_dia_mm: toolDia,
      ...(toolAngle !== undefined ? { tool_angle_deg: toolAngle } : {}),
      tool_source: r.tool_source,
      strokes,
    },
  };
}

/** One flown centreline pass: a straight polyline, or
 * a true arc (centre/radius/start/signed sweep after
 * free-end insets and U-flat offset passes) with its
 * flown endpoints. */
export type EngravingFlownPath =
  | { kind: "line"; points: [number, number][] }
  | {
      kind: "arc";
      centre_mm: [number, number];
      radius_mm: number;
      start_deg: number;
      sweep_deg: number;
      points: [[number, number], [number, number]];
    };

/** The flown centreline passes derived from the record
 * (one definition for generator + sim): each stroke at
 * its pass offset(s) (U-flat narrower endmill offsets
 * covering the width; arc offsets are radial), free
 * ends inset by the tool disc radius at the face so
 * the plunge disc is tangent to the modeled end wall
 * (arc: angular inset asin(discR/R) against the radial
 * end plane), join ends (endpoint on another stroke)
 * flown to the join, closed sweeps uninset. */
export function engravingFlownPaths(
  rec: EngravingRecord,
): EngravingFlownPath[] {
  const halfW = rec.width_mm / 2;
  const discR = rec.profile === "u-flat" ? rec.tool_dia_mm / 2 : halfW;
  const joinsAnother = (strokeIdx: number, pt: [number, number]): boolean =>
    rec.strokes.some((other, oi) =>
      oi !== strokeIdx &&
      engravingStrokeDistanceMm(other, pt[0], pt[1]) <= halfW + 0.01);
  const passOffsets: number[] = [0];
  if (rec.profile === "u-flat" && rec.tool_dia_mm < rec.width_mm - 0.01) {
    const reach = halfW - rec.tool_dia_mm / 2;
    const step = rec.tool_dia_mm * 0.7;
    const n = Math.max(1, Math.ceil((2 * reach) / step));
    passOffsets.length = 0;
    for (let i = 0; i <= n; i++) passOffsets.push(-reach + (2 * reach * i) / n);
  }
  const paths: EngravingFlownPath[] = [];
  rec.strokes.forEach((stroke, si) => {
    const pts = stroke.points_mm;
    for (const off of passOffsets) {
      if (stroke.arc) {
        const arc = stroke.arc;
        const radius = arc.radius_mm + off;
        if (!(radius > discR)) continue;
        const dir = Math.sign(arc.sweep_deg) || 1;
        const closed = Math.abs(arc.sweep_deg) >= 360 - 1e-9;
        const insetDeg = Math.asin(Math.min(1, discR / radius)) * 180 / Math.PI;
        const startInset = closed || joinsAnother(si, pts[0]!) ? 0 : insetDeg;
        const endInset = closed || joinsAnother(si, pts[1]!) ? 0 : insetDeg;
        const sweep = arc.sweep_deg - dir * (startInset + endInset);
        if (Math.abs(sweep) <= 0.5) continue;
        const start = arc.start_deg + dir * startInset;
        const flownArc: EngravingArc = {
          centre_mm: arc.centre_mm, radius_mm: radius,
          start_deg: start, end_deg: start + sweep, sweep_deg: sweep,
        };
        paths.push({
          kind: "arc",
          centre_mm: arc.centre_mm,
          radius_mm: radius,
          start_deg: start,
          sweep_deg: sweep,
          points: [
            engravingArcPoint(flownArc, start),
            engravingArcPoint(flownArc, start + sweep),
          ],
        });
        continue;
      }
      const flown: [number, number][] = [];
      for (let i = 0; i + 1 < pts.length; i++) {
        const [ax, ay] = pts[i]!;
        const [bx, by] = pts[i + 1]!;
        const len = Math.hypot(bx - ax, by - ay);
        const nx = len > 0 ? (-(by - ay) / len) * off : 0;
        const ny = len > 0 ? ((bx - ax) / len) * off : 0;
        if (i === 0) flown.push([ax + nx, ay + ny]);
        flown.push([bx + nx, by + ny]);
      }
      const trimEnd = (
        list: [number, number][], atStart: boolean,
      ): [number, number][] => {
        if (list.length < 2) return list;
        const endPt = atStart ? pts[0]! : pts[pts.length - 1]!;
        if (joinsAnother(si, endPt)) return list;
        const a = atStart ? list[0]! : list[list.length - 1]!;
        const b = atStart ? list[1]! : list[list.length - 2]!;
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (len <= discR) return list;
        const moved: [number, number] = [
          a[0] + ((b[0] - a[0]) / len) * discR,
          a[1] + ((b[1] - a[1]) / len) * discR,
        ];
        return atStart ? [moved, ...list.slice(1)] : [...list.slice(0, -1), moved];
      };
      const path = trimEnd(trimEnd(flown, true), false);
      if (path.length >= 2) paths.push({ kind: "line", points: path });
    }
  });
  return paths;
}

/** Flown tool-envelope floor Z at a point (the recorded
 * tool swept along the flown paths — radially exact on
 * arc passes, never chord-approximated — tip at the
 * groove depth), capped at the face. Sim uses it to
 * decompose the free-end corner residual (envelope
 * above design) exactly; material below the design
 * floor is never excused by it. */
export function engravingEnvelopeFloorMm(
  rec: EngravingRecord,
  zTopMm: number,
  x: number,
  y: number,
): number {
  const zTip = zTopMm - rec.depth_mm;
  let best = zTopMm;
  for (const path of engravingFlownPaths(rec)) {
    let d = Infinity;
    if (path.kind === "arc") {
      const dx = x - path.centre_mm[0];
      const dy = y - path.centre_mm[1];
      const deg = Math.atan2(dy, dx) * 180 / Math.PI;
      d = engravingAngleInSweep(deg, path.start_deg, path.sweep_deg)
        ? Math.abs(Math.hypot(dx, dy) - path.radius_mm)
        : Math.min(...path.points.map(
            ([px, py]) => Math.hypot(x - px, y - py)));
    } else {
      for (let i = 0; i + 1 < path.points.length; i++) {
        const [ax, ay] = path.points[i]!;
        const [bx, by] = path.points[i + 1]!;
        const dx = bx - ax;
        const dy = by - ay;
        const l2 = dx * dx + dy * dy;
        const t = l2 > 0
          ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2))
          : 0;
        d = Math.min(d, Math.hypot(x - (ax + t * dx), y - (ay + t * dy)));
      }
    }
    let floor: number;
    if (rec.profile === "v") {
      const tanHalf = Math.tan((((rec.tool_angle_deg ?? 90) / 2) * Math.PI) / 180);
      floor = zTip + d / tanHalf;
    } else if (rec.profile === "u-round") {
      const r = rec.tool_dia_mm / 2;
      floor = d >= r
        ? zTopMm
        : zTip + r - Math.sqrt(Math.max(0, r * r - d * d));
    } else {
      floor = d <= rec.tool_dia_mm / 2 ? zTip : zTopMm;
    }
    if (floor < best) best = floor;
  }
  return Math.min(best, zTopMm);
}

/** Mirror a validated engraving record through the
 * flip datum (v428bottomengraving): stroke points and
 * arc centres map through `mirrorPoint`; an arc's
 * angles reflect (vertical axis: theta -> 180-theta;
 * horizontal: theta -> -theta) and its sweep sense
 * reverses, so the mirrored arc is the same physical
 * groove with correct handedness in the flipped
 * frame. Mirroring twice returns the stored record
 * (the sim overlay's transform back). */
export function mirrorEngravingRecord(
  rec: EngravingRecord,
  verticalAxis: boolean,
  mirrorPoint: (x: number, y: number) => [number, number],
): EngravingRecord {
  const r3 = (v: number) => {
    const r = Math.round(v * 1000) / 1000;
    return r === 0 ? 0 : r;
  };
  return {
    ...rec,
    strokes: rec.strokes.map((stroke) => {
      const points = stroke.points_mm.map(([x, y]) => {
        const [mx, my] = mirrorPoint(x, y);
        return [r3(mx), r3(my)] as [number, number];
      });
      if (!stroke.arc) return { ...stroke, points_mm: points };
      const arc = stroke.arc;
      const [cx, cy] = mirrorPoint(arc.centre_mm[0], arc.centre_mm[1]);
      const start = verticalAxis
        ? 180 - arc.start_deg
        : -arc.start_deg;
      const sweep = -arc.sweep_deg;
      return {
        ...stroke,
        points_mm: points,
        arc: {
          centre_mm: [r3(cx), r3(cy)] as [number, number],
          radius_mm: arc.radius_mm,
          start_deg: r3(normDeg(start)),
          end_deg: r3(normDeg(start + sweep)),
          sweep_deg: r3(sweep),
        },
      };
    }),
  };
}

/** Each stroke named for plan/setup output
 * (v428bottomengraving): straight endpoints, arc
 * centre/radius/sweep — the operator sees exactly
 * which measured strokes fly. */
export function engravingStrokeText(rec: EngravingRecord): string {
  const fmt = (n: number) => {
    const r = Math.round(n * 100) / 100;
    return Number.isInteger(r) ? String(r) : r.toFixed(2);
  };
  return rec.strokes.map((stroke, i) => stroke.arc
    ? `arc stroke ${i + 1} centre (${fmt(stroke.arc.centre_mm[0])},${fmt(stroke.arc.centre_mm[1])}) ` +
      `radius ${fmt(stroke.arc.radius_mm)} mm sweep ${fmt(Math.abs(stroke.arc.sweep_deg))} deg`
    : `stroke ${i + 1} (${fmt(stroke.points_mm[0]![0])},${fmt(stroke.points_mm[0]![1])})-` +
      `(${fmt(stroke.points_mm[stroke.points_mm.length - 1]![0])},${fmt(stroke.points_mm[stroke.points_mm.length - 1]![1])})`,
  ).join("; ");
}
