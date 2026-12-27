// Modeled dovetail groove (v428dovetailgroove) — one
// definition of the measured record and its validation,
// consumed by the classifier, the planner, the
// generator, the side-B synthesis, and the sim alike.
// Never fork these rules: a record the classifier
// emits is exactly the record the generator flies and
// the sim declares, and a hostile record (cutter wider
// or narrower than the floor, angle mismatch, cutter
// too short for the depth, merged opening with no
// retaining wall, entry widening too small for the
// cutter) is no record everywhere — named, never
// guessed.
//
// Dovetail geometry: a groove whose top opening is
// narrower than its flat floor, angled retaining
// walls both sides widening at the wall angle (from
// vertical, the dovetail-bit convention) from the
// opening to the floor. The opening is cleared by a
// straight tool on the opening outline down to the
// floor (the angled wall wedges beside the opening
// stand); the dovetail bit then plunges in a modeled
// entry widening (or enters at a modeled open end),
// traverses the groove centreline at floor depth
// cutting both wedges to the angled walls, returns to
// the entry, and retracts — it is never plunged
// through an angled wall where no entry widening or
// open end is modeled. The cutter sits at the tool
// tip: cutter dia = floor width, cutter angle = wall
// angle, cutter height reaches at least the depth.
// All dimensions are measured from the solid or
// recorded tool data — never invented. A bottom record
// (edge="bottom") flies only in the side-B flip setup,
// mirrored through the flip datum; depths measure from
// the bottom face exactly as a top record measures
// from the top face. A pocket-floor record
// (v428pocketfloordovetail, edge="pocket_floor" /
// "bottom_pocket_floor") opens in a measured pocket
// floor: opening/floor/angle/depth measure from that
// pocket floor (opening_z_mm), pocket_depth_mm is the
// host pocket depth from its face, and
// pocket_wall_clearance_mm is the measured clearance
// from the entry widening / floor capsule to the host
// pocket wall — the layer start depth is the pocket
// depth, its cut depth the groove depth from the
// pocket floor. A pocket-floor groove enters through
// a modeled entry widening only (an open end would
// break the host pocket wall).

/** Minimum retaining-wall overhang a flown dovetail
 * keeps per side (mm): (floor - opening)/2 thinner
 * and the angled wall retains nothing — named not
 * flown. */
export const DOVETAIL_MIN_OVERHANG_MM = 1.5;
/** Clearance the entry widening must give the cutter
 * (mm). */
export const DOVETAIL_CLEARANCE_MM = 0.5;
/** Cutter/floor match tolerance (mm): the cutter must
 * cut exactly the modeled floor width. */
export const DOVETAIL_MATCH_TOL_MM = 0.05;
/** Tool/wall angle match tolerance (degrees from
 * vertical). */
export const DOVETAIL_ANGLE_TOL_DEG = 0.25;
/** Minimum pocket-wall clearance a flown pocket-floor
 * dovetail keeps (mm): entry widening / floor capsule
 * to the host pocket wall, the profile-edge rule
 * applied to the pocket wall. */
export const DOVETAIL_POCKET_WALL_MIN_MM = 1.5;

/** The measured dovetail record on a DOVETAIL layer
 * (est.dovetail). Entry/groove-end centres are in the
 * side-A part frame; a bottom record mirrors with its
 * layer into the flipped frame. An open-end entry
 * centre sits outside the profile edge (the traverse
 * start), likewise an open groove end. */
export interface DovetailGrooveRecord {
  entry_centre_mm: [number, number];
  /** How the bit enters: a modeled entry widening it
   * plunges in, or a modeled open end it traverses
   * in from outside the profile edge. */
  entry_form: "widening" | "open_end";
  /** Entry widening width across the groove (mm);
   * the floor width for an open end. */
  entry_width_mm: number;
  /** Entry widening length along the groove (mm);
   * 0 for an open end. */
  entry_length_mm: number;
  /** Measured entry corner radius (mm, 0 = sharp /
   * open end). */
  entry_corner_radius_mm: number;
  groove_end_mm: [number, number];
  /** Groove end form: conical cutter end, or open
   * through the profile edge. */
  end_form: "cone" | "open_end";
  opening_width_mm: number;
  floor_width_mm: number;
  /** Wall angle from vertical (degrees), measured:
   * atan((floor - opening) / 2 / depth). */
  wall_angle_deg: number;
  depth_mm: number;
  /** Entry centre to groove end centre distance. */
  groove_length_mm: number;
  tool_cutter_dia_mm: number;
  /** Recorded bit angle from vertical (degrees). */
  tool_angle_deg: number;
  tool_cutter_height_mm: number;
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
  /** Measured entry-widening / floor-capsule
   * clearance to the host pocket wall (pocket-floor
   * only). */
  pocket_wall_clearance_mm?: number;
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const pt = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every(finite);

/** Validate a stored dovetail record. Returns the
 * record or an error sentence naming the defect.
 * Consistency is exact: groove length is the measured
 * centre distance, wall angle is the measured
 * opening/floor/depth angle, cutter dia matches the
 * floor width, cutter angle matches the wall angle,
 * cutter height reaches the depth, entry widening
 * clears the cutter both ways, the retaining-wall
 * overhang keeps the minimum. */
export function validateDovetailGrooveRecord(
  raw: unknown,
): { record: DovetailGrooveRecord } | { error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { error: "no est.dovetail record" };
  }
  const r = raw as Record<string, unknown>;
  if (!pt(r.entry_centre_mm) || !pt(r.groove_end_mm)) {
    return {
      error:
        "entry_centre_mm/groove_end_mm are not measured [x,y] centres — " +
        "the groove centreline is part of the design",
    };
  }
  if (r.entry_form !== "widening" && r.entry_form !== "open_end") {
    return {
      error:
        `entry_form ${JSON.stringify(r.entry_form)} is not a measured ` +
        `entry (widening the bit plunges in, or open_end it traverses ` +
        `in from) — refusing to plunge through an angled wall on a guess`,
    };
  }
  if (r.end_form !== "cone" && r.end_form !== "open_end") {
    return {
      error:
        `end_form ${JSON.stringify(r.end_form)} is not a measured groove ` +
        `end (cone cutter end, or open_end through the profile edge)`,
    };
  }
  for (const key of [
    "entry_width_mm", "entry_length_mm", "entry_corner_radius_mm",
    "opening_width_mm", "floor_width_mm", "wall_angle_deg",
    "depth_mm", "groove_length_mm",
    "tool_cutter_dia_mm", "tool_angle_deg", "tool_cutter_height_mm",
  ] as const) {
    if (!finite(r[key])) return { error: `${key} is not a finite number` };
  }
  const entryW = r.entry_width_mm as number;
  const entryL = r.entry_length_mm as number;
  const entryR = r.entry_corner_radius_mm as number;
  const openingW = r.opening_width_mm as number;
  const floorW = r.floor_width_mm as number;
  const wallAngle = r.wall_angle_deg as number;
  const depth = r.depth_mm as number;
  const grooveLen = r.groove_length_mm as number;
  const cutter = r.tool_cutter_dia_mm as number;
  const toolAngle = r.tool_angle_deg as number;
  const cutterH = r.tool_cutter_height_mm as number;
  const [ex, ey] = r.entry_centre_mm;
  const [sx, sy] = r.groove_end_mm;
  const centreDist = Math.hypot(sx - ex, sy - ey);
  if (!(grooveLen > 0) || Math.abs(grooveLen - centreDist) > 0.05) {
    return {
      error:
        `groove length ${grooveLen} mm is not the measured entry-to-end ` +
        `centre distance ${centreDist.toFixed(2)} mm — refusing to ` +
        `traverse a guessed centreline`,
    };
  }
  if (!(openingW > 0) || !(depth > 0) || depth > 1000 ||
      !(floorW > 0) || floorW > 1000) {
    return {
      error:
        `opening width ${openingW} mm / floor width ${floorW} mm / ` +
        `depth ${depth} mm is not a measured dovetail groove`,
    };
  }
  const overhang = (floorW - openingW) / 2;
  if (overhang <= 0.01) {
    return {
      error:
        `merged opening: the opening width ${openingW} mm is not ` +
        `narrower than the floor width ${floorW} mm, so there are no ` +
        `angled retaining walls — this is a plain trapezoid groove, ` +
        `not a dovetail; remodel a narrower opening or cut it as a pocket`,
    };
  }
  if (overhang < DOVETAIL_MIN_OVERHANG_MM - 0.01) {
    return {
      error:
        `retaining-wall overhang ${overhang.toFixed(2)} mm per side is ` +
        `below the ${DOVETAIL_MIN_OVERHANG_MM} mm minimum — wall too ` +
        `thin to retain a sliding dovetail; remodel a wider floor / ` +
        `narrower opening or hand-cut the groove`,
    };
  }
  const measuredAngle =
    (Math.atan(overhang / depth) * 180) / Math.PI;
  if (Math.abs(wallAngle - measuredAngle) > 0.05) {
    return {
      error:
        `wall angle ${wallAngle} deg is not the measured ` +
        `opening/floor/depth angle ${measuredAngle.toFixed(2)} deg — ` +
        `inconsistent record, the cutter would cut the angled walls ` +
        `or leave them thick; re-plan from the STEP`,
    };
  }
  if (!(cutter > 0) || !(cutterH > 0) ||
      !(toolAngle > 0) || toolAngle >= 45) {
    return {
      error:
        `tool cutter D${cutter} / angle ${toolAngle} deg / cutter ` +
        `height ${cutterH} mm is not a recorded dovetail bit — tool ` +
        `data is never invented`,
    };
  }
  if (Math.abs(cutter - floorW) > DOVETAIL_MATCH_TOL_MM) {
    return {
      error:
        `tool cutter dia ${cutter} mm does not match the measured ` +
        `floor width ${floorW} mm — cutter ${cutter > floorW ? "too wide, it would cut past the modeled floor into the angled walls" : "too narrow, it would leave the floor narrower than modeled"}; ` +
        `record a matching dovetail bit or remodel the groove`,
    };
  }
  if (Math.abs(toolAngle - wallAngle) > DOVETAIL_ANGLE_TOL_DEG) {
    return {
      error:
        `tool angle ${toolAngle} deg does not match the measured wall ` +
        `angle ${wallAngle.toFixed(2)} deg from vertical — angle ` +
        `mismatch, the cutter would ${toolAngle > wallAngle ? "cut into the angled retaining walls" : "leave the walls thicker than modeled"}; ` +
        `record a matching dovetail bit or remodel the groove angle`,
    };
  }
  if (cutterH < depth - DOVETAIL_MATCH_TOL_MM) {
    return {
      error:
        `tool cutter height ${cutterH} mm is shorter than the groove ` +
        `depth ${depth} mm — cutter too short, the neck/shank above ` +
        `the cutter would cut the angled walls; record a taller ` +
        `dovetail bit or remodel a shallower groove`,
    };
  }
  const neckDia = cutter - 2 * cutterH * Math.tan((toolAngle * Math.PI) / 180);
  if (neckDia <= 0) {
    return {
      error:
        `tool cutter D${cutter} angle ${toolAngle} deg height ` +
        `${cutterH} mm tapers to no neck (neck dia ${neckDia.toFixed(2)} ` +
        `mm) — not a recorded dovetail bit; record the real bit`,
    };
  }
  if (r.entry_form === "widening") {
    if (!(entryW > 0) || entryW > 1000 || !(entryL > 0) || entryL > 1000 ||
        !(entryR >= 0) || entryR > Math.min(entryW, entryL) / 2 + 0.01) {
      return {
        error:
          `entry widening ${entryW}x${entryL} mm corner R${entryR} is ` +
          `not a measured entry widening`,
      };
    }
    if (entryW < cutter + DOVETAIL_CLEARANCE_MM - 0.01 ||
        entryL < cutter + DOVETAIL_CLEARANCE_MM - 0.01) {
      return {
        error:
          `entry widening ${entryW}x${entryL} mm does not clear the ` +
          `cutter D${cutter} by ${DOVETAIL_CLEARANCE_MM} mm both ways — ` +
          `entry too small, the cutter cannot plunge through it ` +
          `without cutting the angled walls; enlarge the entry widening`,
      };
    }
  }
  if (r.edge !== undefined && r.edge !== "bottom" &&
      r.edge !== "pocket_floor" && r.edge !== "bottom_pocket_floor") {
    return {
      error:
        `edge ${JSON.stringify(r.edge)} is not a measured opening face ` +
        `(absent = top face, "bottom" = bottom face side-B, ` +
        `"pocket_floor" / "bottom_pocket_floor" = measured pocket ` +
        `floor) — refusing to guess which setup flies the dovetail groove`,
    };
  }
  const pocketEdge = r.edge === "pocket_floor" ||
    r.edge === "bottom_pocket_floor";
  if (r.edge !== undefined && !finite(r.opening_z_mm)) {
    return {
      error:
        `${r.edge} dovetail record carries no measured opening_z_mm — ` +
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
         DOVETAIL_POCKET_WALL_MIN_MM - 0.01)) {
    return {
      error:
        `pocket wall clearance ` +
        `${JSON.stringify(r.pocket_wall_clearance_mm)} mm is below ` +
        `the ${DOVETAIL_POCKET_WALL_MIN_MM} mm minimum — the entry ` +
        "widening / floor capsule crowds the host pocket wall; " +
        "enlarge the pocket, move the groove, or hand-cut the " +
        "dovetail groove",
    };
  }
  if (!pocketEdge &&
      (r.pocket_depth_mm !== undefined ||
       r.pocket_wall_clearance_mm !== undefined)) {
    return {
      error:
        "pocket_depth_mm/pocket_wall_clearance_mm on a non-pocket-" +
        "floor dovetail record — inconsistent record, refusing to " +
        "guess which face the depths measure from",
    };
  }
  if (pocketEdge &&
      (r.entry_form !== "widening" || r.end_form !== "cone")) {
    return {
      error:
        `pocket-floor dovetail entry ${JSON.stringify(r.entry_form)} / ` +
        `end ${JSON.stringify(r.end_form)} is not a measured entry ` +
        "widening with a conical end — an open end would break the " +
        "host pocket wall; remodel an entry widening inside the " +
        "pocket or hand-cut the groove",
    };
  }
  return {
    record: {
      entry_centre_mm: [ex, ey],
      entry_form: r.entry_form,
      entry_width_mm: entryW,
      entry_length_mm: entryL,
      entry_corner_radius_mm: entryR,
      groove_end_mm: [sx, sy],
      end_form: r.end_form,
      opening_width_mm: openingW,
      floor_width_mm: floorW,
      wall_angle_deg: wallAngle,
      depth_mm: depth,
      groove_length_mm: grooveLen,
      tool_cutter_dia_mm: cutter,
      tool_angle_deg: toolAngle,
      tool_cutter_height_mm: cutterH,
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

/** True when the record flies only in the side-B flip
 * setup (bottom face or bottom pocket floor). */
export function dovetailIsBottomEdge(
  rec: Pick<DovetailGrooveRecord, "edge">,
): boolean {
  return rec.edge === "bottom" || rec.edge === "bottom_pocket_floor";
}

/** Depth of the opening face below its setup face:
 * the host pocket depth for a pocket-floor record,
 * else 0. The layer start depth; the groove floor
 * sits this plus depth_mm from the setup face. */
export function dovetailOpeningOffsetMm(
  rec: Pick<DovetailGrooveRecord, "pocket_depth_mm">,
): number {
  return rec.pocket_depth_mm ?? 0;
}

/** Distance from a point to the groove centreline
 * segment (entry centre to groove end centre). */
export function dovetailCentrelineDistanceMm(
  rec: Pick<DovetailGrooveRecord, "entry_centre_mm" | "groove_end_mm">,
  x: number,
  y: number,
): number {
  const [ax, ay] = rec.entry_centre_mm;
  const [bx, by] = rec.groove_end_mm;
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0
    ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2))
    : 0;
  return Math.hypot(x - (ax + t * dx), y - (ay + t * dy));
}
