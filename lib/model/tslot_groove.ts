// Modeled T-slot groove (v428tslotgroove) — one
// definition of the measured record and its validation,
// consumed by the classifier, the planner, the
// generator, the side-B synthesis, and the sim alike.
// Never fork these rules: a record the classifier
// emits is exactly the record the generator flies and
// the sim declares, and a hostile record (undercut
// wider than the cutter, lip too thin, entry widening
// too small for the cutter, floor depth inconsistent
// with lip + undercut height) is no record everywhere
// — named, never guessed.
//
// T-slot geometry: a narrow top slot over a wider
// undercut, retaining lips both sides, with a modeled
// entry widening at one end of the groove. The entry/
// slot opening is cleared by a straight tool on the
// opening outline down to the floor (the lip strips
// beside the slot stand); the T-slot bit then plunges
// its cutter in the entry widening, traverses the
// groove centreline at undercut depth (neck in the
// slot, head cutting the undercut under both lips),
// returns to the entry, and retracts — it can never
// retract through the narrow slot, and it is never
// plunged through a lip where no entry widening is
// modeled. The cutter sits at the tool tip
// (head_bottom 0): cutter dia = undercut width, cutter
// height = undercut height, neck dia clears the slot
// width, entry widening clears the cutter both ways.
// All dimensions are measured from the solid or
// recorded tool data — never invented. A bottom record
// (edge="bottom") flies only in the side-B flip setup,
// mirrored through the flip datum; depths measure from
// the bottom face exactly as a top record measures
// from the top face. A pocket-floor record
// (v428pocketfloortslot, edge="pocket_floor" /
// "bottom_pocket_floor") opens in a measured pocket
// floor: lip/undercut/floor depths measure from that
// pocket floor (opening_z_mm), pocket_depth_mm is the
// host pocket depth from its face, and
// pocket_wall_clearance_mm is the measured clearance
// from the entry widening / undercut capsule to the
// host pocket wall — the layer start depth is the
// pocket depth, its cut depth the floor depth from
// the pocket floor.

/** Minimum retaining-lip thickness a flown T-slot
 * keeps (mm): thinner and the lip a sliding bolt head
 * captures behind is not a lip — named not flown. */
export const TSLOT_MIN_LIP_MM = 1.5;
/** Clearance the entry widening must give the cutter
 * and the slot must give the neck (mm). */
export const TSLOT_CLEARANCE_MM = 0.5;
/** Cutter/undercut match tolerance (mm): the head
 * must cut exactly the modeled undercut width/height. */
export const TSLOT_MATCH_TOL_MM = 0.05;
/** Minimum pocket-wall clearance a flown pocket-floor
 * T-slot keeps (mm): entry widening / undercut capsule
 * to the host pocket wall, the profile-edge rule
 * applied to the pocket wall. */
export const TSLOT_POCKET_WALL_MIN_MM = 1.5;

/** The measured T-slot record on a TSLOT layer
 * (est.tslot). Entry/groove-end centres are in the
 * side-A part frame; a bottom record mirrors with its
 * layer into the flipped frame. */
export interface TslotGrooveRecord {
  entry_centre_mm: [number, number];
  /** Entry widening width across the groove (mm). */
  entry_width_mm: number;
  /** Entry widening length along the groove (mm). */
  entry_length_mm: number;
  /** Measured entry corner radius (mm, 0 = sharp). */
  entry_corner_radius_mm: number;
  groove_end_mm: [number, number];
  slot_width_mm: number;
  /** Entry centre to groove end centre distance. */
  groove_length_mm: number;
  lip_thickness_mm: number;
  undercut_width_mm: number;
  undercut_height_mm: number;
  /** Opening face to undercut floor: lip + height. */
  floor_depth_mm: number;
  tool_cutter_dia_mm: number;
  tool_neck_dia_mm: number;
  tool_cutter_height_mm: number;
  /** Recorded neck length (cutter top to shank) when
   * the tool data names it: the lip must not exceed
   * it, or the shank would have to enter the slot. */
  tool_neck_length_mm?: number;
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
  /** Measured entry-widening / undercut-capsule
   * clearance to the host pocket wall (pocket-floor
   * only). */
  pocket_wall_clearance_mm?: number;
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const pt = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every(finite);

/** Validate a stored T-slot record. Returns the
 * record or an error sentence naming the defect.
 * Consistency is exact: groove length is the measured
 * centre distance, floor depth is lip + undercut
 * height, cutter dia/height match the undercut,
 * entry widening clears the cutter both ways, slot
 * clears the neck, lip keeps the minimum and fits the
 * recorded neck length when named. */
export function validateTslotGrooveRecord(
  raw: unknown,
): { record: TslotGrooveRecord } | { error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { error: "no est.tslot record" };
  }
  const r = raw as Record<string, unknown>;
  if (!pt(r.entry_centre_mm) || !pt(r.groove_end_mm)) {
    return {
      error:
        "entry_centre_mm/groove_end_mm are not measured [x,y] centres — " +
        "the groove centreline is part of the design",
    };
  }
  for (const key of [
    "entry_width_mm", "entry_length_mm", "entry_corner_radius_mm",
    "slot_width_mm", "groove_length_mm",
    "lip_thickness_mm", "undercut_width_mm", "undercut_height_mm",
    "floor_depth_mm", "tool_cutter_dia_mm", "tool_neck_dia_mm",
    "tool_cutter_height_mm",
  ] as const) {
    if (!finite(r[key])) return { error: `${key} is not a finite number` };
  }
  const entryW = r.entry_width_mm as number;
  const entryL = r.entry_length_mm as number;
  const entryR = r.entry_corner_radius_mm as number;
  const slotW = r.slot_width_mm as number;
  const grooveLen = r.groove_length_mm as number;
  const lip = r.lip_thickness_mm as number;
  const underW = r.undercut_width_mm as number;
  const underH = r.undercut_height_mm as number;
  const floorDepth = r.floor_depth_mm as number;
  const cutter = r.tool_cutter_dia_mm as number;
  const neck = r.tool_neck_dia_mm as number;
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
  if (!(entryW > 0) || entryW > 1000 || !(entryL > 0) || entryL > 1000 ||
      !(entryR >= 0) || entryR > Math.min(entryW, entryL) / 2 + 0.01 ||
      !(slotW > 0) || !(underW > slotW) || !(underH > 0) || underH > 1000) {
    return {
      error:
        `entry widening ${entryW}x${entryL} mm corner R${entryR} / slot ` +
        `width ${slotW} mm / undercut ${underW}x${underH} mm is not a ` +
        `measured T-slot groove (the undercut must be wider than the ` +
        `slot or there are no retaining lips)`,
    };
  }
  if (Math.abs(floorDepth - (lip + underH)) > 0.05 ||
      !(floorDepth > 0) || floorDepth > 1000) {
    return {
      error:
        `floor depth ${floorDepth} mm is not lip ${lip} mm + undercut ` +
        `height ${underH} mm — over-deep/inconsistent record, the ` +
        `cutter would gouge the floor or cut the lips`,
    };
  }
  if (lip < TSLOT_MIN_LIP_MM - 0.01) {
    return {
      error:
        `lip thickness ${lip} mm is below the ${TSLOT_MIN_LIP_MM} mm ` +
        `retaining-lip minimum — too thin to capture a bolt head; ` +
        `remodel a thicker lip or cut the T-slot by hand`,
    };
  }
  if (!(cutter > neck) || !(neck > 0) || !(cutterH > 0)) {
    return {
      error:
        `tool cutter D${cutter} / neck D${neck} / cutter height ` +
        `${cutterH} mm is not a recorded T-slot bit (cutter must ` +
        `exceed neck) — tool data is never invented`,
    };
  }
  if (Math.abs(cutter - underW) > TSLOT_MATCH_TOL_MM) {
    return {
      error:
        `tool cutter dia ${cutter} mm does not match the measured ` +
        `undercut width ${underW} mm — cutter mismatch, the head ` +
        `would ${cutter > underW ? "cut past the modeled undercut into the lip walls" : "leave the undercut narrower than modeled"}; ` +
        `record a matching T-slot bit or remodel the undercut`,
    };
  }
  if (Math.abs(cutterH - underH) > TSLOT_MATCH_TOL_MM) {
    return {
      error:
        `tool cutter height ${cutterH} mm does not match the measured ` +
        `undercut height ${underH} mm — height mismatch, the head ` +
        `would ${cutterH > underH ? "cut up into the retaining lips" : "leave undercut stock above the head"}; ` +
        `record a matching T-slot bit or remodel the undercut`,
    };
  }
  if (entryW < cutter + TSLOT_CLEARANCE_MM - 0.01 ||
      entryL < cutter + TSLOT_CLEARANCE_MM - 0.01) {
    return {
      error:
        `entry widening ${entryW}x${entryL} mm does not clear the ` +
        `cutter D${cutter} by ${TSLOT_CLEARANCE_MM} mm both ways — ` +
        `entry too small, the cutter cannot plunge through it ` +
        `without cutting the lips; enlarge the entry widening`,
    };
  }
  if (slotW < neck + TSLOT_CLEARANCE_MM - 0.01) {
    return {
      error:
        `slot width ${slotW} mm does not clear the neck D${neck} by ` +
        `${TSLOT_CLEARANCE_MM} mm — slot too narrow, the neck ` +
        `would cut the lip walls on the traverse; widen the slot ` +
        `or record a narrower-neck bit`,
    };
  }
  const neckLen = r.tool_neck_length_mm;
  if (neckLen !== undefined &&
      (!finite(neckLen) || neckLen <= 0 || lip > neckLen + 0.01)) {
    return {
      error:
        `lip thickness ${lip} mm exceeds the recorded neck length ` +
        `${JSON.stringify(neckLen)} mm — lip too thick for the bit, ` +
        `the shank would have to enter the slot; record a ` +
        `longer-neck bit or remodel a thinner lip`,
    };
  }
  if (r.edge !== undefined && r.edge !== "bottom" &&
      r.edge !== "pocket_floor" && r.edge !== "bottom_pocket_floor") {
    return {
      error:
        `edge ${JSON.stringify(r.edge)} is not a measured opening face ` +
        `(absent = top face, "bottom" = bottom face side-B, ` +
        `"pocket_floor" / "bottom_pocket_floor" = measured pocket ` +
        `floor) — refusing to guess which setup flies the T-slot groove`,
    };
  }
  const pocketEdge = r.edge === "pocket_floor" ||
    r.edge === "bottom_pocket_floor";
  if (r.edge !== undefined && !finite(r.opening_z_mm)) {
    return {
      error:
        `${r.edge} T-slot record carries no measured opening_z_mm — ` +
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
         TSLOT_POCKET_WALL_MIN_MM - 0.01)) {
    return {
      error:
        `pocket wall clearance ` +
        `${JSON.stringify(r.pocket_wall_clearance_mm)} mm is below ` +
        `the ${TSLOT_POCKET_WALL_MIN_MM} mm minimum — the entry ` +
        "widening / undercut capsule crowds the host pocket wall; " +
        "enlarge the pocket, move the groove, or hand-cut the " +
        "T-slot groove",
    };
  }
  if (!pocketEdge &&
      (r.pocket_depth_mm !== undefined ||
       r.pocket_wall_clearance_mm !== undefined)) {
    return {
      error:
        "pocket_depth_mm/pocket_wall_clearance_mm on a non-pocket-" +
        "floor T-slot record — inconsistent record, refusing to " +
        "guess which face the depths measure from",
    };
  }
  return {
    record: {
      entry_centre_mm: [ex, ey],
      entry_width_mm: entryW,
      entry_length_mm: entryL,
      entry_corner_radius_mm: entryR,
      groove_end_mm: [sx, sy],
      slot_width_mm: slotW,
      groove_length_mm: grooveLen,
      lip_thickness_mm: lip,
      undercut_width_mm: underW,
      undercut_height_mm: underH,
      floor_depth_mm: floorDepth,
      tool_cutter_dia_mm: cutter,
      tool_neck_dia_mm: neck,
      tool_cutter_height_mm: cutterH,
      ...(finite(neckLen) ? { tool_neck_length_mm: neckLen } : {}),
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

/** Distance from a point to the groove centreline
 * segment (entry centre to groove end centre). */
export function tslotCentrelineDistanceMm(
  rec: Pick<TslotGrooveRecord, "entry_centre_mm" | "groove_end_mm">,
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

/** True when the record flies only in the side-B flip
 * setup (bottom face or bottom pocket floor). */
export function tslotIsBottomEdge(
  rec: Pick<TslotGrooveRecord, "edge">,
): boolean {
  return rec.edge === "bottom" || rec.edge === "bottom_pocket_floor";
}

/** Depth of the opening face below its setup face:
 * the host pocket depth for a pocket-floor record,
 * else 0. The layer start depth; the floor sits this
 * plus floor_depth_mm from the setup face. */
export function tslotOpeningOffsetMm(
  rec: Pick<TslotGrooveRecord, "pocket_depth_mm">,
): number {
  return rec.pocket_depth_mm ?? 0;
}
