// Modeled ovolo edge profile (v428ovoloedge)
// — one definition of the measured record and its
// validation, consumed by the classifier, the
// planner, the generator, the side-B synthesis, and
// the sim alike. Never fork these rules: a record the
// classifier emits is exactly the record the
// generator flies and the sim declares, and a hostile
// record (tool profile mismatching the measured
// crown/fillets, centres inconsistent with the
// radii, a partial step span the form-bit envelope
// would overcut) is no record everywhere — named,
// never guessed.
//
// Ovolo geometry: a straight outer edge whose
// profile is a convex quarter-round crown (radius
// R) rolling into a concave fillet on BOTH sides:
// below, a concave bottom fillet (radius fb, centre
// (ledge,fb)) rolling from the ledge point (ledge,0)
// on the inset ledge plane (wall outline to ledge)
// up to the crown foot (ledge+fb,fb); the crown
// (centre (ledge+fb+R,fb)) rolls from its foot to
// the crown top (ledge+fb+R,fb+R); above, a concave
// top fillet (radius ft, centre (ledge+fb+R,height))
// rolling from the crown top to the face point
// (width,height). Profile coordinates are (offset
// from the wall outline, height from the ledge plane
// toward the face): height = fb+R+ft, width =
// ledge+fb+R+ft. Distinct from roundover ownership
// (plain convex quarter-arc from wall outline to
// face — the ovolo crown never reaches the wall, it
// is inset behind ledge + bottom fillet and rolls
// into a top fillet), from bead/astragal half-round
// forms (outermost point on the wall outline), from
// thumbnail (quarter-ellipse crown), cove (concave
// only) and ogee (S-curve to the wall) —
// verify-first, none of those opt-ins claim it, and
// it is never double-flown. Roundover/bead/astragal/
// thumbnail/cove/ogee/core-box/ball bits are never
// silently substituted. Flown in ONE contour pass
// with a recorded ovolo bit whose profile
// width/height and crown/fillet radii match the
// measured edge; the bit axis rides outside the wall
// outline by the bearing radius (dia/2 - width > 0),
// tip at the ledge height, so the rotating envelope
// radius at height h above the tip is bearing +
// profile offset(h) and cuts exactly the modeled
// ovolo surface. All dimensions are measured from
// the solid or recorded tool data — never invented.
// A bottom record (edge="bottom") flies only in the
// side-B flip setup, mirrored through the flip
// datum; profile heights measure from the ledge
// toward the face exactly as a top record measures
// them.

/** Tool/profile match tolerance (mm). */
export const OVOLO_MATCH_TOL_MM = 0.05;
/** Minimum land between a flown ovolo band and a
 * neighbour feature (mm). */
export const OVOLO_MIN_LAND_MM = 1.5;

/** The recorded ovolo bit (config or crib):
 * maximum diameter plus the form profile it cuts. */
export interface OvoloBitRecord {
  dia_mm: number;
  profile_width_mm: number;
  profile_height_mm: number;
  crown_radius_mm: number;
  top_fillet_radius_mm: number;
  bottom_fillet_radius_mm: number;
}

/** The measured ovolo record on an OVOLO layer
 * (est.ovolo). Start/end are the span endpoints on
 * the wall outline in the side-A part frame; a bottom
 * record mirrors with its layer into the flipped
 * frame. normal_mm is the outward unit normal. */
export interface OvoloEdgeRecord {
  start_mm: [number, number];
  end_mm: [number, number];
  normal_mm: [number, number];
  termination: ["corner" | "step", "corner" | "step"];
  width_mm: number;
  height_mm: number;
  /** Measured convex quarter-round crown radius. */
  crown_radius_mm: number;
  /** Half-round centre in profile coordinates
   * (R, bottom_fillet+R). */
  crown_centre_mm: [number, number];
  /** Measured concave top fillet radius. */
  top_fillet_radius_mm: number;
  /** Top fillet centre (ledge+bottom_fillet+R,
   * height). */
  top_fillet_centre_mm: [number, number];
  /** Measured concave bottom fillet radius. */
  bottom_fillet_radius_mm: number;
  /** Bottom fillet centre (ledge, bottom_fillet). */
  bottom_fillet_centre_mm: [number, number];
  /** Measured ledge plane extent from the wall
   * outline to the bottom fillet foot. */
  ledge_mm: number;
  span_length_mm: number;
  face_z_mm: number;
  tool: OvoloBitRecord;
  tool_source: string;
  edge?: "bottom";
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const pt = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every(finite);

/** Validate a stored ovolo record. Returns the
 * record or an error sentence naming the defect.
 * Consistency is exact: span length is the measured
 * endpoint distance, normal is the unit outward
 * normal perpendicular to the span, height =
 * bottom_fillet+R+top_fillet, width =
 * ledge+bottom_fillet+R+top_fillet, centres at
 * (ledge+bottom+R,bottom) / (ledge+bottom+R,height)
 * / (ledge,bottom), neither termination a partial
 * step, and the recorded ovolo bit profile
 * matches the measured width/height/radii with a
 * positive bearing radius. */
export function validateOvoloEdgeRecord(
  raw: unknown,
): { record: OvoloEdgeRecord } | { error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { error: "no est.ovolo record" };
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
        "partial ovolo span with a step termination into a " +
        "sharp remainder — the ovolo form-bit envelope " +
        "would overcut the remainder past the measured span " +
        "end; model the ovolo to the corners or hand-cut " +
        "it on a router table after the CNC cut",
    };
  }
  for (const key of [
    "width_mm", "height_mm", "crown_radius_mm",
    "top_fillet_radius_mm", "bottom_fillet_radius_mm",
    "ledge_mm", "span_length_mm", "face_z_mm",
  ] as const) {
    if (!finite(r[key])) return { error: `${key} is not a finite number` };
  }
  if (!pt(r.crown_centre_mm) || !pt(r.top_fillet_centre_mm) ||
      !pt(r.bottom_fillet_centre_mm)) {
    return {
      error:
        "crown_centre_mm/top_fillet_centre_mm/" +
        "bottom_fillet_centre_mm are not measured profile-" +
        "coordinate centres — the crown and fillet curves " +
        "are part of the design",
    };
  }
  const width = r.width_mm as number;
  const height = r.height_mm as number;
  const R = r.crown_radius_mm as number;
  const qt = r.top_fillet_radius_mm as number;
  const qb = r.bottom_fillet_radius_mm as number;
  const ledge = r.ledge_mm as number;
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
        `ovolo bit to a guessed side of the wall`,
    };
  }
  if (!(width > 0) || width > 1000 || !(height > 0) || height > 1000 ||
      !(R > 0) || R > 1000 || !(qt > 0) || qt > 1000 ||
      !(qb > 0) || qb > 1000 || !(ledge >= 0) || ledge > 1000) {
    return {
      error:
        `profile width ${width} mm / height ${height} mm / ` +
        `crown radius ${R} mm / top fillet ${qt} mm / ` +
        `bottom fillet ${qb} mm / ledge ${ledge} mm is not a ` +
        `measured ovolo edge`,
    };
  }
  const bc = r.crown_centre_mm;
  const tc = r.top_fillet_centre_mm;
  const botc = r.bottom_fillet_centre_mm;
  const tol = 0.06;
  const crownU = ledge + qb + R;
  if (Math.abs(height - (qb + R + qt)) > tol ||
      Math.abs(width - (ledge + qb + R + qt)) > tol ||
      Math.abs(bc[0] - crownU) > tol ||
      Math.abs(bc[1] - qb) > tol ||
      Math.abs(tc[0] - crownU) > tol ||
      Math.abs(tc[1] - height) > tol ||
      Math.abs(botc[0] - ledge) > tol ||
      Math.abs(botc[1] - qb) > tol) {
    return {
      error:
        `crown centre (${bc[0]},${bc[1]}) radius ${R} mm / ` +
        `top fillet centre (${tc[0]},${tc[1]}) radius ` +
        `${qt} mm / bottom fillet centre ` +
        `(${botc[0]},${botc[1]}) radius ${qb} mm / width ` +
        `${width} mm height ${height} mm ledge ${ledge} mm ` +
        `are not the measured ovolo profile (height = ` +
        `bottom fillet+R+top fillet, width = ledge+bottom ` +
        `fillet+R+top fillet, centres ` +
        `(ledge+bottom+R,bottom)/(ledge+bottom+R,height)/` +
        `(ledge,bottom)) — inconsistent ovolo record; ` +
        `re-plan from the STEP`,
    };
  }
  const toolRaw = r.tool;
  if (typeof toolRaw !== "object" || toolRaw === null ||
      Array.isArray(toolRaw)) {
    return {
      error:
        "no recorded ovolo bit in the record — tool data " +
        "is never invented; record an ovolo bit in config " +
        "or the tool crib",
    };
  }
  const t = toolRaw as Record<string, unknown>;
  for (const key of [
    "dia_mm", "profile_width_mm", "profile_height_mm",
    "crown_radius_mm", "top_fillet_radius_mm",
    "bottom_fillet_radius_mm",
  ] as const) {
    if (!finite(t[key]) || (t[key] as number) <= 0 ||
        (t[key] as number) > 1000) {
      return {
        error:
          `ovolo bit ${key} ${JSON.stringify(t[key])} is not ` +
          `a recorded ovolo bit dimension — tool data is ` +
          `never invented`,
      };
    }
  }
  const tool: OvoloBitRecord = {
    dia_mm: t.dia_mm as number,
    profile_width_mm: t.profile_width_mm as number,
    profile_height_mm: t.profile_height_mm as number,
    crown_radius_mm: t.crown_radius_mm as number,
    top_fillet_radius_mm: t.top_fillet_radius_mm as number,
    bottom_fillet_radius_mm: t.bottom_fillet_radius_mm as number,
  };
  const mismatch = (
    what: string, toolV: number, measV: number,
  ): { error: string } => ({
    error:
      `ovolo bit profile ${what} ${toolV} mm does not match ` +
      `the measured ovolo ${what} ${measV} mm — profile ` +
      `mismatch, the bit would cut a different crown/` +
      `fillet curve than modeled; record a matching ovolo ` +
      `bit or remodel the edge`,
  });
  if (Math.abs(tool.profile_width_mm - width) > OVOLO_MATCH_TOL_MM) {
    return mismatch("width", tool.profile_width_mm, width);
  }
  if (Math.abs(tool.profile_height_mm - height) > OVOLO_MATCH_TOL_MM) {
    return mismatch("height", tool.profile_height_mm, height);
  }
  if (Math.abs(tool.crown_radius_mm - R) > OVOLO_MATCH_TOL_MM) {
    return mismatch("crown radius", tool.crown_radius_mm, R);
  }
  if (Math.abs(tool.top_fillet_radius_mm - qt) > OVOLO_MATCH_TOL_MM) {
    return mismatch("top fillet radius", tool.top_fillet_radius_mm, qt);
  }
  if (Math.abs(tool.bottom_fillet_radius_mm - qb) > OVOLO_MATCH_TOL_MM) {
    return mismatch(
      "bottom fillet radius", tool.bottom_fillet_radius_mm, qb);
  }
  if (tool.dia_mm / 2 - width <= 0.05) {
    return {
      error:
        `ovolo bit dia ${tool.dia_mm} mm leaves bearing ` +
        `radius ${(tool.dia_mm / 2 - width).toFixed(2)} mm ` +
        `against the profile width ${width} mm — the bit axis ` +
        `would sit inside the wall outline with no bearing on ` +
        `the wall; record a larger-dia ovolo bit`,
    };
  }
  if (r.edge !== undefined && r.edge !== "bottom") {
    return {
      error:
        `edge ${JSON.stringify(r.edge)} is not a measured face ` +
        `(absent = top face, "bottom" = bottom face side-B) — ` +
        `refusing to guess which setup flies the ovolo edge`,
    };
  }
  return {
    record: {
      start_mm: [sx, sy],
      end_mm: [ex, ey],
      normal_mm: [nx, ny],
      termination: term as OvoloEdgeRecord["termination"],
      width_mm: width,
      height_mm: height,
      crown_radius_mm: R,
      crown_centre_mm: [bc[0], bc[1]],
      top_fillet_radius_mm: qt,
      top_fillet_centre_mm: [tc[0], tc[1]],
      bottom_fillet_radius_mm: qb,
      bottom_fillet_centre_mm: [botc[0], botc[1]],
      ledge_mm: ledge,
      span_length_mm: span,
      face_z_mm: r.face_z_mm as number,
      tool,
      tool_source: typeof r.tool_source === "string" ? r.tool_source : "",
      ...(r.edge === "bottom" ? { edge: "bottom" as const } : {}),
    },
  };
}

type OvoloShape = Pick<
  OvoloEdgeRecord,
  "width_mm" | "height_mm" | "crown_radius_mm" |
  "top_fillet_radius_mm" | "bottom_fillet_radius_mm" | "ledge_mm"
>;

/** Profile offset from the wall outline at profile
 * height h above the ledge plane: bottom fillet arc
 * from the ledge point (offset ledge at h=0) out to
 * the crown foot (offset ledge+fb at h=fb), crown
 * quarter-arc out to the crown top (offset
 * ledge+fb+R at h=fb+R), top fillet arc out to the
 * face point (offset width at h=height). Offset is
 * monotonic in h; void is offset < offset(h) per
 * height (single upper band). */
export function ovoloOffsetAtHeightMm(
  rec: OvoloShape,
  h: number,
): number {
  const R = rec.crown_radius_mm;
  const ft = rec.top_fillet_radius_mm;
  const fb = rec.bottom_fillet_radius_mm;
  const ledge = rec.ledge_mm;
  if (h <= 0) return ledge;
  if (h < fb) {
    return ledge + Math.sqrt(Math.max(0, fb ** 2 - (h - fb) ** 2));
  }
  if (h < fb + R) {
    return ledge + fb + R -
      Math.sqrt(Math.max(0, R ** 2 - (h - fb) ** 2));
  }
  if (h >= rec.height_mm) return rec.width_mm;
  return ledge + fb + R +
    Math.sqrt(Math.max(0, ft ** 2 - (rec.height_mm - h) ** 2));
}

/** Void height interval above the ledge plane at
 * offset o from the wall outline (heights where the
 * profile offset exceeds o — the form bit cuts
 * there): a single upper interval from the profile
 * surface height at o to the face height. Empty past
 * the profile width. */
export function ovoloVoidIntervalsAtOffsetMm(
  rec: OvoloShape,
  o: number,
): [number, number][] {
  const R = rec.crown_radius_mm;
  const ft = rec.top_fillet_radius_mm;
  const fb = rec.bottom_fillet_radius_mm;
  const ledge = rec.ledge_mm;
  const H = rec.height_mm;
  if (o >= rec.width_mm) return [];
  let surface: number;
  if (o < ledge) {
    surface = 0;
  } else if (o < ledge + fb) {
    surface = fb - Math.sqrt(Math.max(0, fb ** 2 - (o - ledge) ** 2));
  } else if (o < ledge + fb + R) {
    surface = fb +
      Math.sqrt(Math.max(0, R ** 2 - (ledge + fb + R - o) ** 2));
  } else {
    surface = H -
      Math.sqrt(Math.max(0, ft ** 2 - (o - ledge - fb - R) ** 2));
  }
  return surface < H ? [[surface, H]] : [];
}

/** Project a point onto the ovolo band: along-span
 * parameter t and inward offset from the wall
 * outline. */
export function ovoloBandProjectionMm(
  rec: Pick<OvoloEdgeRecord, "start_mm" | "end_mm" |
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

/** Upper void floor height at offset o (start of the
 * void interval; height when no void). */
export function ovoloUpperHeightAtOffsetMm(
  rec: OvoloShape, o: number,
): number {
  const iv = ovoloVoidIntervalsAtOffsetMm(rec, o);
  const upper = iv[iv.length - 1];
  return upper && upper[1] >= rec.height_mm ? upper[0] : rec.height_mm;
}

/** Lower void ceiling height at offset o (the ovolo
 * profile has no lower/re-entrant void band — the
 * surface recedes monotonically — so always 0). */
export function ovoloLowerHeightAtOffsetMm(
  _rec: OvoloShape, _o: number,
): number {
  return 0;
}
