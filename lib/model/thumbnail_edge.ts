// Modeled thumbnail edge profile (v428thumbnailedge)
// — one definition of the measured record and its
// validation, consumed by the classifier, the
// planner, the generator, the side-B synthesis, and
// the sim alike. Never fork these rules: a record the
// classifier emits is exactly the record the
// generator flies and the sim declares, and a hostile
// record (tool profile mismatching the measured
// crown/fillet, centres inconsistent with the
// semi-axes/radius, a partial step span the form-bit
// envelope would overcut) is no record everywhere —
// named, never guessed.
//
// Thumbnail geometry: a straight outer edge whose
// profile is a convex quarter-ellipse crown (semi-
// axes a across, b in height, a > b — the shallow
// wide roll of a table/furniture edge) tangent to the
// face at A=(width,height) and tangent vertical at
// its foot (fillet_radius, height-b), a plain
// shoulder plane at offset fillet_radius below the
// crown foot when modeled (shoulder_mm >= 0), and a
// concave shoulder fillet arc of radius
// fillet_radius centred on the wall plane at
// (0,fillet_radius) rolling into the wall point
// B=(0,0). Profile coordinates are (offset from the
// wall outline, height from the wall point toward
// the face); width = fillet_radius + a, crown centre
// (width, height-b). The ellipse crown face is an
// extrusion surface, not a cylinder: a roundover
// quarter-arc, bead half-round, cove concave arc or
// ogee S-curve (all circular arcs, a == b) never own
// it and are never silently substituted, nor are
// core-box/ball bits. It is flown in ONE contour pass
// with a recorded thumbnail bit whose profile
// width/height and crown semi-axes/fillet radius
// match the measured edge; the bit axis rides outside
// the wall outline by the bearing radius
// (dia/2 - width > 0), tip at the wall point height,
// so the rotating envelope radius at height h above
// the tip is bearing + profile offset(h) and cuts
// exactly the modeled thumbnail surface. All
// dimensions are measured from the solid or recorded
// tool data — never invented. A bottom record
// (edge="bottom") flies only in the side-B flip
// setup, mirrored through the flip datum; profile
// heights measure from the wall point toward the
// face exactly as a top record measures them.

/** Tool/profile match tolerance (mm): the thumbnail
 * bit profile must cut exactly the modeled edge. */
export const THUMBNAIL_MATCH_TOL_MM = 0.05;
/** Minimum land between a flown thumbnail band and a
 * neighbour feature (mm). */
export const THUMBNAIL_MIN_LAND_MM = 1.5;

/** The recorded thumbnail bit (config or crib):
 * maximum diameter plus the form profile it cuts. */
export interface ThumbnailBitRecord {
  dia_mm: number;
  profile_width_mm: number;
  profile_height_mm: number;
  crown_a_mm: number;
  crown_b_mm: number;
  fillet_radius_mm: number;
}

/** The measured thumbnail record on a THUMBNAIL layer
 * (est.thumbnail). Start/end are the span endpoints
 * on the wall outline in the side-A part frame; a
 * bottom record mirrors with its layer into the
 * flipped frame. normal_mm is the outward unit
 * normal of the edge (away from the material). */
export interface ThumbnailEdgeRecord {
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
  /** Measured crown ellipse semi-axis across (a). */
  crown_a_mm: number;
  /** Measured crown ellipse semi-axis in height (b). */
  crown_b_mm: number;
  /** Crown ellipse centre in profile coordinates
   * (width, height-b). */
  crown_centre_mm: [number, number];
  /** Measured shoulder fillet radius. */
  fillet_radius_mm: number;
  /** Fillet arc centre in profile coordinates
   * (0, fillet_radius) — on the wall plane. */
  fillet_centre_mm: [number, number];
  /** Measured plain shoulder height between fillet
   * top and crown foot (height-b-fillet_radius). */
  shoulder_mm: number;
  span_length_mm: number;
  /** Measured face Z the profile spans from (top face
   * side A; bottom face for a bottom record). */
  face_z_mm: number;
  tool: ThumbnailBitRecord;
  tool_source: string;
  /** Opening face: absent = top face side A;
   * "bottom" flies only side B in a ready flip. */
  edge?: "bottom";
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const pt = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every(finite);

/** Validate a stored thumbnail record. Returns the
 * record or an error sentence naming the defect.
 * Consistency is exact: span length is the measured
 * endpoint distance, the normal is the unit outward
 * normal perpendicular to the span, width =
 * fillet_radius + crown a, crown centre at
 * (width, height-b) with a > b (an a == b crown is a
 * circular arc — roundover/bead territory, not a
 * thumbnail), fillet centre at (0, fillet_radius),
 * shoulder = height-b-fillet_radius >= 0, neither
 * termination is a partial step, and the recorded
 * thumbnail bit profile matches the measured
 * width/height/crown/fillet with a positive bearing
 * radius. */
export function validateThumbnailEdgeRecord(
  raw: unknown,
): { record: ThumbnailEdgeRecord } | { error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { error: "no est.thumbnail record" };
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
        "partial thumbnail span with a step termination into a " +
        "sharp remainder — the thumbnail form-bit envelope " +
        "would overcut the remainder past the measured span " +
        "end; model the thumbnail to the corners or hand-cut " +
        "it on a router table after the CNC cut",
    };
  }
  for (const key of [
    "width_mm", "height_mm", "crown_a_mm", "crown_b_mm",
    "fillet_radius_mm", "shoulder_mm", "span_length_mm",
    "face_z_mm",
  ] as const) {
    if (!finite(r[key])) return { error: `${key} is not a finite number` };
  }
  if (!pt(r.crown_centre_mm) || !pt(r.fillet_centre_mm)) {
    return {
      error:
        "crown_centre_mm/fillet_centre_mm are not measured " +
        "profile-coordinate centres — the ellipse crown and " +
        "shoulder fillet curves are part of the design",
    };
  }
  const width = r.width_mm as number;
  const height = r.height_mm as number;
  const a = r.crown_a_mm as number;
  const b = r.crown_b_mm as number;
  const filletR = r.fillet_radius_mm as number;
  const shoulder = r.shoulder_mm as number;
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
        `thumbnail bit to a guessed side of the wall`,
    };
  }
  if (!(width > 0) || width > 1000 || !(height > 0) || height > 1000 ||
      !(a > 0) || a > 1000 || !(b > 0) || b > 1000 ||
      !(filletR > 0) || filletR > 1000 || shoulder < 0 ||
      shoulder > 1000) {
    return {
      error:
        `profile width ${width} mm / height ${height} mm / ` +
        `crown a ${a} mm b ${b} mm / fillet radius ` +
        `${filletR} mm / shoulder ${shoulder} mm is not a ` +
        `measured thumbnail edge`,
    };
  }
  const cc = r.crown_centre_mm;
  const fc = r.fillet_centre_mm;
  const tol = 0.06;
  if (a <= b + tol ||
      Math.abs(width - (filletR + a)) > tol ||
      Math.abs(cc[0] - width) > tol ||
      Math.abs(cc[1] - (height - b)) > tol ||
      Math.abs(fc[0]) > tol ||
      Math.abs(fc[1] - filletR) > tol ||
      Math.abs(shoulder - (height - b - filletR)) > tol) {
    return {
      error:
        `crown centre (${cc[0]},${cc[1]}) a ${a} mm b ${b} mm / ` +
        `fillet centre (${fc[0]},${fc[1]}) radius ${filletR} mm / ` +
        `width ${width} mm height ${height} mm shoulder ` +
        `${shoulder} mm are not the measured thumbnail profile ` +
        `(ellipse crown a > b centred at (width, height-b), ` +
        `width = fillet radius + a, fillet centred on the wall ` +
        `plane at (0, fillet radius), shoulder = height-b-` +
        `fillet radius) — inconsistent thumbnail record; ` +
        `re-plan from the STEP`,
    };
  }
  const toolRaw = r.tool;
  if (typeof toolRaw !== "object" || toolRaw === null ||
      Array.isArray(toolRaw)) {
    return {
      error:
        "no recorded thumbnail bit in the record — tool data " +
        "is never invented; record a thumbnail bit in config " +
        "or the tool crib",
    };
  }
  const t = toolRaw as Record<string, unknown>;
  for (const key of [
    "dia_mm", "profile_width_mm", "profile_height_mm",
    "crown_a_mm", "crown_b_mm", "fillet_radius_mm",
  ] as const) {
    if (!finite(t[key]) || (t[key] as number) <= 0 ||
        (t[key] as number) > 1000) {
      return {
        error:
          `thumbnail bit ${key} ${JSON.stringify(t[key])} is not ` +
          `a recorded thumbnail bit dimension — tool data is ` +
          `never invented`,
      };
    }
  }
  const tool: ThumbnailBitRecord = {
    dia_mm: t.dia_mm as number,
    profile_width_mm: t.profile_width_mm as number,
    profile_height_mm: t.profile_height_mm as number,
    crown_a_mm: t.crown_a_mm as number,
    crown_b_mm: t.crown_b_mm as number,
    fillet_radius_mm: t.fillet_radius_mm as number,
  };
  const mismatch = (
    what: string, toolV: number, measV: number,
  ): { error: string } => ({
    error:
      `thumbnail bit profile ${what} ${toolV} mm does not match ` +
      `the measured thumbnail ${what} ${measV} mm — profile ` +
      `mismatch, the bit would cut a different crown/fillet ` +
      `curve than modeled; record a matching thumbnail bit ` +
      `or remodel the edge`,
  });
  if (Math.abs(tool.profile_width_mm - width) > THUMBNAIL_MATCH_TOL_MM) {
    return mismatch("width", tool.profile_width_mm, width);
  }
  if (Math.abs(tool.profile_height_mm - height) > THUMBNAIL_MATCH_TOL_MM) {
    return mismatch("height", tool.profile_height_mm, height);
  }
  if (Math.abs(tool.crown_a_mm - a) > THUMBNAIL_MATCH_TOL_MM) {
    return mismatch("crown a", tool.crown_a_mm, a);
  }
  if (Math.abs(tool.crown_b_mm - b) > THUMBNAIL_MATCH_TOL_MM) {
    return mismatch("crown b", tool.crown_b_mm, b);
  }
  if (Math.abs(tool.fillet_radius_mm - filletR) > THUMBNAIL_MATCH_TOL_MM) {
    return mismatch("fillet radius", tool.fillet_radius_mm, filletR);
  }
  if (tool.dia_mm / 2 - width <= 0.05) {
    return {
      error:
        `thumbnail bit dia ${tool.dia_mm} mm leaves bearing ` +
        `radius ${(tool.dia_mm / 2 - width).toFixed(2)} mm ` +
        `against the profile width ${width} mm — the bit axis ` +
        `would sit inside the wall outline with no bearing on ` +
        `the wall; record a larger-dia thumbnail bit`,
    };
  }
  if (r.edge !== undefined && r.edge !== "bottom") {
    return {
      error:
        `edge ${JSON.stringify(r.edge)} is not a measured face ` +
        `(absent = top face, "bottom" = bottom face side-B) — ` +
        `refusing to guess which setup flies the thumbnail edge`,
    };
  }
  return {
    record: {
      start_mm: [sx, sy],
      end_mm: [ex, ey],
      normal_mm: [nx, ny],
      termination: term as ThumbnailEdgeRecord["termination"],
      width_mm: width,
      height_mm: height,
      crown_a_mm: a,
      crown_b_mm: b,
      crown_centre_mm: [cc[0], cc[1]],
      fillet_radius_mm: filletR,
      fillet_centre_mm: [fc[0], fc[1]],
      shoulder_mm: shoulder,
      span_length_mm: span,
      face_z_mm: r.face_z_mm as number,
      tool,
      tool_source: typeof r.tool_source === "string" ? r.tool_source : "",
      ...(r.edge === "bottom" ? { edge: "bottom" as const } : {}),
    },
  };
}

type ThumbnailShape = Pick<
  ThumbnailEdgeRecord,
  "width_mm" | "height_mm" | "crown_a_mm" | "crown_b_mm" |
  "fillet_radius_mm"
>;

/** Profile offset from the wall outline at profile
 * height h above the wall point: the concave fillet
 * arc from the wall point (offset 0) out to the
 * shoulder offset (fillet radius at h = fillet
 * radius), the plain shoulder at that offset to the
 * crown foot, then the ellipse crown out to the face
 * point (offset width at h = height). Monotone. */
export function thumbnailOffsetAtHeightMm(
  rec: ThumbnailShape,
  h: number,
): number {
  const r = rec.fillet_radius_mm;
  const a = rec.crown_a_mm;
  const b = rec.crown_b_mm;
  if (h <= 0) return 0;
  if (h < r) {
    return Math.sqrt(Math.max(0, r ** 2 - (h - r) ** 2));
  }
  if (h < rec.height_mm - b) return r;
  if (h >= rec.height_mm) return rec.width_mm;
  const t = (h - (rec.height_mm - b)) / b;
  return rec.width_mm - a * Math.sqrt(Math.max(0, 1 - t ** 2));
}

/** Profile surface height above the wall point at
 * offset o from the wall outline (the void in front
 * of the profile starts here): fillet arc for
 * o < fillet radius, ellipse crown beyond, face
 * height past the band. Monotone in o. */
export function thumbnailHeightAtOffsetMm(
  rec: ThumbnailShape,
  o: number,
): number {
  const r = rec.fillet_radius_mm;
  const a = rec.crown_a_mm;
  const b = rec.crown_b_mm;
  if (o <= 0) return 0;
  if (o < r) {
    return r - Math.sqrt(Math.max(0, r ** 2 - o ** 2));
  }
  if (o >= rec.width_mm) return rec.height_mm;
  const t = (rec.width_mm - o) / a;
  return rec.height_mm - b +
    b * Math.sqrt(Math.max(0, 1 - t ** 2));
}

/** Project a point onto the thumbnail band: along-
 * span parameter t (mm from start, unclamped) and
 * inward offset from the wall outline (positive into
 * the material, negative outside the wall). */
export function thumbnailBandProjectionMm(
  rec: Pick<ThumbnailEdgeRecord, "start_mm" | "end_mm" |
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
