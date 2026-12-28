// Modeled rabbet edge joint
// (v428rabbetedge) — one definition of the
// measured record and its validation, consumed by
// the classifier, the planner, the generator, the
// side-B synthesis, and the sim alike. Never fork
// these rules: a record the classifier emits is
// exactly the record the generator flies and the
// sim declares, and a hostile record (tool set
// mismatching the measured step, depth/shoulder
// inconsistent with width/remaining thickness,
// mating clearance arithmetic wrong or
// interfering, a partial step span the disc
// envelope would overcut) is no record everywhere
// — named, never guessed.
//
// Joint geometry: a straight outer edge of a board
// (height = board thickness) carrying a rabbet: an
// L-step open to one face, remaining material of
// remaining_thickness over rabbet width from the
// wall outline (the edge line) to the shoulder
// plane at shoulder_offset = width, the rest of
// the thickness over the step removed (depth =
// height - remaining_thickness). A top rabbet
// keeps the bottom material (step floor opens to
// the top face, flown side A); a bottom rabbet
// keeps the top material (step floor opens to the
// bottom face, flown only side-B in a ready flip,
// mirrored). Remaining thickness measures OUTSIDE
// the half-lap band (35-65% of height): a step
// near half thickness is a half-lap with its own
// ownership, never claimed here — the rabbet is a
// full-length L-step with no mating lap shoulder
// on the same board. When exactly one top + one
// bottom rabbet measure on the same part, the
// mating record carries the measured clearance
// (height - top remaining - bottom remaining) and
// width clearance (bottom width - top width);
// boards mate flush only when clearance > 0 and
// width clearance >= 0 — otherwise the joint is
// named not flown, never flown on hope. Distinct
// from tongue-and-groove ownership (band pair with
// two cheeks/lips — a rabbet has one step floor
// and one shoulder), fingerjoint ownership
// (>= 2 bands), bridle ownership (central segment)
// and scotia/cove/bead form edges (cylindrical
// profiles — this joint is planar stepped) —
// verify-first, none of those opt-ins claim it
// correctly, and it is never double-flown. Flown
// in ONE contour pass per edge with a recorded
// rabbeting bit set (top bit / bottom bit: cutter
// disc over the depth band, bearing over the
// remaining band) whose top/bottom remaining +
// width and profile height match the measured
// step; the bit axis rides outside the wall
// outline by the bearing radius (dia/2 - width
// > 0), tip at the tip plane, so the rotating
// envelope radius at height h is bearing + width
// inside the depth waste band and bearing outside
// it, cutting exactly the modeled rabbet waste
// and preserving step-floor/shoulder surfaces. All
// dimensions are measured from the solid or
// recorded tool data — never invented. Heights in
// the record measure from the tip plane toward the
// face exactly as a top record measures them: for
// a top rabbet the waste band is
// [remaining_thickness, height] above the bottom
// tip plane; for a bottom rabbet (bottom record)
// the waste band in its flipped setup frame is the
// same form against the flipped stock.

/** Tool/profile match tolerance (mm). */
export const RABBET_MATCH_TOL_MM = 0.05;
/** Minimum land between a flown rabbet band and
 * a neighbour feature (mm). */
export const RABBET_MIN_LAND_MM = 1.5;

/** The recorded rabbet bit set (config or crib):
 * maximum diameter plus the joint form it cuts.
 * profile_width_mm is the wider of top / bottom
 * rabbet width (the crib W field). */
export interface RabbetBitRecord {
  dia_mm: number;
  profile_width_mm: number;
  profile_height_mm: number;
  top_remaining_mm: number;
  bottom_remaining_mm: number;
  top_width_mm: number;
  bottom_width_mm: number;
}

/** Measured mating clearance against the partner
 * rabbet on the same part. */
export interface RabbetMatingRecord {
  clearance_mm: number;
  width_clearance_mm: number;
  /** Partner rabbet measured dims the clearance was
   * derived from (validator recomputes). */
  partner_remaining_mm: number;
  partner_width_mm: number;
}

/** The measured rabbet record on a
 * RABBETTOP/RABBETBOTTOM layer (est.rabbet).
 * Start/end are the span endpoints on the wall
 * outline in the side-A part frame; a bottom
 * record mirrors with its layer into the
 * flipped frame. normal_mm is the outward unit
 * normal. */
export interface RabbetEdgeRecord {
  joint: "top" | "bottom";
  start_mm: [number, number];
  end_mm: [number, number];
  normal_mm: [number, number];
  termination: ["corner" | "step", "corner" | "step"];
  /** Rabbet width from wall outline to shoulder. */
  width_mm: number;
  /** Board thickness (profile height). */
  height_mm: number;
  /** Remaining material thickness (outside 35-65% of height). */
  remaining_thickness_mm: number;
  /** Removed thickness over the step (depth). */
  depth_mm: number;
  /** Shoulder plane offset from the wall outline
   * (= rabbet width, measured). */
  shoulder_offset_mm: number;
  span_length_mm: number;
  face_z_mm: number;
  mating?: RabbetMatingRecord;
  tool: RabbetBitRecord;
  tool_source: string;
  edge?: "bottom";
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const pt = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every(finite);
const dist = (a: [number, number], b: [number, number]): number =>
  Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Validate a stored rabbet record. Returns the
 * record or an error sentence naming the defect.
 * Consistency is exact: span length is the
 * measured endpoint distance, normal is the unit
 * outward normal perpendicular to the span,
 * depth = height - remaining_thickness,
 * shoulder_offset = width, remaining thickness is a
 * rabbet (outside 35-65% of height),
 * neither termination a partial step, joint/face
 * agree (top = top face, bottom = bottom side-B),
 * mating clearance (when present) mates, and the
 * recorded bit set matches the measured joint
 * with a positive bearing radius. */
export function validateRabbetEdgeRecord(
  raw: unknown,
): { record: RabbetEdgeRecord } | { error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { error: "no est.rabbet record" };
  }
  const r = raw as Record<string, unknown>;
  if (r.joint !== "top" && r.joint !== "bottom") {
    return {
      error:
        `joint ${JSON.stringify(r.joint)} is not a measured ` +
        `top/bottom rabbet edge — refusing to guess which ` +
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
        `partial ${joint} rabbet span with a step termination into ` +
        `a sharp remainder — the rabbet disc envelope would ` +
        `overcut the remainder past the measured span end; ` +
        `model the rabbet to the corners or hand-cut it on a ` +
        `router table after the CNC cut`,
    };
  }
  for (const key of [
    "width_mm", "height_mm", "remaining_thickness_mm", "depth_mm",
    "shoulder_offset_mm", "span_length_mm", "face_z_mm",
  ] as const) {
    if (!finite(r[key])) return { error: `${key} is not a finite number` };
  }
  const width = r.width_mm as number;
  const height = r.height_mm as number;
  const thickness = r.remaining_thickness_mm as number;
  const depth = r.depth_mm as number;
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
        `rabbet bit to a guessed side of the wall`,
    };
  }
  if (!(width > 0) || width > 1000 || !(height > 0) || height > 1000 ||
      !(thickness > 0) || thickness > 1000 ||
      !(depth > 0) || depth > 1000) {
    return {
      error:
        `${joint} rabbet width ${width} mm / height ${height} mm / ` +
        `remaining thickness ${thickness} mm / rabbet depth ${depth} mm ` +
        `is not a measured rabbet joint`,
    };
  }
  const tol = 0.06;
  if (Math.abs(depth - (height - thickness)) > tol ||
      Math.abs(shoulder - width) > tol) {
    return {
      error:
        `remaining thickness ${thickness} mm / rabbet depth ${depth} mm / ` +
        `shoulder offset ${shoulder} mm / rabbet width ${width} mm / ` +
        `height ${height} mm are not the measured ${joint} rabbet ` +
        `profile (rabbet depth = height - remaining thickness, shoulder ` +
        `offset = rabbet width) — inconsistent rabbet record; ` +
        `re-plan from the STEP`,
    };
  }
  if (thickness >= height * 0.35 - tol &&
      thickness <= height * 0.65 + tol) {
    return {
      error:
        `remaining thickness ${thickness} mm against height ${height} mm ` +
        `is not a rabbet (remaining thickness must measure ` +
        `outside the 35-65% half-lap band) — a half-lap keeps ` +
        `its own ownership; remodel the joint as a rabbet ` +
        `step or fly it as a half-lap`,
    };
  }
  if (r.edge !== undefined && r.edge !== "bottom") {
    return {
      error:
        `edge ${JSON.stringify(r.edge)} is not a measured face ` +
        `(absent = top face, "bottom" = bottom face side-B) — ` +
        `refusing to guess which setup flies the ${joint} rabbet`,
    };
  }
  if ((joint === "bottom") !== (r.edge === "bottom")) {
    return {
      error:
        `${joint} rabbet with edge ${JSON.stringify(r.edge)} does ` +
        `not agree — a top rabbet opens to the top face and a ` +
        `bottom rabbet opens to the bottom face (side-B only); ` +
        `refusing to fly it in a guessed setup`,
    };
  }
  let mating: RabbetMatingRecord | undefined;
  if (r.mating !== undefined) {
    const m = r.mating as Record<string, unknown>;
    if (typeof m !== "object" || m === null || Array.isArray(m) ||
        !finite(m.clearance_mm) || !finite(m.width_clearance_mm) ||
        !finite(m.partner_remaining_mm) || !finite(m.partner_width_mm)) {
      return {
        error:
          "mating clearance record is not measured clearance / " +
          "width clearance — refusing to fly a joint whose " +
          "mating clearance is guessed",
      };
    }
    mating = {
      clearance_mm: m.clearance_mm as number,
      width_clearance_mm: m.width_clearance_mm as number,
      partner_remaining_mm: m.partner_remaining_mm as number,
      partner_width_mm: m.partner_width_mm as number,
    };
    const derivedClearance =
      height - thickness - mating.partner_remaining_mm;
    const derivedLength = joint === "top"
      ? mating.partner_width_mm - width
      : width - mating.partner_width_mm;
    if (Math.abs(mating.clearance_mm - derivedClearance) > tol ||
        Math.abs(mating.width_clearance_mm - derivedLength) > tol) {
      return {
        error:
          `mating clearance ${mating.clearance_mm} mm / width ` +
          `clearance ${mating.width_clearance_mm} mm is not the ` +
          `measured clearance against partner remaining thickness ` +
          `${mating.partner_remaining_mm} mm width ` +
          `${mating.partner_width_mm} mm — inconsistent rabbet ` +
          `record; re-plan from the STEP`,
      };
    }
    if (!(mating.clearance_mm > 0) ||
        mating.width_clearance_mm < -tol) {
      return {
        error:
          `mating clearance ${mating.clearance_mm} mm / width ` +
          `clearance ${mating.width_clearance_mm} mm does not ` +
          `mate — interference or bottoming; remodel the joint ` +
          `so the rabbets overlap flush with measured clearance`,
      };
    }
  }
  const toolRaw = r.tool;
  if (typeof toolRaw !== "object" || toolRaw === null ||
      Array.isArray(toolRaw)) {
    return {
      error:
        "no recorded rabbet bit set in the record — tool data " +
        "is never invented; record a rabbet bit set in config " +
        "or the tool crib",
    };
  }
  const t = toolRaw as Record<string, unknown>;
  for (const key of [
    "dia_mm", "profile_width_mm", "profile_height_mm",
    "top_remaining_mm", "bottom_remaining_mm",
    "top_width_mm", "bottom_width_mm",
  ] as const) {
    if (!finite(t[key]) || (t[key] as number) <= 0 ||
        (t[key] as number) > 1000) {
      return {
        error:
          `rabbet bit ${key} ${JSON.stringify(t[key])} is not a ` +
          `recorded rabbet bit dimension — tool data is never ` +
          `invented`,
      };
    }
  }
  const tool: RabbetBitRecord = {
    dia_mm: t.dia_mm as number,
    profile_width_mm: t.profile_width_mm as number,
    profile_height_mm: t.profile_height_mm as number,
    top_remaining_mm: t.top_remaining_mm as number,
    bottom_remaining_mm: t.bottom_remaining_mm as number,
    top_width_mm: t.top_width_mm as number,
    bottom_width_mm: t.bottom_width_mm as number,
  };
  // The bit set itself must mate: top + bottom
  // remaining clears the profile height, bottom
  // width clears top width — an inconsistent
  // set cuts a joint that cannot mate flush.
  const bitClearance = tool.profile_height_mm -
    tool.top_remaining_mm - tool.bottom_remaining_mm;
  if (!(bitClearance > 0) ||
      tool.bottom_width_mm < tool.top_width_mm - tol) {
    return {
      error:
        `rabbet bit set top remaining ` +
        `${tool.top_remaining_mm} mm bottom remaining ` +
        `${tool.bottom_remaining_mm} mm profile height ` +
        `${tool.profile_height_mm} mm top width ` +
        `${tool.top_width_mm} mm bottom width ` +
        `${tool.bottom_width_mm} mm does not mate — ` +
        `interference or bottoming; record the real bit set`,
    };
  }
  const mismatch = (
    what: string, toolV: number, measV: number,
  ): { error: string } => ({
    error:
      `rabbet bit ${what} ${toolV} mm does not match the ` +
      `measured ${joint} rabbet ${what} ${measV} mm — profile ` +
      `mismatch, the bit would cut a different joint than ` +
      `modeled; record a matching rabbet bit set or remodel ` +
      `the joint`,
  });
  if (Math.abs(tool.profile_height_mm - height) > RABBET_MATCH_TOL_MM) {
    return mismatch("profile height", tool.profile_height_mm, height);
  }
  if (joint === "top") {
    if (Math.abs(tool.top_remaining_mm - thickness) >
        RABBET_MATCH_TOL_MM) {
      return mismatch(
        "top remaining", tool.top_remaining_mm, thickness);
    }
    if (Math.abs(tool.top_width_mm - width) > RABBET_MATCH_TOL_MM) {
      return mismatch("top width", tool.top_width_mm, width);
    }
  } else {
    if (Math.abs(tool.bottom_remaining_mm - thickness) >
        RABBET_MATCH_TOL_MM) {
      return mismatch(
        "bottom remaining", tool.bottom_remaining_mm, thickness);
    }
    if (Math.abs(tool.bottom_width_mm - width) > RABBET_MATCH_TOL_MM) {
      return mismatch("bottom width", tool.bottom_width_mm, width);
    }
  }
  if (Math.abs(tool.profile_width_mm -
        Math.max(tool.top_width_mm, tool.bottom_width_mm)) >
      RABBET_MATCH_TOL_MM) {
    return {
      error:
        `rabbet bit profile width ${tool.profile_width_mm} mm is ` +
        `not the wider of top width ${tool.top_width_mm} mm ` +
        `/ bottom width ${tool.bottom_width_mm} mm — inconsistent ` +
        `bit set; record the real bit set`,
    };
  }
  if (tool.dia_mm / 2 - width <= 0.05) {
    return {
      error:
        `rabbet bit dia ${tool.dia_mm} mm leaves bearing radius ` +
        `${(tool.dia_mm / 2 - width).toFixed(2)} mm against the ` +
        `${joint} rabbet width ${width} mm — the bit axis would ` +
        `sit inside the wall outline with no bearing on the ` +
        `wall; record a larger-dia rabbet bit set`,
    };
  }
  return {
    record: {
      joint,
      start_mm: [sx, sy],
      end_mm: [ex, ey],
      normal_mm: [nx, ny],
      termination: term as RabbetEdgeRecord["termination"],
      width_mm: width,
      height_mm: height,
      remaining_thickness_mm: thickness,
      depth_mm: depth,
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

type RabbetShape = Pick<
  RabbetEdgeRecord,
  "joint" | "width_mm" | "height_mm" | "remaining_thickness_mm" |
  "depth_mm"
>;

/** Rabbet waste height interval [lo,hi] above the tip
 * plane in the setup frame (top: above the step
 * floor; bottom in its flipped frame: same form). */
export function rabbetBandIntervalsMm(
  rec: RabbetShape,
): [number, number][] {
  return [[rec.remaining_thickness_mm, rec.height_mm]];
}

/** Void height intervals above the tip plane at
 * inward offset o from the wall outline: the
 * depth waste band inside the rabbet width.
 * Empty past the shoulder. The remaining material
 * below the band and the board past the shoulder
 * stay intended material, so cutting them reads
 * gouge/oopsie. */
export function rabbetVoidIntervalsAtOffsetMm(
  rec: RabbetShape,
  o: number,
): [number, number][] {
  if (o >= rec.width_mm || o < 0) return [];
  return rabbetBandIntervalsMm(rec);
}

/** Profile offset from the wall outline at height
 * h above the tip plane: width inside the waste
 * band (the disc reaches the shoulder), 0 outside
 * it (the bearing tangent at the wall outline
 * preserves the remaining material). */
export function rabbetOffsetAtHeightMm(
  rec: RabbetShape,
  h: number,
): number {
  const inVoid = rabbetVoidIntervalsAtOffsetMm(rec, 0)
    .some(([lo, hi]) => h >= lo && h < hi);
  return inVoid ? rec.width_mm : 0;
}

/** Project a point onto the rabbet band:
 * along-span parameter t and inward offset from
 * the wall outline. */
export function rabbetBandProjectionMm(
  rec: Pick<RabbetEdgeRecord, "start_mm" | "end_mm" |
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

/** Upper void floor height at offset o (step floor
 * height inside the rabbet width; height past the
 * shoulder where no void reaches the face). */
export function rabbetUpperHeightAtOffsetMm(
  rec: RabbetShape, o: number,
): number {
  const iv = rabbetVoidIntervalsAtOffsetMm(rec, o);
  const upper = iv[iv.length - 1];
  return upper && upper[1] >= rec.height_mm ? upper[0] : rec.height_mm;
}

/** Lower void ceiling height at offset o (0: the
 * waste band never starts at the tip plane — remaining
 * material stands below it). */
export function rabbetLowerHeightAtOffsetMm(
  rec: RabbetShape, o: number,
): number {
  const iv = rabbetVoidIntervalsAtOffsetMm(rec, o);
  const lower = iv[0];
  return lower && lower[0] <= 0 ? lower[1] : 0;
}
