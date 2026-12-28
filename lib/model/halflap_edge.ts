// Modeled half-lap edge joint
// (v428halflapedge) — one definition of the
// measured record and its validation, consumed by
// the classifier, the planner, the generator, the
// side-B synthesis, and the sim alike. Never fork
// these rules: a record the classifier emits is
// exactly the record the generator flies and the
// sim declares, and a hostile record (tool set
// mismatching the measured lap, depth/shoulder
// inconsistent with length/thickness, mating
// clearance arithmetic wrong or interfering, a
// partial step span the disc envelope would
// overcut) is no record everywhere — named, never
// guessed.
//
// Joint geometry: a straight outer edge of a board
// (height = board thickness) carrying a half-lap:
// lap material of lap_thickness (~half the board
// thickness) remaining over lap length width from
// the wall outline (the edge line) to the shoulder
// plane at shoulder_offset = width, the rest of
// the thickness over the lap removed (lap_depth =
// height - lap_thickness). A lower lap keeps the
// bottom half (lap face opens to the top face,
// flown side A); an upper lap keeps the top half
// (lap face opens to the bottom face, flown only
// side-B in a ready flip, mirrored). When one
// lower + one upper lap measure on the same part,
// the mating record carries the measured thickness
// clearance (height - lower thickness - upper
// thickness) and length clearance (upper length -
// lower length); boards mate flush only when
// clearance > 0 and length clearance >= 0 —
// otherwise the joint is named not flown, never
// flown on hope. Distinct from tongue-and-groove
// ownership (band pair with two cheeks/lips — a
// half-lap has one lap face and one shoulder),
// fingerjoint ownership (>= 2 bands), rebate/step
// ownership (remaining thickness far from half)
// and scotia/cove/bead form edges (cylindrical
// profiles — this joint is planar stepped) —
// verify-first, none of those opt-ins claim it
// correctly, and it is never double-flown. Flown
// in ONE contour pass per edge with a recorded
// halflap bit set (lower bit / upper bit: cutter
// disc over the lap-depth band, bearing over the
// lap-thickness band) whose lower/upper thickness
// + length and profile height match the measured
// joint; the bit axis rides outside the wall
// outline by the bearing radius (dia/2 - width
// > 0), tip at the tip plane, so the rotating
// envelope radius at height h is bearing + width
// inside the lap-depth waste band and bearing
// outside it, cutting exactly the modeled lap
// waste and preserving lap/shoulder surfaces. All
// dimensions are measured from the solid or
// recorded tool data — never invented. Heights in
// the record measure from the tip plane toward the
// face exactly as a top record measures them: for
// a lower lap the waste band is
// [lap_thickness, height] above the bottom tip
// plane; for an upper lap (bottom record) the
// waste band in its flipped setup frame is the
// same form against the flipped stock.

/** Tool/profile match tolerance (mm). */
export const HALFLAP_MATCH_TOL_MM = 0.05;
/** Minimum land between a flown halflap band and
 * a neighbour feature (mm). */
export const HALFLAP_MIN_LAND_MM = 1.5;

/** The recorded halflap bit set (config or crib):
 * maximum diameter plus the joint form it cuts.
 * profile_width_mm is the wider of lower / upper
 * lap length (the crib W field). */
export interface HalflapBitRecord {
  dia_mm: number;
  profile_width_mm: number;
  profile_height_mm: number;
  lower_thickness_mm: number;
  upper_thickness_mm: number;
  lower_length_mm: number;
  upper_length_mm: number;
}

/** Measured mating clearance against the partner
 * lap on the same part. */
export interface HalflapMatingRecord {
  clearance_mm: number;
  length_clearance_mm: number;
  /** Partner lap measured dims the clearance was
   * derived from (validator recomputes). */
  partner_thickness_mm: number;
  partner_width_mm: number;
}

/** The measured half-lap record on a
 * HALFLAPLOWER/HALFLAPUPPER layer (est.halflap).
 * Start/end are the span endpoints on the wall
 * outline in the side-A part frame; a bottom
 * (upper) record mirrors with its layer into the
 * flipped frame. normal_mm is the outward unit
 * normal. */
export interface HalflapEdgeRecord {
  joint: "lower" | "upper";
  start_mm: [number, number];
  end_mm: [number, number];
  normal_mm: [number, number];
  termination: ["corner" | "step", "corner" | "step"];
  /** Lap length from wall outline to shoulder. */
  width_mm: number;
  /** Board thickness (profile height). */
  height_mm: number;
  /** Remaining lap material thickness (~half). */
  lap_thickness_mm: number;
  /** Removed thickness over the lap. */
  lap_depth_mm: number;
  /** Shoulder plane offset from the wall outline
   * (= lap length, measured). */
  shoulder_offset_mm: number;
  span_length_mm: number;
  face_z_mm: number;
  mating?: HalflapMatingRecord;
  tool: HalflapBitRecord;
  tool_source: string;
  edge?: "bottom";
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const pt = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every(finite);

/** Validate a stored halflap record. Returns the
 * record or an error sentence naming the defect.
 * Consistency is exact: span length is the
 * measured endpoint distance, normal is the unit
 * outward normal perpendicular to the span,
 * lap_depth = height - lap_thickness,
 * shoulder_offset = width, lap thickness is a
 * half-lap (between 35% and 65% of height),
 * neither termination a partial step, joint/face
 * agree (lower = top, upper = bottom side-B),
 * mating clearance (when present) mates, and the
 * recorded bit set matches the measured joint
 * with a positive bearing radius. */
export function validateHalflapEdgeRecord(
  raw: unknown,
): { record: HalflapEdgeRecord } | { error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { error: "no est.halflap record" };
  }
  const r = raw as Record<string, unknown>;
  if (r.joint !== "lower" && r.joint !== "upper") {
    return {
      error:
        `joint ${JSON.stringify(r.joint)} is not a measured ` +
        `lower/upper half-lap edge — refusing to guess which ` +
        `half of the joint flies`,
    };
  }
  const joint = r.joint;
  if (!pt(r.start_mm) || !pt(r.end_mm) || !pt(r.normal_mm)) {
    return {
      error:
        "start_mm/end_mm/normal_mm are not measured [x,y] span " +
        "endpoints + outward normal — the edge contour is part " +
        "of the design",
    };
  }
  const term = r.termination;
  if (
    !Array.isArray(term) || term.length !== 2 ||
    !term.every((t) => t === "corner" || t === "step")
  ) {
    return {
      error:
        `termination ${JSON.stringify(term)} is not two measured ` +
        `corner/step span terminations — refusing to fly a ` +
        `guessed span end`,
    };
  }
  if (term.includes("step")) {
    return {
      error:
        `partial ${joint} lap span with a step termination into ` +
        `a sharp remainder — the halflap disc envelope would ` +
        `overcut the remainder past the measured span end; ` +
        `model the lap to the corners or hand-cut it on a ` +
        `router table after the CNC cut`,
    };
  }
  for (const key of [
    "width_mm", "height_mm", "lap_thickness_mm", "lap_depth_mm",
    "shoulder_offset_mm", "span_length_mm", "face_z_mm",
  ] as const) {
    if (!finite(r[key])) return { error: `${key} is not a finite number` };
  }
  const width = r.width_mm as number;
  const height = r.height_mm as number;
  const thickness = r.lap_thickness_mm as number;
  const depth = r.lap_depth_mm as number;
  const shoulder = r.shoulder_offset_mm as number;
  const span = r.span_length_mm as number;
  const [sx, sy] = r.start_mm;
  const [ex, ey] = r.end_mm;
  const [nx, ny] = r.normal_mm;
  const spanDist = Math.hypot(ex - sx, ey - sy);
  if (!(span > 0) || Math.abs(span - spanDist) > 0.05) {
    return {
      error:
        `span length ${span} mm is not the measured start-to-end ` +
        `distance ${spanDist.toFixed(2)} mm — refusing to fly a ` +
        `guessed edge contour`,
    };
  }
  if (Math.abs(Math.hypot(nx, ny) - 1) > 0.01 ||
      Math.abs(((ex - sx) * nx + (ey - sy) * ny) / spanDist) > 0.01) {
    return {
      error:
        `normal (${nx},${ny}) is not the unit outward normal ` +
        `perpendicular to the span — refusing to offset the ` +
        `halflap bit to a guessed side of the wall`,
    };
  }
  if (!(width > 0) || width > 1000 || !(height > 0) || height > 1000 ||
      !(thickness > 0) || thickness > 1000 ||
      !(depth > 0) || depth > 1000) {
    return {
      error:
        `${joint} lap length ${width} mm / height ${height} mm / ` +
        `lap thickness ${thickness} mm / lap depth ${depth} mm ` +
        `is not a measured half-lap joint`,
    };
  }
  const tol = 0.06;
  if (Math.abs(depth - (height - thickness)) > tol ||
      Math.abs(shoulder - width) > tol) {
    return {
      error:
        `lap thickness ${thickness} mm / lap depth ${depth} mm / ` +
        `shoulder offset ${shoulder} mm / lap length ${width} mm / ` +
        `height ${height} mm are not the measured ${joint} lap ` +
        `profile (lap depth = height - lap thickness, shoulder ` +
        `offset = lap length) — inconsistent halflap record; ` +
        `re-plan from the STEP`,
    };
  }
  if (thickness < height * 0.35 - tol ||
      thickness > height * 0.65 + tol) {
    return {
      error:
        `lap thickness ${thickness} mm against height ${height} mm ` +
        `is not a half-lap (remaining thickness must measure ` +
        `near half the board thickness) — a rebate/step keeps ` +
        `its own ownership; remodel the joint as a half-lap`,
    };
  }
  if (r.edge !== undefined && r.edge !== "bottom") {
    return {
      error:
        `edge ${JSON.stringify(r.edge)} is not a measured face ` +
        `(absent = top face, "bottom" = bottom face side-B) — ` +
        `refusing to guess which setup flies the ${joint} lap`,
    };
  }
  if ((joint === "upper") !== (r.edge === "bottom")) {
    return {
      error:
        `${joint} lap with edge ${JSON.stringify(r.edge)} does ` +
        `not agree — a lower lap opens to the top face and an ` +
        `upper lap opens to the bottom face (side-B only); ` +
        `refusing to fly it in a guessed setup`,
    };
  }
  let mating: HalflapMatingRecord | undefined;
  if (r.mating !== undefined) {
    const m = r.mating as Record<string, unknown>;
    if (typeof m !== "object" || m === null || Array.isArray(m) ||
        !finite(m.clearance_mm) || !finite(m.length_clearance_mm) ||
        !finite(m.partner_thickness_mm) || !finite(m.partner_width_mm)) {
      return {
        error:
          "mating clearance record is not measured clearance / " +
          "length clearance — refusing to fly a joint whose " +
          "mating clearance is guessed",
      };
    }
    mating = {
      clearance_mm: m.clearance_mm as number,
      length_clearance_mm: m.length_clearance_mm as number,
      partner_thickness_mm: m.partner_thickness_mm as number,
      partner_width_mm: m.partner_width_mm as number,
    };
    const derivedClearance =
      height - thickness - mating.partner_thickness_mm;
    const derivedLength = joint === "lower"
      ? mating.partner_width_mm - width
      : width - mating.partner_width_mm;
    if (Math.abs(mating.clearance_mm - derivedClearance) > tol ||
        Math.abs(mating.length_clearance_mm - derivedLength) > tol) {
      return {
        error:
          `mating clearance ${mating.clearance_mm} mm / length ` +
          `clearance ${mating.length_clearance_mm} mm is not the ` +
          `measured clearance against partner lap thickness ` +
          `${mating.partner_thickness_mm} mm length ` +
          `${mating.partner_width_mm} mm — inconsistent halflap ` +
          `record; re-plan from the STEP`,
      };
    }
    if (!(mating.clearance_mm > 0) ||
        mating.length_clearance_mm < -tol) {
      return {
        error:
          `mating clearance ${mating.clearance_mm} mm / length ` +
          `clearance ${mating.length_clearance_mm} mm does not ` +
          `mate — interference or bottoming; remodel the joint ` +
          `so the laps overlap flush with measured clearance`,
      };
    }
  }
  const toolRaw = r.tool;
  if (typeof toolRaw !== "object" || toolRaw === null ||
      Array.isArray(toolRaw)) {
    return {
      error:
        "no recorded halflap bit set in the record — tool data " +
        "is never invented; record a halflap bit set in config " +
        "or the tool crib",
    };
  }
  const t = toolRaw as Record<string, unknown>;
  for (const key of [
    "dia_mm", "profile_width_mm", "profile_height_mm",
    "lower_thickness_mm", "upper_thickness_mm",
    "lower_length_mm", "upper_length_mm",
  ] as const) {
    if (!finite(t[key]) || (t[key] as number) <= 0 ||
        (t[key] as number) > 1000) {
      return {
        error:
          `halflap bit ${key} ${JSON.stringify(t[key])} is not a ` +
          `recorded halflap bit dimension — tool data is never ` +
          `invented`,
      };
    }
  }
  const tool: HalflapBitRecord = {
    dia_mm: t.dia_mm as number,
    profile_width_mm: t.profile_width_mm as number,
    profile_height_mm: t.profile_height_mm as number,
    lower_thickness_mm: t.lower_thickness_mm as number,
    upper_thickness_mm: t.upper_thickness_mm as number,
    lower_length_mm: t.lower_length_mm as number,
    upper_length_mm: t.upper_length_mm as number,
  };
  // The bit set itself must mate: lower + upper
  // thickness clears the profile height, upper
  // length clears lower length — an inconsistent
  // set cuts a joint that cannot mate flush.
  const bitClearance = tool.profile_height_mm -
    tool.lower_thickness_mm - tool.upper_thickness_mm;
  if (!(bitClearance > 0) ||
      tool.upper_length_mm < tool.lower_length_mm - tol) {
    return {
      error:
        `halflap bit set lower thickness ` +
        `${tool.lower_thickness_mm} mm upper thickness ` +
        `${tool.upper_thickness_mm} mm profile height ` +
        `${tool.profile_height_mm} mm lower length ` +
        `${tool.lower_length_mm} mm upper length ` +
        `${tool.upper_length_mm} mm does not mate — ` +
        `interference or bottoming; record the real bit set`,
    };
  }
  const mismatch = (
    what: string, toolV: number, measV: number,
  ): { error: string } => ({
    error:
      `halflap bit ${what} ${toolV} mm does not match the ` +
      `measured ${joint} lap ${what} ${measV} mm — profile ` +
      `mismatch, the bit would cut a different joint than ` +
      `modeled; record a matching halflap bit set or remodel ` +
      `the joint`,
  });
  if (Math.abs(tool.profile_height_mm - height) > HALFLAP_MATCH_TOL_MM) {
    return mismatch("profile height", tool.profile_height_mm, height);
  }
  if (joint === "lower") {
    if (Math.abs(tool.lower_thickness_mm - thickness) >
        HALFLAP_MATCH_TOL_MM) {
      return mismatch(
        "lower thickness", tool.lower_thickness_mm, thickness);
    }
    if (Math.abs(tool.lower_length_mm - width) > HALFLAP_MATCH_TOL_MM) {
      return mismatch("lower length", tool.lower_length_mm, width);
    }
  } else {
    if (Math.abs(tool.upper_thickness_mm - thickness) >
        HALFLAP_MATCH_TOL_MM) {
      return mismatch(
        "upper thickness", tool.upper_thickness_mm, thickness);
    }
    if (Math.abs(tool.upper_length_mm - width) > HALFLAP_MATCH_TOL_MM) {
      return mismatch("upper length", tool.upper_length_mm, width);
    }
  }
  if (Math.abs(tool.profile_width_mm -
        Math.max(tool.lower_length_mm, tool.upper_length_mm)) >
      HALFLAP_MATCH_TOL_MM) {
    return {
      error:
        `halflap bit profile width ${tool.profile_width_mm} mm is ` +
        `not the wider of lower length ${tool.lower_length_mm} mm ` +
        `/ upper length ${tool.upper_length_mm} mm — inconsistent ` +
        `bit set; record the real bit set`,
    };
  }
  if (tool.dia_mm / 2 - width <= 0.05) {
    return {
      error:
        `halflap bit dia ${tool.dia_mm} mm leaves bearing radius ` +
        `${(tool.dia_mm / 2 - width).toFixed(2)} mm against the ` +
        `${joint} lap length ${width} mm — the bit axis would ` +
        `sit inside the wall outline with no bearing on the ` +
        `wall; record a larger-dia halflap bit set`,
    };
  }
  return {
    record: {
      joint,
      start_mm: [sx, sy],
      end_mm: [ex, ey],
      normal_mm: [nx, ny],
      termination: term as HalflapEdgeRecord["termination"],
      width_mm: width,
      height_mm: height,
      lap_thickness_mm: thickness,
      lap_depth_mm: depth,
      shoulder_offset_mm: shoulder,
      span_length_mm: span,
      face_z_mm: r.face_z_mm as number,
      ...(mating ? { mating } : {}),
      tool,
      tool_source: typeof r.tool_source === "string" ? r.tool_source : "",
      ...(r.edge === "bottom" ? { edge: "bottom" as const } : {}),
    },
  };
}

type HalflapShape = Pick<
  HalflapEdgeRecord,
  "joint" | "width_mm" | "height_mm" | "lap_thickness_mm" |
  "lap_depth_mm"
>;

/** Lap waste height interval [lo,hi] above the tip
 * plane in the setup frame (lower: above the lap
 * face; upper in its flipped frame: same form). */
export function halflapBandIntervalsMm(
  rec: HalflapShape,
): [number, number][] {
  return [[rec.lap_thickness_mm, rec.height_mm]];
}

/** Void height intervals above the tip plane at
 * inward offset o from the wall outline: the
 * lap-depth waste band inside the lap length.
 * Empty past the shoulder. The lap material
 * below the band and the board past the shoulder
 * stay intended material, so cutting them reads
 * gouge/oopsie. */
export function halflapVoidIntervalsAtOffsetMm(
  rec: HalflapShape,
  o: number,
): [number, number][] {
  if (o >= rec.width_mm || o < 0) return [];
  return halflapBandIntervalsMm(rec);
}

/** Profile offset from the wall outline at height
 * h above the tip plane: width inside the waste
 * band (the disc reaches the shoulder), 0 outside
 * it (the bearing tangent at the wall outline
 * preserves the lap). */
export function halflapOffsetAtHeightMm(
  rec: HalflapShape,
  h: number,
): number {
  const inVoid = halflapVoidIntervalsAtOffsetMm(rec, 0)
    .some(([lo, hi]) => h >= lo && h < hi);
  return inVoid ? rec.width_mm : 0;
}

/** Project a point onto the halflap band:
 * along-span parameter t and inward offset from
 * the wall outline. */
export function halflapBandProjectionMm(
  rec: Pick<HalflapEdgeRecord, "start_mm" | "end_mm" |
    "normal_mm" | "span_length_mm">,
  x: number,
  y: number,
): { along: number; offset: number } {
  const [sx, sy] = rec.start_mm;
  const len = Math.max(rec.span_length_mm, 1e-9);
  const ux = (rec.end_mm[0] - sx) / len;
  const uy = (rec.end_mm[1] - sy) / len;
  const dx = x - sx;
  const dy = y - sy;
  return {
    along: dx * ux + dy * uy,
    offset: -(dx * rec.normal_mm[0] + dy * rec.normal_mm[1]),
  };
}

/** Upper void floor height at offset o (lap face
 * height inside the lap length; height past the
 * shoulder where no void reaches the face). */
export function halflapUpperHeightAtOffsetMm(
  rec: HalflapShape, o: number,
): number {
  const iv = halflapVoidIntervalsAtOffsetMm(rec, o);
  const upper = iv[iv.length - 1];
  return upper && upper[1] >= rec.height_mm ? upper[0] : rec.height_mm;
}

/** Lower void ceiling height at offset o (0: the
 * waste band never starts at the tip plane — lap
 * material stands below it). */
export function halflapLowerHeightAtOffsetMm(
  rec: HalflapShape, o: number,
): number {
  const iv = halflapVoidIntervalsAtOffsetMm(rec, o);
  const lower = iv[0];
  return lower && lower[0] <= 0 ? lower[1] : 0;
}
