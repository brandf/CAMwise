// Modeled pencil trace (v428penciltrace) — one
// definition of the measured record and its
// validation, consumed by the classifier, the planner,
// the generator, the side-B synthesis, and the sim
// alike. Never fork these rules: a record the
// classifier emits is exactly the record the generator
// flies and the sim declares, and a hostile record
// (opening width inconsistent with fillet radius /
// depth / wall angle, ball too large to reach the
// valley contact line or too tiny to clean it,
// leftover arithmetic wrong, trace length not the
// contact line inset by the ball radius) is no record
// everywhere — named, never guessed.
//
// Pencil geometry: a straight internal valley — two
// symmetric slanted planar walls tangent to a concave
// fillet arc (radius R, wall angle phi from horizontal,
// stopped flat ends) opening on a face. Area raster /
// scallop finishing leaves a scallop ridge on the
// valley contact line (the fillet bottom line); the
// pencil trace flies a recorded ball-nose (radius
// rb <= R) along that contact line after valley
// finishing passes across the profile, reducing the
// measured valley-line leftover to zero. Distinct
// from fluting (half-round channel, core-box, no
// walls), a fold V-groove (sharp apex spanning the
// profile), and raster/scallop/rest area finishing
// (no contact-line trace). All dimensions measured
// from the solid or recorded tool/stepover data —
// never invented. A bottom record (edge="bottom":
// valley opens on the bottom face) flies only in the
// side-B flip setup, mirrored through the flip datum.

/** Tool/record match tolerance (mm). */
export const PENCILTRACE_MATCH_TOL_MM = 0.05;
/** Minimum land between a flown valley opening and a
 * neighbour/profile edge (mm). */
export const PENCILTRACE_MIN_LAND_MM = 1.5;

export interface PencilTraceRecord {
  /** Valley contact line endpoints (fillet bottom line
   * ends at the stopped end walls), side-A frame; a
   * bottom record mirrors with its layer. */
  start_mm: [number, number];
  end_mm: [number, number];
  /** Contact line length (measured centre distance). */
  length_mm: number;
  /** Concave fillet radius (mm). */
  fillet_radius_mm: number;
  /** Valley depth from the opening face to the
   * contact line (mm). */
  depth_mm: number;
  /** Opening width at the face (mm):
   * 2*(R sin phi + (depth - R(1-cos phi))/tan phi). */
  opening_width_mm: number;
  /** Symmetric wall angle from horizontal (deg). */
  wall_angle_deg: number;
  /** Nearest opening edge to nearest profile edge. */
  edge_land_mm: number;
  /** Recorded ball-nose diameter (mm), radius <= R
   * and >= R/2 (dia >= R): larger cannot reach the
   * contact line without gouging the walls, smaller
   * cannot clean the raster scallop ridge. */
  ball_dia_mm: number;
  tool_source: string;
  /** Recorded (or ball-dia/2 default) maximum raster
   * stepover across the valley profile (mm). */
  raster_stepover_mm: number;
  /** Actual finishing stepover: profile arc length /
   * an odd interval count (centre ridge stands
   * between raster passes for the trace to clean). */
  actual_stepover_mm: number;
  /** Finishing passes across the profile (intervals+1). */
  pass_count: number;
  /** Stepdown levels to the measured depth. */
  levels: number;
  /** Raster-only scallop leftover on the contact
   * line: actual_stepover^2/8 * (1/rb - 1/R). */
  raster_leftover_mm: number;
  /** Leftover after the pencil trace: zero, the ball
   * is tangent to the fillet on the contact line. */
  pencil_leftover_mm: number;
  /** raster_leftover - pencil_leftover. */
  leftover_reduction_mm: number;
  /** Ball clearance to each sloping wall on the
   * contact line: (R-rb)(1-cos phi). */
  wall_clearance_mm: number;
  /** Flown trace length: contact line inset by the
   * ball radius at each stopped end wall. */
  trace_length_mm: number;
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

/** Opening width from measured fillet/depth/wall. */
export function penciltraceOpeningWidthMm(
  radiusMm: number, depthMm: number, wallAngleDeg: number,
): number {
  const phi = (wallAngleDeg * Math.PI) / 180;
  return 2 * (radiusMm * Math.sin(phi) +
    (depthMm - radiusMm * (1 - Math.cos(phi))) / Math.tan(phi));
}

/** Valley profile arc length across the section:
 * two tangent walls + the fillet arc. */
export function penciltraceProfileLengthMm(
  rec: Pick<PencilTraceRecord,
    "fillet_radius_mm" | "depth_mm" | "wall_angle_deg">,
): number {
  const phi = (rec.wall_angle_deg * Math.PI) / 180;
  const tangentDepth =
    rec.depth_mm - rec.fillet_radius_mm * (1 - Math.cos(phi));
  return 2 * (tangentDepth / Math.sin(phi)) +
    2 * phi * rec.fillet_radius_mm;
}

/** Finishing interval count: odd, so the contact
 * line ridge stands between raster passes. */
export function penciltraceIntervals(
  rec: Pick<PencilTraceRecord,
    "fillet_radius_mm" | "depth_mm" | "wall_angle_deg" |
    "raster_stepover_mm">,
): number {
  let n = Math.max(1, Math.ceil(
    penciltraceProfileLengthMm(rec) / rec.raster_stepover_mm - 1e-9));
  if (n % 2 === 0) n += 1;
  return n;
}

/** Raster scallop leftover on the contact line. */
export function penciltraceRasterLeftoverMm(
  radiusMm: number, ballDiaMm: number, actualStepoverMm: number,
): number {
  const rb = ballDiaMm / 2;
  return (actualStepoverMm ** 2 / 8) * (1 / rb - 1 / radiusMm);
}

/** Stepdown levels: at most one ball radius/level. */
export function penciltraceLevels(
  rec: Pick<PencilTraceRecord, "depth_mm" | "ball_dia_mm">,
): number {
  return Math.max(1, Math.ceil(rec.depth_mm / (rec.ball_dia_mm / 2) - 1e-9));
}

/** Axis unit + across unit of the contact line. */
export function penciltraceFrame(
  rec: Pick<PencilTraceRecord, "start_mm" | "end_mm">,
): { ux: number; uy: number; vx: number; vy: number; length: number } {
  const dx = rec.end_mm[0] - rec.start_mm[0];
  const dy = rec.end_mm[1] - rec.start_mm[1];
  const length = Math.hypot(dx, dy);
  const ux = length > 0 ? dx / length : 1;
  const uy = length > 0 ? dy / length : 0;
  return { ux, uy, vx: -uy, vy: ux, length };
}

/** Flown trace endpoints: contact line inset by the
 * ball radius at each stopped end wall. */
export function penciltraceTraceEndsMm(
  rec: PencilTraceRecord,
): [[number, number], [number, number]] {
  const { ux, uy } = penciltraceFrame(rec);
  const rb = rec.ball_dia_mm / 2;
  return [
    [rec.start_mm[0] + ux * rb, rec.start_mm[1] + uy * rb],
    [rec.end_mm[0] - ux * rb, rec.end_mm[1] - uy * rb],
  ];
}

/** True when (x,y) lies in the declared valley
 * opening rectangle. */
export function penciltraceVoidContainsMm(
  rec: PencilTraceRecord, x: number, y: number,
): boolean {
  const { ux, uy, vx, vy, length } = penciltraceFrame(rec);
  const dx = x - rec.start_mm[0];
  const dy = y - rec.start_mm[1];
  const along = dx * ux + dy * uy;
  const across = dx * vx + dy * vy;
  return along >= -1e-9 && along <= length + 1e-9 &&
    Math.abs(across) <= rec.opening_width_mm / 2 + 1e-9;
}

/** Distance from a point to the opening rectangle
 * (0 inside): neighbour/clamp clearance measure. */
export function penciltraceRectDistanceMm(
  rec: PencilTraceRecord, x: number, y: number,
): number {
  const { ux, uy, vx, vy, length } = penciltraceFrame(rec);
  const dx = x - rec.start_mm[0];
  const dy = y - rec.start_mm[1];
  const along = dx * ux + dy * uy;
  const across = dx * vx + dy * vy;
  const da = Math.max(0, -along, along - length);
  const dc = Math.max(0, Math.abs(across) - rec.opening_width_mm / 2);
  return Math.hypot(da, dc);
}

/** Valley surface depth below the opening face at an
 * across offset from the contact line (0 outside the
 * opening, depth_mm on the line). */
export function penciltraceSurfaceDepthMm(
  rec: Pick<PencilTraceRecord,
    "fillet_radius_mm" | "depth_mm" | "wall_angle_deg" |
    "opening_width_mm">,
  acrossMm: number,
): number {
  const R = rec.fillet_radius_mm;
  const phi = (rec.wall_angle_deg * Math.PI) / 180;
  const a = Math.abs(acrossMm);
  if (a >= rec.opening_width_mm / 2) return 0;
  if (a <= R * Math.sin(phi)) {
    return rec.depth_mm - R + Math.sqrt(Math.max(0, R * R - a * a));
  }
  const tangentDepth = rec.depth_mm - R * (1 - Math.cos(phi));
  return Math.max(0,
    tangentDepth - (a - R * Math.sin(phi)) * Math.tan(phi));
}

/** Ball-centre locus of the finishing passes: across
 * offset + centre depth below the opening face for
 * each pass, contact points spaced by actual
 * stepover along the profile from one opening edge
 * to the other (odd intervals: no pass on the
 * contact line — that ridge is the pencil trace's). */
export function penciltracePassesMm(
  rec: PencilTraceRecord,
): { across_mm: number; centre_depth_mm: number }[] {
  const R = rec.fillet_radius_mm;
  const rb = rec.ball_dia_mm / 2;
  const phi = (rec.wall_angle_deg * Math.PI) / 180;
  const tangentDepth = rec.depth_mm - R * (1 - Math.cos(phi));
  const wallLen = tangentDepth / Math.sin(phi);
  const arcLen = 2 * phi * R;
  const profile = 2 * wallLen + arcLen;
  const intervals = rec.pass_count - 1;
  const out: { across_mm: number; centre_depth_mm: number }[] = [];
  for (let i = 0; i <= intervals; i++) {
    const s = (profile * i) / intervals;
    if (s < wallLen) {
      // Left wall, contact from opening edge down.
      const contactDepth = s * Math.sin(phi);
      const contactAcross = -(rec.opening_width_mm / 2 -
        contactDepth / Math.tan(phi));
      out.push({
        across_mm: contactAcross + rb * Math.sin(phi),
        centre_depth_mm: contactDepth - rb * Math.cos(phi),
      });
    } else if (s > wallLen + arcLen) {
      const s2 = profile - s;
      const contactDepth = s2 * Math.sin(phi);
      const contactAcross = rec.opening_width_mm / 2 -
        contactDepth / Math.tan(phi);
      out.push({
        across_mm: contactAcross - rb * Math.sin(phi),
        centre_depth_mm: contactDepth - rb * Math.cos(phi),
      });
    } else {
      const theta = -phi + (s - wallLen) / R;
      out.push({
        across_mm: (R - rb) * Math.sin(theta),
        centre_depth_mm:
          rec.depth_mm - R + (R - rb) * Math.cos(theta),
      });
    }
  }
  return out;
}

export function penciltraceIsBottomEdge(
  rec: Pick<PencilTraceRecord, "edge">,
): boolean {
  return rec.edge === "bottom";
}

/** Validate a stored pencil trace record. Returns the
 * record or an error sentence naming the defect.
 * Consistency is exact: length is the measured contact
 * line, opening width is the fillet/depth/wall
 * arithmetic, dims sit in the valley territory, the
 * recorded ball fits the fillet, stepover/pass/level
 * counts and leftover arithmetic are the measured
 * profile, trace length is the line inset by the ball
 * radius. */
export function validatePencilTraceRecord(
  raw: unknown,
): { record: PencilTraceRecord } | { error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { error: "no est.penciltrace record" };
  }
  const r = raw as Record<string, unknown>;
  if (!pt(r.start_mm) || !pt(r.end_mm)) {
    return {
      error:
        "start_mm/end_mm are not measured [x,y] contact line " +
        "endpoints — the valley line is part of the design",
    };
  }
  const start = r.start_mm as [number, number];
  const end = r.end_mm as [number, number];
  for (const key of [
    "length_mm", "fillet_radius_mm", "depth_mm", "opening_width_mm",
    "wall_angle_deg", "edge_land_mm", "ball_dia_mm",
    "raster_stepover_mm", "actual_stepover_mm", "pass_count",
    "levels", "raster_leftover_mm", "pencil_leftover_mm",
    "leftover_reduction_mm", "wall_clearance_mm", "trace_length_mm",
  ] as const) {
    if (!finite(r[key])) return { error: `${key} is not a finite number` };
  }
  const length = r.length_mm as number;
  const R = r.fillet_radius_mm as number;
  const depth = r.depth_mm as number;
  const opening = r.opening_width_mm as number;
  const wallDeg = r.wall_angle_deg as number;
  const edgeLand = r.edge_land_mm as number;
  const ballDia = r.ball_dia_mm as number;
  const stepover = r.raster_stepover_mm as number;
  const actualStepover = r.actual_stepover_mm as number;
  const passCount = r.pass_count as number;
  const levels = r.levels as number;
  const rasterLeftover = r.raster_leftover_mm as number;
  const pencilLeftover = r.pencil_leftover_mm as number;
  const reduction = r.leftover_reduction_mm as number;
  const wallClearance = r.wall_clearance_mm as number;
  const traceLength = r.trace_length_mm as number;
  const measuredLength = Math.hypot(end[0] - start[0], end[1] - start[1]);
  if (Math.abs(length - measuredLength) > PENCILTRACE_MATCH_TOL_MM) {
    return {
      error:
        `length ${length} mm is not the measured contact line ` +
        `(${start[0]},${start[1]})-(${end[0]},${end[1]}) ` +
        `(${measuredLength.toFixed(2)} mm) — refusing to trace ` +
        `a guessed valley line; re-plan from the STEP`,
    };
  }
  if (Math.abs(end[0] - start[0]) > PENCILTRACE_MATCH_TOL_MM &&
      Math.abs(end[1] - start[1]) > PENCILTRACE_MATCH_TOL_MM) {
    return {
      error:
        `contact line (${start[0]},${start[1]})-(${end[0]},${end[1]}) ` +
        `is not axis-aligned — diagonal valleys are not claimed; ` +
        `remodel the valley axis-aligned or hand-finish it`,
    };
  }
  if (!(R >= 2 && R <= 12) || !(depth >= 3 && depth <= 10) ||
      !(length >= 30 && length <= 220) ||
      !(wallDeg >= 25 && wallDeg <= 70)) {
    return {
      error:
        `valley fillet radius R${R} mm / depth ${depth} mm / ` +
        `length ${length} mm / wall angle ${wallDeg} deg is ` +
        `outside the pencil-trace territory (radius 2..12, ` +
        `depth 3..10, length 30..220, wall 25..70 deg) — ` +
        `ambiguous valley, not a traceable fillet ` +
        `intersection; remodel the valley or hand-finish it`,
    };
  }
  const phi = (wallDeg * Math.PI) / 180;
  if (depth < R * (1 - Math.cos(phi)) + 0.5) {
    return {
      error:
        `valley depth ${depth} mm barely reaches the fillet ` +
        `tangent at R${R} mm wall ${wallDeg} deg — shallow ` +
        `valley, the walls do not stand; remodel deeper`,
    };
  }
  const wantOpening = penciltraceOpeningWidthMm(R, depth, wallDeg);
  if (Math.abs(opening - wantOpening) > 0.1) {
    return {
      error:
        `opening width ${opening} mm is not the measured fillet ` +
        `R${R} mm / depth ${depth} mm / wall ${wallDeg} deg ` +
        `opening (${wantOpening.toFixed(2)} mm) — inconsistent ` +
        `record, the valley walls would be guessed; re-plan ` +
        `from the STEP`,
    };
  }
  if (edgeLand < PENCILTRACE_MIN_LAND_MM - PENCILTRACE_MATCH_TOL_MM) {
    return {
      error:
        `edge land ${edgeLand} mm from the valley opening to ` +
        `the profile edge is below the ` +
        `${PENCILTRACE_MIN_LAND_MM} mm minimum — the opening ` +
        `would break out of the part edge; remodel the valley ` +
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
  if (ballDia > 2 * R + PENCILTRACE_MATCH_TOL_MM) {
    return {
      error:
        `ball dia ${ballDia} mm is too large for the measured ` +
        `fillet R${R} mm — tool mismatch, the ball cannot ` +
        `reach the valley contact line without gouging the ` +
        `walls; record a ball-nose no larger than the fillet ` +
        `diameter (no silent substitution is made)`,
    };
  }
  if (ballDia < R - PENCILTRACE_MATCH_TOL_MM) {
    return {
      error:
        `ball dia ${ballDia} mm is too tiny for the measured ` +
        `fillet R${R} mm — tool mismatch, a much smaller ball ` +
        `cannot clean the raster scallop ridge on the contact ` +
        `line; record a ball-nose at least the fillet radius ` +
        `in diameter (no silent substitution is made)`,
    };
  }
  if (!(stepover >= ballDia / 4 - PENCILTRACE_MATCH_TOL_MM) ||
      stepover > ballDia + PENCILTRACE_MATCH_TOL_MM) {
    return {
      error:
        `raster stepover ${stepover} mm is outside the ball ` +
        `dia ${ballDia} mm stepover territory (dia/4..dia) — ` +
        `the scallop leftover would be guessed; record the ` +
        `true raster stepover`,
    };
  }
  const profile = penciltraceProfileLengthMm({
    fillet_radius_mm: R, depth_mm: depth, wall_angle_deg: wallDeg,
  });
  const intervals = penciltraceIntervals({
    fillet_radius_mm: R, depth_mm: depth, wall_angle_deg: wallDeg,
    raster_stepover_mm: stepover,
  });
  if (passCount !== intervals + 1 ||
      Math.abs(actualStepover - profile / intervals) >
        PENCILTRACE_MATCH_TOL_MM) {
    return {
      error:
        `pass count ${passCount} / actual stepover ` +
        `${actualStepover} mm is not the measured valley ` +
        `profile ${profile.toFixed(2)} mm at stepover ` +
        `${stepover} mm (${intervals + 1} passes, actual ` +
        `${(profile / intervals).toFixed(2)} mm) — refusing ` +
        `to fly guessed finishing passes; re-plan from the STEP`,
    };
  }
  const wantLevels = penciltraceLevels({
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
  const wantLeftover = penciltraceRasterLeftoverMm(
    R, ballDia, actualStepover);
  if (Math.abs(rasterLeftover - wantLeftover) > 0.01 ||
      Math.abs(pencilLeftover) > 0.001 ||
      Math.abs(reduction - (rasterLeftover - pencilLeftover)) > 0.01) {
    return {
      error:
        `raster leftover ${rasterLeftover} mm / pencil leftover ` +
        `${pencilLeftover} mm / reduction ${reduction} mm is ` +
        `not the measured fillet R${R} mm / ball dia ${ballDia} ` +
        `mm / actual stepover ${actualStepover} mm scallop ` +
        `(${wantLeftover.toFixed(3)} mm raster, 0 pencil) — ` +
        `inconsistent record, the leftover claim would be ` +
        `guessed; re-plan from the STEP`,
    };
  }
  const wantClearance = (R - ballDia / 2) * (1 - Math.cos(phi));
  if (Math.abs(wallClearance - wantClearance) >
      PENCILTRACE_MATCH_TOL_MM) {
    return {
      error:
        `wall clearance ${wallClearance} mm is not the measured ` +
        `fillet R${R} mm / ball dia ${ballDia} mm / wall ` +
        `${wallDeg} deg clearance (${wantClearance.toFixed(2)} ` +
        `mm) — inconsistent record; re-plan from the STEP`,
    };
  }
  if (Math.abs(traceLength - (length - ballDia)) >
      PENCILTRACE_MATCH_TOL_MM || traceLength <= 0) {
    return {
      error:
        `trace length ${traceLength} mm is not the measured ` +
        `contact line ${length} mm inset by the ball dia ` +
        `${ballDia} mm at the stopped end walls — refusing ` +
        `to trace into the end walls; re-plan from the STEP`,
    };
  }
  if (r.edge !== undefined && r.edge !== "bottom") {
    return {
      error:
        `edge ${JSON.stringify(r.edge)} is not a measured opening ` +
        `face (absent = top face, "bottom" = bottom face side-B) ` +
        `— refusing to guess which setup traces the valley`,
    };
  }
  if (r.edge === "bottom" && !finite(r.opening_z_mm)) {
    return {
      error:
        "bottom pencil trace record carries no measured " +
        "opening_z_mm — the face the depth measures from is " +
        "part of the design",
    };
  }
  return {
    record: {
      start_mm: [start[0], start[1]],
      end_mm: [end[0], end[1]],
      length_mm: length,
      fillet_radius_mm: R,
      depth_mm: depth,
      opening_width_mm: opening,
      wall_angle_deg: wallDeg,
      edge_land_mm: edgeLand,
      ball_dia_mm: ballDia,
      tool_source: typeof r.tool_source === "string" ? r.tool_source : "",
      raster_stepover_mm: stepover,
      actual_stepover_mm: actualStepover,
      pass_count: passCount,
      levels,
      raster_leftover_mm: rasterLeftover,
      pencil_leftover_mm: pencilLeftover,
      leftover_reduction_mm: reduction,
      wall_clearance_mm: wallClearance,
      trace_length_mm: traceLength,
      ...(r.edge === "bottom"
        ? { edge: "bottom" as const, opening_z_mm: r.opening_z_mm as number }
        : {}),
    },
  };
}
