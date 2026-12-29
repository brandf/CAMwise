// Modeled flowline finishing (v428flowline) — one
// definition of the measured record and its validation,
// consumed by the classifier, the planner, the
// generator, the side-B synthesis, and the sim alike.
// Never fork these rules: a record the classifier
// emits is exactly the record the generator flies and
// the sim declares, and a hostile record (boundary
// span/angle/arc inconsistent with radius/depth, ball
// too large for the trough radius or too tiny to
// finish it, stepover/pass/scallop arithmetic wrong,
// pass length not the centreline inset by the ball
// radius) is no record everywhere — named, never
// guessed.
//
// Flowline geometry: a wide concave cylindrical
// trough (horizontal-axis cylinder radius R opening on
// a face, flat stopped ends) between two boundary
// curves where the surface meets the opening face.
// Area raster/scallop rows step over in the plane, so
// their arc spacing on the curved surface is
// stepover/cos(phi) and blows up toward the boundary
// curves (phi = boundary angle), leaving the largest
// scallop exactly at the boundaries, unmeasured.
// Flowline finishing flies passes along the trough
// length (the surface flow direction) stepped at a
// recorded constant arc stepover between the boundary
// curves, so the scallop is the ball-on-concave-
// cylinder leftover at that arc spacing, uniform
// across the surface. Distinct from scallop/raster
// area finishing (planar rows), waterline (constant-Z
// steep contours), pencil trace (valley contact line
// between tangent walls), and fluting (core-box
// channel radius-matched to the bit, one centreline
// pass, spherical/open ends — a flat-ended wide trough
// with ball dia <= R needs many flow passes, not one
// core-box pass). All dimensions measured from the
// solid or recorded tool/stepover data — never
// invented. A bottom record (edge="bottom": trough
// opens on the bottom face) flies only in the side-B
// flip setup, mirrored through the flip datum.

/** Tool/record match tolerance (mm). */
export const FLOWLINE_MATCH_TOL_MM = 0.05;
/** Minimum land between a flown trough opening and a
 * neighbour/profile edge (mm). */
export const FLOWLINE_MIN_LAND_MM = 1.5;

export interface FlowlineRecord {
  /** Trough centreline endpoints (bottom line ends at
   * the stopped end walls), side-A frame; a bottom
   * record mirrors with its layer. */
  start_mm: [number, number];
  end_mm: [number, number];
  /** Centreline length (measured centre distance). */
  length_mm: number;
  /** Concave trough radius (mm). */
  radius_mm: number;
  /** Trough depth from the opening face to the bottom
   * line (mm). */
  depth_mm: number;
  /** Boundary span at the opening face (mm): distance
   * between the two boundary curves,
   * 2*sqrt(R^2-(R-depth)^2). */
  boundary_span_mm: number;
  /** Boundary angle from the bottom line (deg):
   * acos((R-depth)/R), the surface slope at the
   * boundary curves. */
  boundary_angle_deg: number;
  /** Surface arc length between the boundary curves
   * (mm): 2*R*boundary_angle. */
  arc_length_mm: number;
  /** Nearest opening edge to nearest profile edge. */
  edge_land_mm: number;
  /** Recorded ball-nose diameter (mm), at most the
   * trough radius (many flow passes, never one
   * radius-matched pass) and at least 2 mm. */
  ball_dia_mm: number;
  tool_source: string;
  /** Recorded (or ball-dia/2 default) maximum arc
   * stepover between flow passes (mm). */
  stepover_mm: number;
  /** Actual arc stepover: arc length / an even
   * interval count (a centre pass stands on the
   * trough bottom line). */
  actual_stepover_mm: number;
  /** Flow passes between the boundary curves
   * (intervals+1, odd). */
  pass_count: number;
  /** Stepdown levels to the measured depth. */
  levels: number;
  /** Recorded (or ball-dia/2 default) planar raster
   * stepover the raster-only scallop is measured
   * against. */
  raster_stepover_mm: number;
  /** Raster-only scallop at the boundary curves:
   * ball leftover at arc spacing
   * raster_stepover/cos(boundary angle). */
  raster_scallop_mm: number;
  /** Flowline scallop: ball leftover at the actual
   * constant arc stepover, uniform across the arc. */
  flowline_scallop_mm: number;
  /** raster_scallop - flowline_scallop. */
  scallop_reduction_mm: number;
  /** Flown pass length: centreline inset by the ball
   * radius at each stopped end wall. */
  pass_length_mm: number;
  /** Opening face: absent = top face side A;
   * "bottom" flies only side B in a ready flip. */
  edge?: "bottom";
  /** Measured opening-face Z for a bottom record. */
  opening_z_mm?: number;
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const pt = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every(finite);

/** Boundary span from measured radius/depth. */
export function flowlineBoundarySpanMm(
  radiusMm: number, depthMm: number,
): number {
  return 2 * Math.sqrt(Math.max(0,
    radiusMm * radiusMm - (radiusMm - depthMm) ** 2));
}

/** Boundary angle from measured radius/depth (deg). */
export function flowlineBoundaryAngleDeg(
  radiusMm: number, depthMm: number,
): number {
  return Math.acos(Math.max(-1, Math.min(1,
    (radiusMm - depthMm) / radiusMm))) * 180 / Math.PI;
}

/** Surface arc length between the boundary curves. */
export function flowlineArcLengthMm(
  radiusMm: number, depthMm: number,
): number {
  return 2 * radiusMm *
    Math.acos(Math.max(-1, Math.min(1,
      (radiusMm - depthMm) / radiusMm)));
}

/** Flow interval count: even, so a centre pass stands
 * on the trough bottom line. */
export function flowlineIntervals(
  rec: Pick<FlowlineRecord,
    "radius_mm" | "depth_mm" | "stepover_mm">,
): number {
  let n = Math.max(2, Math.ceil(
    flowlineArcLengthMm(rec.radius_mm, rec.depth_mm) /
      rec.stepover_mm - 1e-9));
  if (n % 2 === 1) n += 1;
  return n;
}

/** Ball-on-concave-cylinder scallop leftover at an
 * arc pass spacing, capped at the ball radius
 * (spacing so wide the balls do not overlap leaves
 * the surface uncut between passes). Exact: ball
 * centres ride a circle of radius R-rb about the
 * trough axis; the cusp stands midway between two
 * centres. */
export function flowlineScallopMm(
  radiusMm: number, ballDiaMm: number, arcSpacingMm: number,
): number {
  const rb = ballDiaMm / 2;
  const dTheta = arcSpacingMm / radiusMm;
  const half = (radiusMm - rb) * Math.sin(dTheta / 2);
  if (half >= rb) return rb;
  return radiusMm - ((radiusMm - rb) * Math.cos(dTheta / 2) +
    Math.sqrt(rb * rb - half * half));
}

/** Raster-only scallop at the boundary curves:
 * planar stepover projected to arc spacing at the
 * boundary slope. */
export function flowlineRasterScallopMm(
  rec: Pick<FlowlineRecord,
    "radius_mm" | "depth_mm" | "ball_dia_mm" |
    "raster_stepover_mm">,
): number {
  const phi = flowlineBoundaryAngleDeg(
    rec.radius_mm, rec.depth_mm) * Math.PI / 180;
  return flowlineScallopMm(
    rec.radius_mm, rec.ball_dia_mm,
    rec.raster_stepover_mm / Math.cos(phi));
}

/** Stepdown levels: at most one ball radius/level. */
export function flowlineLevels(
  rec: Pick<FlowlineRecord, "depth_mm" | "ball_dia_mm">,
): number {
  return Math.max(1, Math.ceil(rec.depth_mm / (rec.ball_dia_mm / 2) - 1e-9));
}

/** Axis unit + across unit of the centreline. */
export function flowlineFrame(
  rec: Pick<FlowlineRecord, "start_mm" | "end_mm">,
): { ux: number; uy: number; vx: number; vy: number; length: number } {
  const dx = rec.end_mm[0] - rec.start_mm[0];
  const dy = rec.end_mm[1] - rec.start_mm[1];
  const length = Math.hypot(dx, dy);
  const ux = length > 0 ? dx / length : 1;
  const uy = length > 0 ? dy / length : 0;
  return { ux, uy, vx: -uy, vy: ux, length };
}

/** Flown pass endpoints along the length: centreline
 * inset by the ball radius at each stopped end wall. */
export function flowlinePassEndsMm(
  rec: FlowlineRecord,
): [[number, number], [number, number]] {
  const { ux, uy } = flowlineFrame(rec);
  const rb = rec.ball_dia_mm / 2;
  return [
    [rec.start_mm[0] + ux * rb, rec.start_mm[1] + uy * rb],
    [rec.end_mm[0] - ux * rb, rec.end_mm[1] - uy * rb],
  ];
}

/** True when (x,y) lies in the declared trough
 * opening rectangle. */
export function flowlineVoidContainsMm(
  rec: FlowlineRecord, x: number, y: number,
): boolean {
  const { ux, uy, vx, vy, length } = flowlineFrame(rec);
  const dx = x - rec.start_mm[0];
  const dy = y - rec.start_mm[1];
  const along = dx * ux + dy * uy;
  const across = dx * vx + dy * vy;
  return along >= -1e-9 && along <= length + 1e-9 &&
    Math.abs(across) <= rec.boundary_span_mm / 2 + 1e-9;
}

/** Distance from a point to the opening rectangle
 * (0 inside): neighbour/clamp clearance measure. */
export function flowlineRectDistanceMm(
  rec: FlowlineRecord, x: number, y: number,
): number {
  const { ux, uy, vx, vy, length } = flowlineFrame(rec);
  const dx = x - rec.start_mm[0];
  const dy = y - rec.start_mm[1];
  const along = dx * ux + dy * uy;
  const across = dx * vx + dy * vy;
  const da = Math.max(0, -along, along - length);
  const dc = Math.max(0, Math.abs(across) - rec.boundary_span_mm / 2);
  return Math.hypot(da, dc);
}

/** Trough surface depth below the opening face at an
 * across offset from the centreline (0 outside the
 * boundary span, depth_mm on the bottom line). */
export function flowlineSurfaceDepthMm(
  rec: Pick<FlowlineRecord,
    "radius_mm" | "depth_mm" | "boundary_span_mm">,
  acrossMm: number,
): number {
  const R = rec.radius_mm;
  const a = Math.abs(acrossMm);
  if (a >= rec.boundary_span_mm / 2) return 0;
  return rec.depth_mm - R + Math.sqrt(Math.max(0, R * R - a * a));
}

/** Ball-centre locus of the flow passes: across
 * offset + centre depth below the opening face for
 * each pass, contact points spaced by actual arc
 * stepover from one boundary curve to the other
 * (even intervals: a centre pass on the bottom
 * line). */
export function flowlinePassesMm(
  rec: FlowlineRecord,
): { across_mm: number; centre_depth_mm: number }[] {
  const R = rec.radius_mm;
  const rb = rec.ball_dia_mm / 2;
  const phiMax = flowlineBoundaryAngleDeg(R, rec.depth_mm) *
    Math.PI / 180;
  const intervals = rec.pass_count - 1;
  const out: { across_mm: number; centre_depth_mm: number }[] = [];
  for (let i = 0; i <= intervals; i++) {
    const phi = -phiMax + (2 * phiMax * i) / intervals;
    out.push({
      across_mm: (R - rb) * Math.sin(phi),
      centre_depth_mm: rec.depth_mm - R + (R - rb) * Math.cos(phi),
    });
  }
  return out;
}

export function flowlineIsBottomEdge(
  rec: Pick<FlowlineRecord, "edge">,
): boolean {
  return rec.edge === "bottom";
}

/** Validate a stored flowline record. Returns the
 * record or an error sentence naming the defect.
 * Consistency is exact: length is the measured
 * centreline, boundary span/angle/arc are the
 * radius/depth arithmetic, dims sit in the trough
 * territory, the recorded ball fits the radius,
 * stepover/pass/level counts and scallop arithmetic
 * are the measured arc, pass length is the
 * centreline inset by the ball radius. */
export function validateFlowlineRecord(
  raw: unknown,
): { record: FlowlineRecord } | { error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { error: "no est.flowline record" };
  }
  const r = raw as Record<string, unknown>;
  if (!pt(r.start_mm) || !pt(r.end_mm)) {
    return {
      error:
        "start_mm/end_mm are not measured [x,y] centreline " +
        "endpoints — the trough line is part of the design",
    };
  }
  const start = r.start_mm as [number, number];
  const end = r.end_mm as [number, number];
  for (const key of [
    "length_mm", "radius_mm", "depth_mm", "boundary_span_mm",
    "boundary_angle_deg", "arc_length_mm", "edge_land_mm",
    "ball_dia_mm", "stepover_mm", "actual_stepover_mm",
    "pass_count", "levels", "raster_stepover_mm",
    "raster_scallop_mm", "flowline_scallop_mm",
    "scallop_reduction_mm", "pass_length_mm",
  ] as const) {
    if (!finite(r[key])) return { error: `${key} is not a finite number` };
  }
  const length = r.length_mm as number;
  const R = r.radius_mm as number;
  const depth = r.depth_mm as number;
  const span = r.boundary_span_mm as number;
  const angleDeg = r.boundary_angle_deg as number;
  const arc = r.arc_length_mm as number;
  const edgeLand = r.edge_land_mm as number;
  const ballDia = r.ball_dia_mm as number;
  const stepover = r.stepover_mm as number;
  const actualStepover = r.actual_stepover_mm as number;
  const passCount = r.pass_count as number;
  const levels = r.levels as number;
  const rasterStepover = r.raster_stepover_mm as number;
  const rasterScallop = r.raster_scallop_mm as number;
  const flowlineScallop = r.flowline_scallop_mm as number;
  const reduction = r.scallop_reduction_mm as number;
  const passLength = r.pass_length_mm as number;
  const measuredLength = Math.hypot(end[0] - start[0], end[1] - start[1]);
  if (Math.abs(length - measuredLength) > FLOWLINE_MATCH_TOL_MM) {
    return {
      error:
        `length ${length} mm is not the measured centreline ` +
        `(${start[0]},${start[1]})-(${end[0]},${end[1]}) ` +
        `(${measuredLength.toFixed(2)} mm) — refusing to flow ` +
        `a guessed trough line; re-plan from the STEP`,
    };
  }
  if (Math.abs(end[0] - start[0]) > FLOWLINE_MATCH_TOL_MM &&
      Math.abs(end[1] - start[1]) > FLOWLINE_MATCH_TOL_MM) {
    return {
      error:
        `centreline (${start[0]},${start[1]})-(${end[0]},${end[1]}) ` +
        `is not axis-aligned — diagonal troughs are not claimed; ` +
        `remodel the trough axis-aligned or hand-finish it`,
    };
  }
  if (!(R >= 12 && R <= 60) || !(depth >= 3 && depth <= 16) ||
      !(length >= 40 && length <= 220) ||
      !(angleDeg >= 20 && angleDeg <= 60)) {
    return {
      error:
        `trough radius R${R} mm / depth ${depth} mm / ` +
        `length ${length} mm / boundary angle ${angleDeg} deg is ` +
        `outside the flowline territory (radius 12..60, ` +
        `depth 3..16, length 40..220, boundary angle ` +
        `20..60 deg) — ambiguous trough, not a flowline ` +
        `surface between boundary curves; remodel the ` +
        `trough or hand-finish it`,
    };
  }
  const wantSpan = flowlineBoundarySpanMm(R, depth);
  const wantAngle = flowlineBoundaryAngleDeg(R, depth);
  const wantArc = flowlineArcLengthMm(R, depth);
  if (Math.abs(span - wantSpan) > 0.1 ||
      Math.abs(angleDeg - wantAngle) > 0.1 ||
      Math.abs(arc - wantArc) > 0.1) {
    return {
      error:
        `boundary span ${span} mm / angle ${angleDeg} deg / ` +
        `arc ${arc} mm is not the measured radius R${R} mm / ` +
        `depth ${depth} mm boundary pair (${wantSpan.toFixed(2)} ` +
        `mm span, ${wantAngle.toFixed(2)} deg, ` +
        `${wantArc.toFixed(2)} mm arc) — inconsistent record, ` +
        `the boundary curves would be guessed; re-plan from ` +
        `the STEP`,
    };
  }
  if (edgeLand < FLOWLINE_MIN_LAND_MM - FLOWLINE_MATCH_TOL_MM) {
    return {
      error:
        `edge land ${edgeLand} mm from the trough opening to ` +
        `the profile edge is below the ` +
        `${FLOWLINE_MIN_LAND_MM} mm minimum — the opening ` +
        `would break out of the part edge; remodel the trough ` +
        `further from the edge`,
    };
  }
  if (!(ballDia > 0) || ballDia > 1000) {
    return {
      error:
        `ball dia ${ballDia} mm is not a recorded tool — tool ` +
        `data is never invented`,
    };
  }
  if (ballDia > R + FLOWLINE_MATCH_TOL_MM) {
    return {
      error:
        `ball dia ${ballDia} mm is too large for the measured ` +
        `trough radius R${R} mm — tool mismatch, a ball wider ` +
        `than the radius cannot step flow passes between the ` +
        `boundary curves (that is core-box fluting territory); ` +
        `record a ball-nose no larger than the radius ` +
        `(no silent substitution is made)`,
    };
  }
  if (ballDia < 2 - FLOWLINE_MATCH_TOL_MM) {
    return {
      error:
        `ball dia ${ballDia} mm is too tiny for the measured ` +
        `trough depth ${depth} mm — tool mismatch, a much ` +
        `smaller ball cannot finish the surface at a sane ` +
        `stepover; record a ball-nose at least 2 mm ` +
        `(no silent substitution is made)`,
    };
  }
  if (!(stepover >= ballDia / 4 - FLOWLINE_MATCH_TOL_MM) ||
      stepover > ballDia + FLOWLINE_MATCH_TOL_MM) {
    return {
      error:
        `stepover ${stepover} mm is outside the ball dia ` +
        `${ballDia} mm stepover territory (dia/4..dia) — ` +
        `the arc stepover/scallop would be guessed; record ` +
        `the true arc stepover`,
    };
  }
  if (!(rasterStepover >= ballDia / 4 - FLOWLINE_MATCH_TOL_MM) ||
      rasterStepover > ballDia + FLOWLINE_MATCH_TOL_MM) {
    return {
      error:
        `raster stepover ${rasterStepover} mm is outside the ` +
        `ball dia ${ballDia} mm stepover territory (dia/4..dia) ` +
        `— the raster scallop would be guessed; record the ` +
        `true raster stepover`,
    };
  }
  const intervals = flowlineIntervals({
    radius_mm: R, depth_mm: depth, stepover_mm: stepover,
  });
  if (passCount !== intervals + 1 ||
      Math.abs(actualStepover - wantArc / intervals) >
        FLOWLINE_MATCH_TOL_MM) {
    return {
      error:
        `pass count ${passCount} / actual stepover ` +
        `${actualStepover} mm is not the measured surface arc ` +
        `${wantArc.toFixed(2)} mm at stepover ${stepover} mm ` +
        `(${intervals + 1} passes, actual ` +
        `${(wantArc / intervals).toFixed(2)} mm) — refusing ` +
        `to fly guessed flow passes; re-plan from the STEP`,
    };
  }
  const wantLevels = flowlineLevels({
    depth_mm: depth, ball_dia_mm: ballDia,
  });
  if (levels !== wantLevels) {
    return {
      error:
        `levels ${levels} is not the measured depth ${depth} ` +
        `mm at ball dia ${ballDia} mm (${wantLevels} stepdown ` +
        `levels) — inconsistent record; re-plan from the STEP`,
    };
  }
  const wantFlowline = flowlineScallopMm(R, ballDia, actualStepover);
  const wantRaster = flowlineRasterScallopMm({
    radius_mm: R, depth_mm: depth, ball_dia_mm: ballDia,
    raster_stepover_mm: rasterStepover,
  });
  if (Math.abs(flowlineScallop - wantFlowline) > 0.01 ||
      Math.abs(rasterScallop - wantRaster) > 0.01 ||
      Math.abs(reduction - (rasterScallop - flowlineScallop)) > 0.01) {
    return {
      error:
        `flowline scallop ${flowlineScallop} mm / raster ` +
        `scallop ${rasterScallop} mm / reduction ${reduction} ` +
        `mm is not the measured radius R${R} mm / ball dia ` +
        `${ballDia} mm / actual stepover ${actualStepover} mm ` +
        `scallop (${wantFlowline.toFixed(3)} mm flowline, ` +
        `${wantRaster.toFixed(3)} mm raster at the boundary ` +
        `curves) — inconsistent record, the scallop claim ` +
        `would be guessed; re-plan from the STEP`,
    };
  }
  if (Math.abs(passLength - (length - ballDia)) >
      FLOWLINE_MATCH_TOL_MM || passLength <= 0) {
    return {
      error:
        `pass length ${passLength} mm is not the measured ` +
        `centreline ${length} mm inset by the ball dia ` +
        `${ballDia} mm at the stopped end walls — refusing ` +
        `to flow into the end walls; re-plan from the STEP`,
    };
  }
  if (r.edge !== undefined && r.edge !== "bottom") {
    return {
      error:
        `edge ${JSON.stringify(r.edge)} is not a measured opening ` +
        `face (absent = top face, "bottom" = bottom face side-B) ` +
        `— refusing to guess which setup flowlines the trough`,
    };
  }
  if (r.edge === "bottom" && !finite(r.opening_z_mm)) {
    return {
      error:
        "bottom flowline record carries no measured " +
        "opening_z_mm — the face the depth measures from is " +
        "part of the design",
    };
  }
  return {
    record: {
      start_mm: [start[0], start[1]],
      end_mm: [end[0], end[1]],
      length_mm: length,
      radius_mm: R,
      depth_mm: depth,
      boundary_span_mm: span,
      boundary_angle_deg: angleDeg,
      arc_length_mm: arc,
      edge_land_mm: edgeLand,
      ball_dia_mm: ballDia,
      tool_source: typeof r.tool_source === "string" ? r.tool_source : "",
      stepover_mm: stepover,
      actual_stepover_mm: actualStepover,
      pass_count: passCount,
      levels,
      raster_stepover_mm: rasterStepover,
      raster_scallop_mm: rasterScallop,
      flowline_scallop_mm: flowlineScallop,
      scallop_reduction_mm: reduction,
      pass_length_mm: passLength,
      ...(r.edge === "bottom"
        ? { edge: "bottom" as const, opening_z_mm: r.opening_z_mm as number }
        : {}),
    },
  };
}
