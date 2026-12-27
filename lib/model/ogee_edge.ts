// Modeled ogee edge profile (v428ogeeedge) — one
// definition of the measured record and its validation,
// consumed by the classifier, the planner, the
// generator, the side-B synthesis, and the sim alike.
// Never fork these rules: a record the classifier
// emits is exactly the record the generator flies and
// the sim declares, and a hostile record (tool profile
// mismatching the measured S-curve, inflection/centres
// inconsistent with the radii, a partial step span the
// form-bit envelope would overcut) is no record
// everywhere — named, never guessed.
//
// Ogee geometry: a straight outer edge whose profile
// is an S-curve from the face point A (offset =
// profile width from the wall outline, at the face)
// through a measured inflection I to the wall point B
// (offset 0, profile height below the face): a concave
// arc A->I (centre on the air side) tangent at I to a
// convex arc I->B (centre on the material side). It is
// flown in ONE contour pass with a recorded ogee bit
// whose profile width/height and concave/convex radii
// match the measured curve; the bit axis rides outside
// the wall outline by the bearing radius
// (dia/2 - width > 0), tip at the wall point height,
// so the rotating envelope radius at height h above
// the tip is bearing + curve offset(h) and cuts
// exactly the modeled S surface. A roundover (convex
// only), cove/core-box (concave only) or ball-nose bit
// is never silently substituted. All dimensions are
// measured from the solid or recorded tool data —
// never invented. A bottom record (edge="bottom")
// flies only in the side-B flip setup, mirrored
// through the flip datum; profile heights measure
// from the wall point toward the face exactly as a
// top record measures them.

/** Tool/profile match tolerance (mm): the ogee bit
 * profile must cut exactly the modeled S-curve. */
export const OGEE_MATCH_TOL_MM = 0.05;
/** Minimum land between a flown ogee band and a
 * neighbour feature (mm). */
export const OGEE_MIN_LAND_MM = 1.5;

/** The recorded ogee bit (config or crib): maximum
 * diameter plus the form profile it cuts. */
export interface OgeeBitRecord {
  dia_mm: number;
  profile_width_mm: number;
  profile_height_mm: number;
  concave_radius_mm: number;
  convex_radius_mm: number;
}

/** The measured ogee record on an OGEE layer
 * (est.ogee). Start/end are the span endpoints on the
 * wall outline in the side-A part frame; a bottom
 * record mirrors with its layer into the flipped
 * frame. normal_mm is the outward unit normal of the
 * edge (away from the material). Profile coordinates
 * are (offset from the wall outline, height from the
 * wall point B toward the face): B=(0,0),
 * I=(inflection_offset, inflection_height),
 * A=(width, height). */
export interface OgeeEdgeRecord {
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
  concave_radius_mm: number;
  convex_radius_mm: number;
  inflection_offset_mm: number;
  inflection_height_mm: number;
  /** Concave arc centre in profile coordinates. */
  concave_centre_mm: [number, number];
  /** Convex arc centre in profile coordinates. */
  convex_centre_mm: [number, number];
  span_length_mm: number;
  /** Measured face Z the profile spans from (top face
   * side A; bottom face for a bottom record). */
  face_z_mm: number;
  tool: OgeeBitRecord;
  tool_source: string;
  /** Opening face: absent = top face side A;
   * "bottom" flies only side B in a ready flip. */
  edge?: "bottom";
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const pt = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every(finite);

/** Validate a stored ogee record. Returns the record
 * or an error sentence naming the defect. Consistency
 * is exact: span length is the measured endpoint
 * distance, the normal is the unit outward normal
 * perpendicular to the span, both arc centres sit at
 * their radii from A/I and I/B with I between the
 * centres (tangent inflection), the concave centre is
 * on the air side and the convex centre on the
 * material side, neither termination is a partial
 * step, and the recorded ogee bit profile matches the
 * measured width/height/radii with a positive bearing
 * radius. */
export function validateOgeeEdgeRecord(
  raw: unknown,
): { record: OgeeEdgeRecord } | { error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { error: "no est.ogee record" };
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
        "partial ogee span with a step termination into a sharp " +
        "remainder — the ogee form-bit envelope would overcut " +
        "the remainder past the measured span end; model the " +
        "ogee to the corners or hand-cut it on a router table " +
        "after the CNC cut",
    };
  }
  for (const key of [
    "width_mm", "height_mm", "concave_radius_mm",
    "convex_radius_mm", "inflection_offset_mm",
    "inflection_height_mm", "span_length_mm", "face_z_mm",
  ] as const) {
    if (!finite(r[key])) return { error: `${key} is not a finite number` };
  }
  if (!pt(r.concave_centre_mm) || !pt(r.convex_centre_mm)) {
    return {
      error:
        "concave_centre_mm/convex_centre_mm are not measured " +
        "profile-coordinate arc centres — the S-curve is part " +
        "of the design",
    };
  }
  const width = r.width_mm as number;
  const height = r.height_mm as number;
  const rc = r.concave_radius_mm as number;
  const rv = r.convex_radius_mm as number;
  const io = r.inflection_offset_mm as number;
  const ih = r.inflection_height_mm as number;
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
        `ogee bit to a guessed side of the wall`,
    };
  }
  if (!(width > 0) || width > 1000 || !(height > 0) || height > 1000 ||
      !(rc > 0) || rc > 1000 || !(rv > 0) || rv > 1000) {
    return {
      error:
        `profile width ${width} mm / height ${height} mm / ` +
        `concave radius ${rc} mm / convex radius ${rv} mm is ` +
        `not a measured ogee edge`,
    };
  }
  if (!(io > 0) || io >= width || !(ih > 0) || ih >= height) {
    return {
      error:
        `inflection offset ${io} mm / height ${ih} mm does not ` +
        `sit inside the profile width ${width} mm / height ` +
        `${height} mm — the S-curve inflection is part of the ` +
        `design; re-plan from the STEP`,
    };
  }
  const cc = r.concave_centre_mm;
  const cv = r.convex_centre_mm;
  const dist = (
    a: [number, number], b: [number, number],
  ): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const A: [number, number] = [width, height];
  const I: [number, number] = [io, ih];
  const B: [number, number] = [0, 0];
  const tol = 0.06;
  if (Math.abs(dist(cc, A) - rc) > tol ||
      Math.abs(dist(cc, I) - rc) > tol) {
    return {
      error:
        `concave centre (${cc[0]},${cc[1]}) is not at the ` +
        `concave radius ${rc} mm from the face point and the ` +
        `inflection — inconsistent S-curve record; re-plan ` +
        `from the STEP`,
    };
  }
  if (Math.abs(dist(cv, I) - rv) > tol ||
      Math.abs(dist(cv, B) - rv) > tol) {
    return {
      error:
        `convex centre (${cv[0]},${cv[1]}) is not at the ` +
        `convex radius ${rv} mm from the inflection and the ` +
        `wall point — inconsistent S-curve record; re-plan ` +
        `from the STEP`,
    };
  }
  if (Math.abs(dist(cc, cv) - (rc + rv)) > tol) {
    return {
      error:
        `concave/convex centres are ${dist(cc, cv).toFixed(2)} mm ` +
        `apart, not concave+convex radii ${(rc + rv).toFixed(2)} mm ` +
        `— the arcs are not tangent at the inflection, so this ` +
        `is not one ogee S-curve; re-plan from the STEP`,
    };
  }
  if (!(cc[0] < io) || !(cv[0] > io)) {
    return {
      error:
        `concave centre offset ${cc[0]} mm / convex centre ` +
        `offset ${cv[0]} mm do not straddle the inflection ` +
        `offset ${io} mm (concave centre air side, convex ` +
        `centre material side) — not a measured ogee S-curve`,
    };
  }
  const toolRaw = r.tool;
  if (typeof toolRaw !== "object" || toolRaw === null ||
      Array.isArray(toolRaw)) {
    return {
      error:
        "no recorded ogee bit in the record — tool data is " +
        "never invented; record an ogee bit in config or the " +
        "tool crib",
    };
  }
  const t = toolRaw as Record<string, unknown>;
  for (const key of [
    "dia_mm", "profile_width_mm", "profile_height_mm",
    "concave_radius_mm", "convex_radius_mm",
  ] as const) {
    if (!finite(t[key]) || (t[key] as number) <= 0 ||
        (t[key] as number) > 1000) {
      return {
        error:
          `ogee bit ${key} ${JSON.stringify(t[key])} is not a ` +
          `recorded ogee bit dimension — tool data is never ` +
          `invented`,
      };
    }
  }
  const tool: OgeeBitRecord = {
    dia_mm: t.dia_mm as number,
    profile_width_mm: t.profile_width_mm as number,
    profile_height_mm: t.profile_height_mm as number,
    concave_radius_mm: t.concave_radius_mm as number,
    convex_radius_mm: t.convex_radius_mm as number,
  };
  const mismatch = (
    what: string, toolV: number, measV: number,
  ): { error: string } => ({
    error:
      `ogee bit profile ${what} ${toolV} mm does not match the ` +
      `measured ogee ${what} ${measV} mm — profile mismatch, ` +
      `the bit would cut a different S-curve than modeled; ` +
      `record a matching ogee bit or remodel the edge`,
  });
  if (Math.abs(tool.profile_width_mm - width) > OGEE_MATCH_TOL_MM) {
    return mismatch("width", tool.profile_width_mm, width);
  }
  if (Math.abs(tool.profile_height_mm - height) > OGEE_MATCH_TOL_MM) {
    return mismatch("height", tool.profile_height_mm, height);
  }
  if (Math.abs(tool.concave_radius_mm - rc) > OGEE_MATCH_TOL_MM) {
    return mismatch("concave radius", tool.concave_radius_mm, rc);
  }
  if (Math.abs(tool.convex_radius_mm - rv) > OGEE_MATCH_TOL_MM) {
    return mismatch("convex radius", tool.convex_radius_mm, rv);
  }
  if (tool.dia_mm / 2 - width <= 0.05) {
    return {
      error:
        `ogee bit dia ${tool.dia_mm} mm leaves bearing radius ` +
        `${(tool.dia_mm / 2 - width).toFixed(2)} mm against the ` +
        `profile width ${width} mm — the bit axis would sit ` +
        `inside the wall outline with no bearing on the wall; ` +
        `record a larger-dia ogee bit`,
    };
  }
  if (r.edge !== undefined && r.edge !== "bottom") {
    return {
      error:
        `edge ${JSON.stringify(r.edge)} is not a measured face ` +
        `(absent = top face, "bottom" = bottom face side-B) — ` +
        `refusing to guess which setup flies the ogee edge`,
    };
  }
  return {
    record: {
      start_mm: [sx, sy],
      end_mm: [ex, ey],
      normal_mm: [nx, ny],
      termination: term as OgeeEdgeRecord["termination"],
      width_mm: width,
      height_mm: height,
      concave_radius_mm: rc,
      convex_radius_mm: rv,
      inflection_offset_mm: io,
      inflection_height_mm: ih,
      concave_centre_mm: [cc[0], cc[1]],
      convex_centre_mm: [cv[0], cv[1]],
      span_length_mm: span,
      face_z_mm: r.face_z_mm as number,
      tool,
      tool_source: typeof r.tool_source === "string" ? r.tool_source : "",
      ...(r.edge === "bottom" ? { edge: "bottom" as const } : {}),
    },
  };
}

/** Curve offset from the wall outline at profile
 * height h above the wall point B (0 at B, width at
 * the face). Lower arc convex, upper arc concave. */
export function ogeeOffsetAtHeightMm(
  rec: Pick<
    OgeeEdgeRecord,
    "width_mm" | "height_mm" | "concave_radius_mm" |
    "convex_radius_mm" | "inflection_height_mm" |
    "concave_centre_mm" | "convex_centre_mm"
  >,
  h: number,
): number {
  if (h <= 0) return 0;
  if (h >= rec.height_mm) return rec.width_mm;
  if (h <= rec.inflection_height_mm) {
    const [co, ch] = rec.convex_centre_mm;
    return co - Math.sqrt(Math.max(
      0, rec.convex_radius_mm ** 2 - (h - ch) ** 2));
  }
  const [co, ch] = rec.concave_centre_mm;
  return co + Math.sqrt(Math.max(
    0, rec.concave_radius_mm ** 2 - (h - ch) ** 2));
}

/** Profile height above the wall point B at curve
 * offset o from the wall outline (inverse of
 * ogeeOffsetAtHeightMm; 0 at the wall, height at the
 * face point). */
export function ogeeHeightAtOffsetMm(
  rec: Pick<
    OgeeEdgeRecord,
    "width_mm" | "height_mm" | "concave_radius_mm" |
    "convex_radius_mm" | "inflection_offset_mm" |
    "concave_centre_mm" | "convex_centre_mm"
  >,
  o: number,
): number {
  if (o <= 0) return 0;
  if (o >= rec.width_mm) return rec.height_mm;
  if (o <= rec.inflection_offset_mm) {
    const [co, ch] = rec.convex_centre_mm;
    return ch + Math.sqrt(Math.max(
      0, rec.convex_radius_mm ** 2 - (o - co) ** 2));
  }
  const [co, ch] = rec.concave_centre_mm;
  return ch - Math.sqrt(Math.max(
    0, rec.concave_radius_mm ** 2 - (o - co) ** 2));
}

/** Project a point onto the ogee band: along-span
 * parameter t (mm from start, unclamped) and inward
 * offset from the wall outline (positive into the
 * material, negative outside the wall). */
export function ogeeBandProjectionMm(
  rec: Pick<OgeeEdgeRecord, "start_mm" | "end_mm" | "normal_mm" |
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
