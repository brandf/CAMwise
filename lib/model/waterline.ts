// Modeled waterline (v428waterline) — one definition
// of the measured record and its validation, consumed
// by the classifier, the planner, the generator, the
// side-B synthesis, and the sim alike. Never fork these
// rules: a record the classifier emits is exactly the
// record the generator flies and the sim declares, and
// a hostile record (opening radius inconsistent with
// floor radius / depth / wall angle, ball too large for
// the floor or too tiny to finish, stepdown/level/
// scallop arithmetic wrong) is no record everywhere —
// named, never guessed.
//
// Waterline geometry: a steep conical crater wall
// (wall angle phi 55..85deg from horizontal, flat floor
// disc, circular opening on a face). Area raster /
// scallop finishing rows are horizontal: on a steep
// face their along-wall spacing is stepover/cos(phi),
// which blows past the ball diameter and leaves the
// wall essentially uncut (leftover capped at the ball
// radius — rows miss the wall). Waterline finishing
// flies constant-Z contour rings tangent to the wall
// at a recorded Z stepdown (plus inner clearing rings
// per level), so the along-wall spacing is
// actual_stepdown/sin(phi) and the scallop is the
// ball-on-plane leftover at that spacing. Distinct
// from scallop/raster area finishing (horizontal rows,
// no constant-Z contours), rest machining (corner
// leftovers), pencil trace (valley contact line),
// v-carve (V-bit tapered pocket) and countersink/
// chamfer cones (no floor disc). All dimensions
// measured from the solid or recorded tool/stepdown/
// stepover data — never invented. A bottom record
// (edge="bottom": crater opens on the bottom face)
// flies only in the side-B flip setup, mirrored
// through the flip datum.

/** Tool/record match tolerance (mm). */
export const WATERLINE_MATCH_TOL_MM = 0.05;
/** Minimum land between a flown opening and a
 * neighbour/profile edge (mm). */
export const WATERLINE_MIN_LAND_MM = 1.5;

export interface WaterlineRecord {
  /** Crater axis centre, side-A frame; a bottom
   * record mirrors with its layer. */
  centre_mm: [number, number];
  /** Opening radius at the opening face (mm):
   * floor_radius + depth/tan(phi). */
  opening_radius_mm: number;
  /** Flat floor disc radius (mm). */
  floor_radius_mm: number;
  /** Crater depth from opening face to floor (mm). */
  depth_mm: number;
  /** Steep wall angle from horizontal (deg), 55..85. */
  wall_angle_deg: number;
  /** Nearest opening edge to nearest profile edge. */
  edge_land_mm: number;
  /** Recorded ball-nose diameter (mm): no larger than
   * the floor radius (clearing rings must fit) and at
   * least 2 mm (smaller cannot finish the wall at a
   * sane stepdown). */
  ball_dia_mm: number;
  tool_source: string;
  /** Recorded (or ball-dia/4 default) maximum Z
   * stepdown between contour levels (mm). */
  stepdown_mm: number;
  /** Constant-Z contour levels flown (intervals+1,
   * first tangent at the opening edge, last tangent
   * to wall and floor together). */
  level_count: number;
  /** Actual Z stepdown: contact-depth span /
   * intervals, span = depth - rb(1-cos phi). */
  actual_stepdown_mm: number;
  /** Along-wall spacing between contours:
   * actual_stepdown/sin(phi). */
  wall_spacing_mm: number;
  /** Recorded (or ball-dia/2 default) raster stepover
   * the raster-only scallop is measured against. */
  raster_stepover_mm: number;
  /** Raster-only scallop on the steep wall: ball
   * leftover at along-wall spacing stepover/cos(phi),
   * capped at the ball radius when rows miss. */
  raster_scallop_mm: number;
  /** Waterline scallop: ball leftover at the
   * along-wall contour spacing. */
  waterline_scallop_mm: number;
  /** raster_scallop - waterline_scallop. */
  scallop_reduction_mm: number;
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

/** Opening radius from measured floor/depth/wall. */
export function waterlineOpeningRadiusMm(
  floorRadiusMm: number, depthMm: number, wallAngleDeg: number,
): number {
  const phi = (wallAngleDeg * Math.PI) / 180;
  return floorRadiusMm + depthMm / Math.tan(phi);
}

/** Contact-depth span of the contour levels: first
 * contour tangent at the opening edge (contact depth
 * 0), last tangent to wall and floor together
 * (contact depth depth - rb(1-cos phi)). */
export function waterlineContactSpanMm(
  rec: Pick<WaterlineRecord,
    "depth_mm" | "wall_angle_deg" | "ball_dia_mm">,
): number {
  const phi = (rec.wall_angle_deg * Math.PI) / 180;
  return rec.depth_mm - (rec.ball_dia_mm / 2) * (1 - Math.cos(phi));
}

/** Contour intervals at the recorded stepdown. */
export function waterlineIntervals(
  rec: Pick<WaterlineRecord,
    "depth_mm" | "wall_angle_deg" | "ball_dia_mm" | "stepdown_mm">,
): number {
  return Math.max(1, Math.ceil(
    waterlineContactSpanMm(rec) / rec.stepdown_mm - 1e-9));
}

/** Ball-on-plane scallop leftover at a pass spacing,
 * capped at the ball radius (spacing at/over the ball
 * diameter leaves the surface uncut between passes). */
export function waterlineScallopMm(
  ballDiaMm: number, spacingMm: number,
): number {
  const rb = ballDiaMm / 2;
  if (spacingMm >= ballDiaMm) return rb;
  return rb - Math.sqrt(Math.max(0, rb * rb - (spacingMm / 2) ** 2));
}

/** Raster-only scallop on the steep wall. */
export function waterlineRasterScallopMm(
  rec: Pick<WaterlineRecord,
    "wall_angle_deg" | "ball_dia_mm" | "raster_stepover_mm">,
): number {
  const phi = (rec.wall_angle_deg * Math.PI) / 180;
  return waterlineScallopMm(
    rec.ball_dia_mm, rec.raster_stepover_mm / Math.cos(phi));
}

/** Contour levels: contact depth (below opening face),
 * ball-centre radius and ball-centre depth below the
 * opening face for each constant-Z contour ring. The
 * ball centre sits rb along the inward wall normal
 * (-sin phi radial, +cos phi up) from the contact
 * point on the wall. */
export function waterlineLevelsMm(
  rec: WaterlineRecord,
): { contact_depth_mm: number; centre_radius_mm: number;
     centre_depth_mm: number }[] {
  const phi = (rec.wall_angle_deg * Math.PI) / 180;
  const rb = rec.ball_dia_mm / 2;
  const intervals = rec.level_count - 1;
  const span = waterlineContactSpanMm(rec);
  const out: { contact_depth_mm: number; centre_radius_mm: number;
    centre_depth_mm: number }[] = [];
  for (let i = 0; i <= intervals; i++) {
    const contactDepth = (span * i) / intervals;
    const contactRadius =
      rec.opening_radius_mm - contactDepth / Math.tan(phi);
    out.push({
      contact_depth_mm: contactDepth,
      centre_radius_mm: contactRadius - rb * Math.sin(phi),
      centre_depth_mm: contactDepth - rb * Math.cos(phi),
    });
  }
  return out;
}

/** True when (x,y) lies in the declared opening disc. */
export function waterlineVoidContainsMm(
  rec: WaterlineRecord, x: number, y: number,
): boolean {
  return Math.hypot(x - rec.centre_mm[0], y - rec.centre_mm[1]) <=
    rec.opening_radius_mm + 1e-9;
}

/** Distance from a point to the opening disc (0
 * inside): neighbour/clamp clearance measure. */
export function waterlineDiscDistanceMm(
  rec: WaterlineRecord, x: number, y: number,
): number {
  return Math.max(0,
    Math.hypot(x - rec.centre_mm[0], y - rec.centre_mm[1]) -
      rec.opening_radius_mm);
}

/** Crater surface depth below the opening face at a
 * radial offset from the axis (0 outside the opening,
 * depth_mm on the floor disc). */
export function waterlineSurfaceDepthMm(
  rec: Pick<WaterlineRecord,
    "opening_radius_mm" | "floor_radius_mm" | "depth_mm" |
    "wall_angle_deg">,
  radiusMm: number,
): number {
  if (radiusMm >= rec.opening_radius_mm) return 0;
  if (radiusMm <= rec.floor_radius_mm) return rec.depth_mm;
  const phi = (rec.wall_angle_deg * Math.PI) / 180;
  return (rec.opening_radius_mm - radiusMm) * Math.tan(phi);
}

export function waterlineIsBottomEdge(
  rec: Pick<WaterlineRecord, "edge">,
): boolean {
  return rec.edge === "bottom";
}

/** Validate a stored waterline record. Returns the
 * record or an error sentence naming the defect.
 * Consistency is exact: opening radius is the floor/
 * depth/wall arithmetic, dims sit in the steep-wall
 * territory, the recorded ball fits the floor,
 * stepdown/level/spacing counts and scallop
 * arithmetic are the measured wall. */
export function validateWaterlineRecord(
  raw: unknown,
): { record: WaterlineRecord } | { error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { error: "no est.waterline record" };
  }
  const r = raw as Record<string, unknown>;
  if (!pt(r.centre_mm)) {
    return {
      error:
        "centre_mm is not a measured [x,y] crater axis " +
        "centre — the wall position is part of the design",
    };
  }
  const centre = r.centre_mm as [number, number];
  for (const key of [
    "opening_radius_mm", "floor_radius_mm", "depth_mm",
    "wall_angle_deg", "edge_land_mm", "ball_dia_mm",
    "stepdown_mm", "level_count", "actual_stepdown_mm",
    "wall_spacing_mm", "raster_stepover_mm",
    "raster_scallop_mm", "waterline_scallop_mm",
    "scallop_reduction_mm",
  ] as const) {
    if (!finite(r[key])) return { error: `${key} is not a finite number` };
  }
  const openingR = r.opening_radius_mm as number;
  const floorR = r.floor_radius_mm as number;
  const depth = r.depth_mm as number;
  const wallDeg = r.wall_angle_deg as number;
  const edgeLand = r.edge_land_mm as number;
  const ballDia = r.ball_dia_mm as number;
  const stepdown = r.stepdown_mm as number;
  const levelCount = r.level_count as number;
  const actualStepdown = r.actual_stepdown_mm as number;
  const wallSpacing = r.wall_spacing_mm as number;
  const rasterStepover = r.raster_stepover_mm as number;
  const rasterScallop = r.raster_scallop_mm as number;
  const waterlineScallop = r.waterline_scallop_mm as number;
  const reduction = r.scallop_reduction_mm as number;
  if (!(wallDeg >= 55 && wallDeg <= 85) ||
      !(depth >= 4 && depth <= 16) ||
      !(floorR >= 8 && floorR <= 60)) {
    return {
      error:
        `steep wall angle ${wallDeg} deg / depth ${depth} mm / ` +
        `floor radius ${floorR} mm is outside the waterline ` +
        `territory (wall 55..85 deg steep, depth 4..16, floor ` +
        `radius 8..60) — ${wallDeg < 55
          ? "shallow slope, raster/scallop finishing owns this face"
          : wallDeg > 85
            ? "near-vertical wall, profile/pocket finishing owns it"
            : "ambiguous crater"}; remodel the wall or ` +
        `hand-finish it`,
    };
  }
  const phi = (wallDeg * Math.PI) / 180;
  const wantOpening = waterlineOpeningRadiusMm(floorR, depth, wallDeg);
  if (Math.abs(openingR - wantOpening) > 0.1) {
    return {
      error:
        `opening radius ${openingR} mm is not the measured floor ` +
        `radius ${floorR} mm / depth ${depth} mm / wall ` +
        `${wallDeg} deg opening (${wantOpening.toFixed(2)} mm) — ` +
        `inconsistent record, the steep wall would be guessed; ` +
        `re-plan from the STEP`,
    };
  }
  if (edgeLand < WATERLINE_MIN_LAND_MM - WATERLINE_MATCH_TOL_MM) {
    return {
      error:
        `edge land ${edgeLand} mm from the crater opening to ` +
        `the profile edge is below the ` +
        `${WATERLINE_MIN_LAND_MM} mm minimum — the opening ` +
        `would break out of the part edge; remodel the crater ` +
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
  if (ballDia > floorR + WATERLINE_MATCH_TOL_MM) {
    return {
      error:
        `ball dia ${ballDia} mm is too large for the measured ` +
        `floor radius ${floorR} mm — tool mismatch, the ball ` +
        `cannot clear the crater floor inside the steep wall; ` +
        `record a ball-nose no larger than the floor radius ` +
        `(no silent substitution is made)`,
    };
  }
  if (ballDia < 2 - WATERLINE_MATCH_TOL_MM) {
    return {
      error:
        `ball dia ${ballDia} mm is too tiny for the measured ` +
        `steep wall depth ${depth} mm — tool mismatch, a much ` +
        `smaller ball cannot finish the wall at a sane ` +
        `stepdown; record a ball-nose at least 2 mm ` +
        `(no silent substitution is made)`,
    };
  }
  if (!(stepdown >= ballDia / 8 - WATERLINE_MATCH_TOL_MM) ||
      stepdown > ballDia / 2 + WATERLINE_MATCH_TOL_MM) {
    return {
      error:
        `stepdown ${stepdown} mm is outside the ball dia ` +
        `${ballDia} mm stepdown territory (dia/8..dia/2) — ` +
        `the contour levels/scallop would be guessed; record ` +
        `the true Z stepdown`,
    };
  }
  if (!(rasterStepover >= ballDia / 4 - WATERLINE_MATCH_TOL_MM) ||
      rasterStepover > ballDia + WATERLINE_MATCH_TOL_MM) {
    return {
      error:
        `raster stepover ${rasterStepover} mm is outside the ` +
        `ball dia ${ballDia} mm stepover territory (dia/4..dia) ` +
        `— the raster scallop would be guessed; record the ` +
        `true raster stepover`,
    };
  }
  const intervals = waterlineIntervals({
    depth_mm: depth, wall_angle_deg: wallDeg,
    ball_dia_mm: ballDia, stepdown_mm: stepdown,
  });
  const span = waterlineContactSpanMm({
    depth_mm: depth, wall_angle_deg: wallDeg, ball_dia_mm: ballDia,
  });
  if (levelCount !== intervals + 1 ||
      Math.abs(actualStepdown - span / intervals) >
        WATERLINE_MATCH_TOL_MM ||
      Math.abs(wallSpacing - actualStepdown / Math.sin(phi)) >
        WATERLINE_MATCH_TOL_MM) {
    return {
      error:
        `level count ${levelCount} / actual stepdown ` +
        `${actualStepdown} mm / wall spacing ${wallSpacing} mm ` +
        `is not the measured depth ${depth} mm / wall ` +
        `${wallDeg} deg / ball dia ${ballDia} mm at stepdown ` +
        `${stepdown} mm (${intervals + 1} levels, actual ` +
        `${(span / intervals).toFixed(2)} mm) — refusing to fly ` +
        `guessed contour levels; re-plan from the STEP`,
    };
  }
  const wantWaterline = waterlineScallopMm(ballDia, wallSpacing);
  const wantRaster = waterlineRasterScallopMm({
    wall_angle_deg: wallDeg, ball_dia_mm: ballDia,
    raster_stepover_mm: rasterStepover,
  });
  if (Math.abs(waterlineScallop - wantWaterline) > 0.01 ||
      Math.abs(rasterScallop - wantRaster) > 0.01 ||
      Math.abs(reduction - (rasterScallop - waterlineScallop)) > 0.01) {
    return {
      error:
        `waterline scallop ${waterlineScallop} mm / raster ` +
        `scallop ${rasterScallop} mm / reduction ${reduction} ` +
        `mm is not the measured wall ${wallDeg} deg / ball dia ` +
        `${ballDia} mm / wall spacing ${wallSpacing} mm scallop ` +
        `(${wantWaterline.toFixed(3)} mm waterline, ` +
        `${wantRaster.toFixed(3)} mm raster) — inconsistent ` +
        `record, the scallop claim would be guessed; re-plan ` +
        `from the STEP`,
    };
  }
  if (r.edge !== undefined && r.edge !== "bottom") {
    return {
      error:
        `edge ${JSON.stringify(r.edge)} is not a measured opening ` +
        `face (absent = top face, "bottom" = bottom face side-B) ` +
        `— refusing to guess which setup waterlines the wall`,
    };
  }
  if (r.edge === "bottom" && !finite(r.opening_z_mm)) {
    return {
      error:
        "bottom waterline record carries no measured " +
        "opening_z_mm — the face the depth measures from is " +
        "part of the design",
    };
  }
  return {
    record: {
      centre_mm: [centre[0], centre[1]],
      opening_radius_mm: openingR,
      floor_radius_mm: floorR,
      depth_mm: depth,
      wall_angle_deg: wallDeg,
      edge_land_mm: edgeLand,
      ball_dia_mm: ballDia,
      tool_source: typeof r.tool_source === "string" ? r.tool_source : "",
      stepdown_mm: stepdown,
      level_count: levelCount,
      actual_stepdown_mm: actualStepdown,
      wall_spacing_mm: wallSpacing,
      raster_stepover_mm: rasterStepover,
      raster_scallop_mm: rasterScallop,
      waterline_scallop_mm: waterlineScallop,
      scallop_reduction_mm: reduction,
      ...(r.edge === "bottom"
        ? { edge: "bottom" as const, opening_z_mm: r.opening_z_mm as number }
        : {}),
    },
  };
}
