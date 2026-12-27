// Modeled bead edge profile (v428beadedge) — one
// definition of the measured record and its validation,
// consumed by the classifier, the planner, the
// generator, the side-B synthesis, and the sim alike.
// Never fork these rules: a record the classifier
// emits is exactly the record the generator flies and
// the sim declares, and a hostile record (tool profile
// mismatching the measured bead/quirk, centres
// inconsistent with the radii, a partial step span the
// form-bit envelope would overcut) is no record
// everywhere — named, never guessed.
//
// Bead geometry: a straight outer edge whose profile
// is a convex half-round bead tangent to the wall
// outline at mid-height, foot on a ledge at the
// profile bottom, crown toward the face, separated
// from the face by a concave quirk groove arc when
// modeled (quirk_radius_mm > 0) or a plain riser
// (quirk_radius_mm = 0, profile width = bead radius).
// Profile coordinates are (offset from the wall
// outline, height from the ledge toward the face):
// ledge point B=(0,0), bead centre (R,R), bead crown
// (R,2R), outermost point (0,R) on the wall outline,
// face point A=(width,height). With a quirk, the
// quirk centre is (R,height), its radius is
// width-R and height = 2R + quirk radius, so the
// quirk arc runs tangent from the bead crown to the
// face point. It is flown in ONE contour pass with a
// recorded bead bit whose profile width/height and
// bead/quirk radii match the measured bead; the bit
// axis rides outside the wall outline by the bearing
// radius (dia/2 - width > 0), tip at the ledge
// height, so the rotating envelope radius at height h
// above the tip is bearing + profile offset(h) and
// cuts exactly the modeled bead surface — the groove
// in the bit leaves the bead standing, cutting the
// void above the bead and the recess below it. A
// roundover (convex quarter only), cove (concave
// only), ogee (S-curve to the wall), core-box
// (channel) or ball-nose bit is never silently
// substituted. All dimensions are measured from the
// solid or recorded tool data — never invented. A
// bottom record (edge="bottom") flies only in the
// side-B flip setup, mirrored through the flip datum;
// profile heights measure from the ledge toward the
// face exactly as a top record measures them.

/** Tool/profile match tolerance (mm): the bead bit
 * profile must cut exactly the modeled bead. */
export const BEAD_MATCH_TOL_MM = 0.05;
/** Minimum land between a flown bead band and a
 * neighbour feature (mm). */
export const BEAD_MIN_LAND_MM = 1.5;

/** The recorded bead bit (config or crib): maximum
 * diameter plus the form profile it cuts. A
 * quirk_radius_mm of 0 records a plain bead bit with
 * no quirk groove in its profile. */
export interface BeadBitRecord {
  dia_mm: number;
  profile_width_mm: number;
  profile_height_mm: number;
  bead_radius_mm: number;
  quirk_radius_mm: number;
}

/** The measured bead record on a BEAD layer
 * (est.bead). Start/end are the span endpoints on the
 * wall outline in the side-A part frame; a bottom
 * record mirrors with its layer into the flipped
 * frame. normal_mm is the outward unit normal of the
 * edge (away from the material). */
export interface BeadEdgeRecord {
  start_mm: [number, number];
  end_mm: [number, number];
  normal_mm: [number, number];
  /** Measured span termination per endpoint: "corner"
   * (span reaches the perpendicular wall) flies;
   * "step" (partial span ending in a sharp remainder
   * the form-bit envelope would overcut) is never
   * flown — the validator refuses it by name. */
  termination: ["corner" | "step", "corner" | "step"];
  width_mm: number;
  height_mm: number;
  bead_radius_mm: number;
  /** Bead arc centre in profile coordinates (R,R). */
  bead_centre_mm: [number, number];
  /** Measured quirk groove radius; 0 = no quirk
   * modeled (plain riser from bead crown to face). */
  quirk_radius_mm: number;
  /** Quirk arc centre in profile coordinates
   * (R,height) when a quirk is modeled, else the
   * bead crown point (R,2R) at quirk radius 0. */
  quirk_centre_mm: [number, number];
  span_length_mm: number;
  /** Measured face Z the profile spans from (top face
   * side A; bottom face for a bottom record). */
  face_z_mm: number;
  tool: BeadBitRecord;
  tool_source: string;
  /** Opening face: absent = top face side A;
   * "bottom" flies only side B in a ready flip. */
  edge?: "bottom";
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const pt = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every(finite);

/** Validate a stored bead record. Returns the record
 * or an error sentence naming the defect. Consistency
 * is exact: span length is the measured endpoint
 * distance, the normal is the unit outward normal
 * perpendicular to the span, the bead centre sits at
 * (R,R) so the half-round bead is tangent to the wall
 * outline with its foot on the ledge, the quirk (when
 * modeled) centres at (R,height) with radius
 * width-R and height = 2R + quirk radius, a plain
 * riser has width = R and height >= 2R, neither
 * termination is a partial step, and the recorded
 * bead bit profile matches the measured
 * width/height/bead/quirk radii with a positive
 * bearing radius. */
export function validateBeadEdgeRecord(
  raw: unknown,
): { record: BeadEdgeRecord } | { error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { error: "no est.bead record" };
  }
  const r = raw as Record<string, unknown>;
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
        "partial bead span with a step termination into a sharp " +
        "remainder — the bead form-bit envelope would overcut " +
        "the remainder past the measured span end; model the " +
        "bead to the corners or hand-cut it on a router table " +
        "after the CNC cut",
    };
  }
  for (const key of [
    "width_mm", "height_mm", "bead_radius_mm",
    "quirk_radius_mm", "span_length_mm", "face_z_mm",
  ] as const) {
    if (!finite(r[key])) return { error: `${key} is not a finite number` };
  }
  if (!pt(r.bead_centre_mm) || !pt(r.quirk_centre_mm)) {
    return {
      error:
        "bead_centre_mm/quirk_centre_mm are not measured " +
        "profile-coordinate arc centres — the bead and quirk " +
        "curves are part of the design",
    };
  }
  const width = r.width_mm as number;
  const height = r.height_mm as number;
  const beadR = r.bead_radius_mm as number;
  const quirkR = r.quirk_radius_mm as number;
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
        `bead bit to a guessed side of the wall`,
    };
  }
  if (!(width > 0) || width > 1000 || !(height > 0) || height > 1000 ||
      !(beadR > 0) || beadR > 1000 || quirkR < 0 || quirkR > 1000) {
    return {
      error:
        `profile width ${width} mm / height ${height} mm / ` +
        `bead radius ${beadR} mm / quirk radius ${quirkR} mm ` +
        `is not a measured bead edge`,
    };
  }
  const bc = r.bead_centre_mm;
  const qc = r.quirk_centre_mm;
  const tol = 0.06;
  if (Math.abs(bc[0] - beadR) > tol || Math.abs(bc[1] - beadR) > tol) {
    return {
      error:
        `bead centre (${bc[0]},${bc[1]}) is not at (R,R) for ` +
        `bead radius ${beadR} mm — the half-round bead must ` +
        `sit tangent to the wall outline with its foot on ` +
        `the ledge; inconsistent bead record, re-plan from ` +
        `the STEP`,
    };
  }
  if (quirkR > tol) {
    if (Math.abs(qc[0] - beadR) > tol ||
        Math.abs(qc[1] - height) > tol ||
        Math.abs(width - (beadR + quirkR)) > tol ||
        Math.abs(height - (2 * beadR + quirkR)) > tol) {
      return {
        error:
          `quirk centre (${qc[0]},${qc[1]}) / width ${width} mm ` +
          `/ height ${height} mm are not the measured quirk ` +
          `groove (centre at bead radius offset on the face ` +
          `line, width = bead radius + quirk radius ` +
          `${quirkR} mm, height = 2*bead radius + quirk ` +
          `radius) — inconsistent bead record; re-plan from ` +
          `the STEP`,
      };
    }
  } else {
    if (Math.abs(width - beadR) > tol || height < 2 * beadR - tol ||
        Math.abs(qc[0] - beadR) > tol ||
        Math.abs(qc[1] - 2 * beadR) > tol) {
      return {
        error:
          `plain bead width ${width} mm / height ${height} mm ` +
          `is not a measured riser bead (width = bead radius ` +
          `${beadR} mm, height at least the bead diameter, ` +
          `no quirk groove modeled) — inconsistent bead ` +
          `record; re-plan from the STEP`,
      };
    }
  }
  const toolRaw = r.tool;
  if (typeof toolRaw !== "object" || toolRaw === null ||
      Array.isArray(toolRaw)) {
    return {
      error:
        "no recorded bead bit in the record — tool data is " +
        "never invented; record a bead bit in config or the " +
        "tool crib",
    };
  }
  const t = toolRaw as Record<string, unknown>;
  for (const key of [
    "dia_mm", "profile_width_mm", "profile_height_mm",
    "bead_radius_mm",
  ] as const) {
    if (!finite(t[key]) || (t[key] as number) <= 0 ||
        (t[key] as number) > 1000) {
      return {
        error:
          `bead bit ${key} ${JSON.stringify(t[key])} is not a ` +
          `recorded bead bit dimension — tool data is never ` +
          `invented`,
      };
    }
  }
  if (!finite(t.quirk_radius_mm) ||
      (t.quirk_radius_mm as number) < 0 ||
      (t.quirk_radius_mm as number) > 1000) {
    return {
      error:
        `bead bit quirk_radius_mm ` +
        `${JSON.stringify(t.quirk_radius_mm)} is not a recorded ` +
        `bead bit dimension (0 records a plain bead bit with ` +
        `no quirk groove) — tool data is never invented`,
    };
  }
  const tool: BeadBitRecord = {
    dia_mm: t.dia_mm as number,
    profile_width_mm: t.profile_width_mm as number,
    profile_height_mm: t.profile_height_mm as number,
    bead_radius_mm: t.bead_radius_mm as number,
    quirk_radius_mm: t.quirk_radius_mm as number,
  };
  const mismatch = (
    what: string, toolV: number, measV: number,
  ): { error: string } => ({
    error:
      `bead bit profile ${what} ${toolV} mm does not match the ` +
      `measured bead ${what} ${measV} mm — profile mismatch, ` +
      `the bit would cut a different bead/quirk curve than ` +
      `modeled; record a matching bead bit or remodel the edge`,
  });
  if (Math.abs(tool.profile_width_mm - width) > BEAD_MATCH_TOL_MM) {
    return mismatch("width", tool.profile_width_mm, width);
  }
  if (Math.abs(tool.profile_height_mm - height) > BEAD_MATCH_TOL_MM) {
    return mismatch("height", tool.profile_height_mm, height);
  }
  if (Math.abs(tool.bead_radius_mm - beadR) > BEAD_MATCH_TOL_MM) {
    return mismatch("bead radius", tool.bead_radius_mm, beadR);
  }
  if (Math.abs(tool.quirk_radius_mm - quirkR) > BEAD_MATCH_TOL_MM) {
    return mismatch("quirk radius", tool.quirk_radius_mm, quirkR);
  }
  if (tool.dia_mm / 2 - width <= 0.05) {
    return {
      error:
        `bead bit dia ${tool.dia_mm} mm leaves bearing radius ` +
        `${(tool.dia_mm / 2 - width).toFixed(2)} mm against the ` +
        `profile width ${width} mm — the bit axis would sit ` +
        `inside the wall outline with no bearing on the wall; ` +
        `record a larger-dia bead bit`,
    };
  }
  if (r.edge !== undefined && r.edge !== "bottom") {
    return {
      error:
        `edge ${JSON.stringify(r.edge)} is not a measured face ` +
        `(absent = top face, "bottom" = bottom face side-B) — ` +
        `refusing to guess which setup flies the bead edge`,
    };
  }
  return {
    record: {
      start_mm: [sx, sy],
      end_mm: [ex, ey],
      normal_mm: [nx, ny],
      termination: term as BeadEdgeRecord["termination"],
      width_mm: width,
      height_mm: height,
      bead_radius_mm: beadR,
      bead_centre_mm: [bc[0], bc[1]],
      quirk_radius_mm: quirkR,
      quirk_centre_mm: [qc[0], qc[1]],
      span_length_mm: span,
      face_z_mm: r.face_z_mm as number,
      tool,
      tool_source: typeof r.tool_source === "string" ? r.tool_source : "",
      ...(r.edge === "bottom" ? { edge: "bottom" as const } : {}),
    },
  };
}

type BeadShape = Pick<
  BeadEdgeRecord,
  "width_mm" | "height_mm" | "bead_radius_mm" | "quirk_radius_mm"
>;

/** Profile offset from the wall outline at profile
 * height h above the ledge: the bead arc from the
 * ledge foot (offset R) in to the wall tangent
 * (offset 0 at h=R) and back out to the crown
 * (offset R at h=2R), then the quirk arc out to the
 * face point (offset width at h=height), or the plain
 * riser at offset R. */
export function beadOffsetAtHeightMm(
  rec: BeadShape,
  h: number,
): number {
  const R = rec.bead_radius_mm;
  if (h <= 0) return R;
  if (h < 2 * R) {
    return R - Math.sqrt(Math.max(0, R ** 2 - (h - R) ** 2));
  }
  if (h >= rec.height_mm) return rec.width_mm;
  if (rec.quirk_radius_mm <= 0) return R;
  const q = rec.quirk_radius_mm;
  return R + Math.sqrt(Math.max(
    0, q ** 2 - (h - rec.height_mm) ** 2));
}

/** Upper profile surface height above the ledge at
 * offset o from the wall outline (the void above the
 * bead/quirk starts here): bead upper arc for
 * o <= R, quirk arc for R < o <= width, face height
 * beyond the band. Monotone in o. */
export function beadUpperHeightAtOffsetMm(
  rec: BeadShape,
  o: number,
): number {
  const R = rec.bead_radius_mm;
  if (o <= 0) return R;
  if (o < R) {
    return R + Math.sqrt(Math.max(0, R ** 2 - (o - R) ** 2));
  }
  if (o >= rec.width_mm) return rec.height_mm;
  if (rec.quirk_radius_mm <= 0) return 2 * R;
  const q = rec.quirk_radius_mm;
  return rec.height_mm - Math.sqrt(Math.max(
    0, q ** 2 - (o - R) ** 2));
}

/** Lower profile surface height above the ledge at
 * offset o (the recess below the bead ends here):
 * bead lower arc for o < R, 0 at and beyond the bead
 * foot offset (no recess under the quirk/riser). */
export function beadLowerHeightAtOffsetMm(
  rec: BeadShape,
  o: number,
): number {
  const R = rec.bead_radius_mm;
  if (o <= 0) return R;
  if (o >= R) return 0;
  return R - Math.sqrt(Math.max(0, R ** 2 - (o - R) ** 2));
}

/** Project a point onto the bead band: along-span
 * parameter t (mm from start, unclamped) and inward
 * offset from the wall outline (positive into the
 * material, negative outside the wall). */
export function beadBandProjectionMm(
  rec: Pick<BeadEdgeRecord, "start_mm" | "end_mm" | "normal_mm" |
    "span_length_mm">,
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
