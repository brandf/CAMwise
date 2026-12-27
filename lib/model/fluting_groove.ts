// Modeled fluting groove (v428flutinggroove) — one
// definition of the measured record and its validation,
// consumed by the classifier, the planner, the
// generator, the side-B synthesis, and the sim alike.
// Never fork these rules: a record the classifier
// emits is exactly the record the generator flies and
// the sim declares, and a hostile record (tool radius
// mismatching the channel radius, channel deeper than
// its radius, width inconsistent with radius/depth, a
// flat closed end the round bit cannot form) is no
// record everywhere — named, never guessed.
//
// Fluting geometry: a concave half-round channel (a
// horizontal-axis cylinder of radius R opening on a
// face, depth <= R, opening width
// 2*sqrt(R^2-(R-depth)^2)) flown in ONE centreline
// pass with a recorded core-box (cove) bit whose
// radius matches the measured channel radius — the
// bit's hemispherical envelope swept along the
// centreline is exactly the modeled channel, spherical
// end caps included. A ball-nose is never silently
// substituted: the recorded tool kind is core-box,
// even though the envelope profile math coincides.
// A flat closed end cannot be formed by the round bit
// (it would overcut past the end wall or leave a
// spherical residual) and a channel deeper than its
// radius undercuts its own opening lips — both named
// not flown. All dimensions are measured from the
// solid or recorded tool data — never invented. A
// bottom record (edge="bottom") flies only in the
// side-B flip setup, mirrored through the flip datum;
// depths measure from the bottom face exactly as a
// top record measures from the top face.

/** Tool/channel radius match tolerance (mm): the
 * core-box radius must cut exactly the modeled
 * channel radius. */
export const FLUTING_MATCH_TOL_MM = 0.05;
/** Minimum land between a flown flute opening and a
 * neighbour/profile edge (mm). */
export const FLUTING_MIN_LAND_MM = 1.5;
/** Minimum pocket-wall clearance a flown pocket-floor
 * flute keeps (mm): opening capsule to the host
 * pocket wall, the profile-edge rule applied to the
 * pocket wall. */
export const FLUTING_POCKET_WALL_MIN_MM = 1.5;

/** The measured fluting record on a FLUTING layer
 * (est.fluting). Start/end centres are in the side-A
 * part frame; a bottom record mirrors with its layer
 * into the flipped frame. An open end centre sits
 * outside the profile edge (the traverse start/end). */
export interface FlutingGrooveRecord {
  start_centre_mm: [number, number];
  end_centre_mm: [number, number];
  /** Measured end form: spherical cap the bit plunges/
   * retracts in, open through the profile edge, or
   * flat closed end (never flown — the validator
   * refuses it by name). */
  start_form: "spherical" | "open" | "flat";
  end_form: "spherical" | "open" | "flat";
  /** Measured channel radius (mm). */
  radius_mm: number;
  /** Measured opening width at the face (mm):
   * 2*sqrt(R^2-(R-depth)^2). */
  width_mm: number;
  depth_mm: number;
  /** Start centre to end centre distance. */
  length_mm: number;
  /** Recorded core-box (cove) bit radius (mm). */
  tool_radius_mm: number;
  tool_source: string;
  /** Opening face: absent = top face side A;
   * "bottom" / "bottom_pocket_floor" fly only side B
   * in a ready flip; "pocket_floor" opens in a top
   * pocket floor, side A after the host pocket. */
  edge?: "bottom" | "pocket_floor" | "bottom_pocket_floor";
  /** Measured opening-face Z for a bottom /
   * pocket-floor record (pocket floor plane). */
  opening_z_mm?: number;
  /** Host pocket depth from its face (pocket-floor
   * records only): the layer start depth. */
  pocket_depth_mm?: number;
  /** Measured opening-capsule clearance to the host
   * pocket wall (pocket-floor only). */
  pocket_wall_clearance_mm?: number;
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const pt = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every(finite);

/** Validate a stored fluting record. Returns the
 * record or an error sentence naming the defect.
 * Consistency is exact: length is the measured centre
 * distance, width is the measured radius/depth
 * opening, depth does not exceed the radius, the
 * recorded core-box radius matches the channel
 * radius, and neither end is a flat closed end. */
export function validateFlutingGrooveRecord(
  raw: unknown,
): { record: FlutingGrooveRecord } | { error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { error: "no est.fluting record" };
  }
  const r = raw as Record<string, unknown>;
  if (!pt(r.start_centre_mm) || !pt(r.end_centre_mm)) {
    return {
      error:
        "start_centre_mm/end_centre_mm are not measured [x,y] centres — " +
        "the channel centreline is part of the design",
    };
  }
  for (const key of ["start_form", "end_form"] as const) {
    if (r[key] !== "spherical" && r[key] !== "open" && r[key] !== "flat") {
      return {
        error:
          `${key} ${JSON.stringify(r[key])} is not a measured channel ` +
          `end (spherical cap, open through the profile edge, or flat ` +
          `closed end) — refusing to fly a guessed end form`,
      };
    }
    if (r[key] === "flat") {
      return {
        error:
          `${key} is a flat closed end with no entry room — a round ` +
          `core-box bit cannot form a flat end wall (it would overcut ` +
          `past the wall or leave a spherical residual); remodel a ` +
          `spherical or open end, or hand-finish the end after the CNC cut`,
      };
    }
  }
  for (const key of [
    "radius_mm", "width_mm", "depth_mm", "length_mm", "tool_radius_mm",
  ] as const) {
    if (!finite(r[key])) return { error: `${key} is not a finite number` };
  }
  const radius = r.radius_mm as number;
  const width = r.width_mm as number;
  const depth = r.depth_mm as number;
  const length = r.length_mm as number;
  const toolR = r.tool_radius_mm as number;
  const [sx, sy] = r.start_centre_mm;
  const [ex, ey] = r.end_centre_mm;
  const centreDist = Math.hypot(ex - sx, ey - sy);
  if (!(length > 0) || Math.abs(length - centreDist) > 0.05) {
    return {
      error:
        `channel length ${length} mm is not the measured start-to-end ` +
        `centre distance ${centreDist.toFixed(2)} mm — refusing to ` +
        `traverse a guessed centreline`,
    };
  }
  if (!(radius > 0) || radius > 1000 || !(depth > 0) || depth > 1000 ||
      !(width > 0) || width > 1000) {
    return {
      error:
        `channel radius ${radius} mm / width ${width} mm / depth ` +
        `${depth} mm is not a measured fluting channel`,
    };
  }
  if (depth > radius + FLUTING_MATCH_TOL_MM) {
    return {
      error:
        `channel depth ${depth} mm is deeper than its radius ` +
        `${radius} mm — the channel undercuts its own opening lips ` +
        `and a core-box bit cannot enter without cutting the lips; ` +
        `remodel depth <= radius or hand-cut the flute with a router`,
    };
  }
  const measuredWidth =
    2 * Math.sqrt(Math.max(0, radius * radius - (radius - depth) ** 2));
  if (Math.abs(width - measuredWidth) > 0.05) {
    return {
      error:
        `opening width ${width} mm is not the measured radius/depth ` +
        `width ${measuredWidth.toFixed(2)} mm — inconsistent record, ` +
        `the pass would cut the channel walls or leave them thick; ` +
        `re-plan from the STEP`,
    };
  }
  if (!(toolR > 0) || toolR > 1000) {
    return {
      error:
        `tool radius ${toolR} mm is not a recorded core-box bit — ` +
        `tool data is never invented`,
    };
  }
  if (Math.abs(toolR - radius) > FLUTING_MATCH_TOL_MM) {
    return {
      error:
        `tool radius ${toolR} mm does not match the measured channel ` +
        `radius ${radius} mm — radius mismatch, the core-box bit is ` +
        `${toolR > radius ? "too large, it would cut past the modeled channel walls" : "too small, it would leave the channel narrower/shallower than modeled"}; ` +
        `record a matching core-box bit or remodel the channel`,
    };
  }
  if (r.edge !== undefined && r.edge !== "bottom" &&
      r.edge !== "pocket_floor" && r.edge !== "bottom_pocket_floor") {
    return {
      error:
        `edge ${JSON.stringify(r.edge)} is not a measured opening face ` +
        `(absent = top face, "bottom" = bottom face side-B, ` +
        `"pocket_floor" / "bottom_pocket_floor" = measured pocket ` +
        `floor) — refusing to guess which setup flies the fluting groove`,
    };
  }
  const pocketEdge = r.edge === "pocket_floor" ||
    r.edge === "bottom_pocket_floor";
  if (r.edge !== undefined && !finite(r.opening_z_mm)) {
    return {
      error:
        `${r.edge} fluting record carries no measured opening_z_mm — ` +
        "the face/pocket floor the depths measure from is part of " +
        "the design",
    };
  }
  if (pocketEdge &&
      (!finite(r.pocket_depth_mm) || (r.pocket_depth_mm as number) <= 0 ||
       (r.pocket_depth_mm as number) > 1000)) {
    return {
      error:
        `pocket depth ${JSON.stringify(r.pocket_depth_mm)} mm is not ` +
        "the measured host pocket depth — refusing to plunge from " +
        "a guessed pocket floor",
    };
  }
  if (pocketEdge &&
      (!finite(r.pocket_wall_clearance_mm) ||
       (r.pocket_wall_clearance_mm as number) <
         FLUTING_POCKET_WALL_MIN_MM - 0.01)) {
    return {
      error:
        `pocket wall clearance ` +
        `${JSON.stringify(r.pocket_wall_clearance_mm)} mm is below ` +
        `the ${FLUTING_POCKET_WALL_MIN_MM} mm minimum — the channel ` +
        "opening capsule crowds the host pocket wall; enlarge the " +
        "pocket, move the channel, or hand-cut the flute",
    };
  }
  if (!pocketEdge &&
      (r.pocket_depth_mm !== undefined ||
       r.pocket_wall_clearance_mm !== undefined)) {
    return {
      error:
        "pocket_depth_mm/pocket_wall_clearance_mm on a non-pocket-" +
        "floor fluting record — inconsistent record, refusing to " +
        "guess which face the depths measure from",
    };
  }
  if (pocketEdge &&
      (r.start_form !== "spherical" || r.end_form !== "spherical")) {
    return {
      error:
        `pocket-floor fluting ends ${JSON.stringify(r.start_form)}/` +
        `${JSON.stringify(r.end_form)} are not measured spherical ` +
        "ends — an open end would break the host pocket wall; " +
        "remodel spherical ends inside the pocket or hand-cut " +
        "the flute",
    };
  }
  return {
    record: {
      start_centre_mm: [sx, sy],
      end_centre_mm: [ex, ey],
      start_form: r.start_form as FlutingGrooveRecord["start_form"],
      end_form: r.end_form as FlutingGrooveRecord["end_form"],
      radius_mm: radius,
      width_mm: width,
      depth_mm: depth,
      length_mm: length,
      tool_radius_mm: toolR,
      tool_source: typeof r.tool_source === "string" ? r.tool_source : "",
      ...(r.edge !== undefined
        ? {
            edge: r.edge as "bottom" | "pocket_floor" |
              "bottom_pocket_floor",
            opening_z_mm: r.opening_z_mm as number,
            ...(pocketEdge
              ? {
                  pocket_depth_mm: r.pocket_depth_mm as number,
                  pocket_wall_clearance_mm:
                    r.pocket_wall_clearance_mm as number,
                }
              : {}),
          }
        : {}),
    },
  };
}

/** Distance from a point to the channel centreline
 * segment (start centre to end centre). */
/** True when the record flies only in the side-B flip
 * setup (bottom face or bottom pocket floor). */
export function flutingIsBottomEdge(
  rec: Pick<FlutingGrooveRecord, "edge">,
): boolean {
  return rec.edge === "bottom" || rec.edge === "bottom_pocket_floor";
}

/** Depth of the opening face below its setup face:
 * the host pocket depth for a pocket-floor record,
 * else 0. The layer start depth; the channel floor
 * sits this plus depth_mm from the setup face. */
export function flutingOpeningOffsetMm(
  rec: Pick<FlutingGrooveRecord, "pocket_depth_mm">,
): number {
  return rec.pocket_depth_mm ?? 0;
}

export function flutingCentrelineDistanceMm(
  rec: Pick<FlutingGrooveRecord, "start_centre_mm" | "end_centre_mm">,
  x: number,
  y: number,
): number {
  const [ax, ay] = rec.start_centre_mm;
  const [bx, by] = rec.end_centre_mm;
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0
    ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2))
    : 0;
  return Math.hypot(x - (ax + t * dx), y - (ay + t * dy));
}
