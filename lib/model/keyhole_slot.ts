// Modeled keyhole hanging slot (v428keyholeslot) —
// one definition of the measured record and its
// validation, consumed by the classifier, the planner,
// the generator, the side-B synthesis, and the sim
// alike. Never fork these rules: a record the
// classifier emits is exactly the record the generator
// flies and the sim declares, and a hostile record
// (undercut wider than the cutter, lip too thin, entry
// too small for the cutter, floor depth inconsistent
// with lip + undercut height) is no record everywhere
// — named, never guessed.
//
// Keyhole geometry: a large entry hole opening into a
// narrow slot with an undercut wider than the slot
// below a retaining lip. The entry/slot opening is
// cleared by a straight tool on the opening outline
// down to the floor (the lip strips beside the slot
// stand); the keyhole/T-slot bit then plunges its
// cutter through the entry hole, traverses the slot
// centreline at undercut depth (neck in the slot, head
// cutting the undercut under the lip), returns to the
// entry, and retracts — it can never retract through
// the narrow slot. The cutter sits at the tool tip
// (head_bottom 0): cutter dia = undercut width, cutter
// height = undercut height, neck dia clears the slot
// width, entry dia clears the cutter. All dimensions
// are measured from the solid or recorded tool data —
// never invented. A bottom record (edge="bottom")
// flies only in the side-B flip setup, mirrored
// through the flip datum; depths measure from the
// bottom face exactly as a top record measures from
// the top face.

/** Minimum retaining-lip thickness a flown keyhole
 * keeps (mm): thinner and the lip the screw head
 * captures behind is not a lip — named not flown. */
export const KEYHOLE_MIN_LIP_MM = 1.5;
/** Diametral clearance the entry hole must give the
 * cutter and the slot must give the neck (mm). */
export const KEYHOLE_CLEARANCE_MM = 0.5;
/** Cutter/undercut match tolerance (mm): the head
 * must cut exactly the modeled undercut width/height. */
export const KEYHOLE_MATCH_TOL_MM = 0.05;

/** The measured keyhole record on a KEYHOLE layer
 * (est.keyhole). Entry/slot-end centres are in the
 * side-A part frame; a bottom record mirrors with its
 * layer into the flipped frame. */
export interface KeyholeSlotRecord {
  entry_centre_mm: [number, number];
  entry_dia_mm: number;
  slot_end_mm: [number, number];
  slot_width_mm: number;
  /** Entry centre to slot end centre distance. */
  slot_length_mm: number;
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
   * "bottom" flies only side B in a ready flip. */
  edge?: "bottom";
  /** Measured opening-face Z for a bottom record. */
  opening_z_mm?: number;
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const pt = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every(finite);

/** Validate a stored keyhole record. Returns the
 * record or an error sentence naming the defect.
 * Consistency is exact: slot length is the measured
 * centre distance, floor depth is lip + undercut
 * height, cutter dia/height match the undercut,
 * entry clears the cutter, slot clears the neck,
 * lip keeps the minimum and fits the recorded neck
 * length when named. */
export function validateKeyholeSlotRecord(
  raw: unknown,
): { record: KeyholeSlotRecord } | { error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { error: "no est.keyhole record" };
  }
  const r = raw as Record<string, unknown>;
  if (!pt(r.entry_centre_mm) || !pt(r.slot_end_mm)) {
    return {
      error:
        "entry_centre_mm/slot_end_mm are not measured [x,y] centres — " +
        "the slot centreline is part of the design",
    };
  }
  for (const key of [
    "entry_dia_mm", "slot_width_mm", "slot_length_mm",
    "lip_thickness_mm", "undercut_width_mm", "undercut_height_mm",
    "floor_depth_mm", "tool_cutter_dia_mm", "tool_neck_dia_mm",
    "tool_cutter_height_mm",
  ] as const) {
    if (!finite(r[key])) return { error: `${key} is not a finite number` };
  }
  const entryDia = r.entry_dia_mm as number;
  const slotW = r.slot_width_mm as number;
  const slotLen = r.slot_length_mm as number;
  const lip = r.lip_thickness_mm as number;
  const underW = r.undercut_width_mm as number;
  const underH = r.undercut_height_mm as number;
  const floorDepth = r.floor_depth_mm as number;
  const cutter = r.tool_cutter_dia_mm as number;
  const neck = r.tool_neck_dia_mm as number;
  const cutterH = r.tool_cutter_height_mm as number;
  const [ex, ey] = r.entry_centre_mm;
  const [sx, sy] = r.slot_end_mm;
  const centreDist = Math.hypot(sx - ex, sy - ey);
  if (!(slotLen > 0) || Math.abs(slotLen - centreDist) > 0.05) {
    return {
      error:
        `slot length ${slotLen} mm is not the measured entry-to-end ` +
        `centre distance ${centreDist.toFixed(2)} mm — refusing to ` +
        `traverse a guessed centreline`,
    };
  }
  if (!(entryDia > 0) || entryDia > 1000 || !(slotW > 0) ||
      !(underW > slotW) || !(underH > 0) || underH > 1000) {
    return {
      error:
        `entry D${entryDia} / slot width ${slotW} mm / undercut ` +
        `${underW}x${underH} mm is not a measured keyhole (the ` +
        `undercut must be wider than the slot or there is no lip)`,
    };
  }
  if (Math.abs(floorDepth - (lip + underH)) > 0.05 ||
      !(floorDepth > 0) || floorDepth > 1000) {
    return {
      error:
        `floor depth ${floorDepth} mm is not lip ${lip} mm + undercut ` +
        `height ${underH} mm — over-deep/inconsistent record, the ` +
        `cutter would gouge the floor or cut the lip`,
    };
  }
  if (lip < KEYHOLE_MIN_LIP_MM - 0.01) {
    return {
      error:
        `lip thickness ${lip} mm is below the ${KEYHOLE_MIN_LIP_MM} mm ` +
        `retaining-lip minimum — too thin to capture a screw head; ` +
        `remodel a thicker lip or cut the keyhole by hand`,
    };
  }
  if (!(cutter > neck) || !(neck > 0) || !(cutterH > 0)) {
    return {
      error:
        `tool cutter D${cutter} / neck D${neck} / cutter height ` +
        `${cutterH} mm is not a recorded keyhole bit (cutter must ` +
        `exceed neck) — tool data is never invented`,
    };
  }
  if (Math.abs(cutter - underW) > KEYHOLE_MATCH_TOL_MM) {
    return {
      error:
        `tool cutter dia ${cutter} mm does not match the measured ` +
        `undercut width ${underW} mm — cutter mismatch, the head ` +
        `would ${cutter > underW ? "cut past the modeled undercut into the lip walls" : "leave the undercut narrower than modeled"}; ` +
        `record a matching keyhole bit or remodel the undercut`,
    };
  }
  if (Math.abs(cutterH - underH) > KEYHOLE_MATCH_TOL_MM) {
    return {
      error:
        `tool cutter height ${cutterH} mm does not match the measured ` +
        `undercut height ${underH} mm — height mismatch, the head ` +
        `would ${cutterH > underH ? "cut up into the retaining lip" : "leave undercut stock above the head"}; ` +
        `record a matching keyhole bit or remodel the undercut`,
    };
  }
  if (entryDia < cutter + KEYHOLE_CLEARANCE_MM - 0.01) {
    return {
      error:
        `entry hole D${entryDia} does not clear the cutter D${cutter} ` +
        `by ${KEYHOLE_CLEARANCE_MM} mm — entry too small, the cutter ` +
        `cannot plunge through it; enlarge the entry hole`,
    };
  }
  if (slotW < neck + KEYHOLE_CLEARANCE_MM - 0.01) {
    return {
      error:
        `slot width ${slotW} mm does not clear the neck D${neck} by ` +
        `${KEYHOLE_CLEARANCE_MM} mm — slot too narrow, the neck ` +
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
  if (r.edge !== undefined && r.edge !== "bottom") {
    return {
      error:
        `edge ${JSON.stringify(r.edge)} is not a measured opening face ` +
        `(absent = top face, "bottom" = bottom face side-B) — ` +
        `refusing to guess which setup flies the keyhole`,
    };
  }
  if (r.edge === "bottom" && !finite(r.opening_z_mm)) {
    return {
      error:
        "bottom keyhole record carries no measured opening_z_mm — " +
        "the bottom face the depths measure from is part of the design",
    };
  }
  return {
    record: {
      entry_centre_mm: [ex, ey],
      entry_dia_mm: entryDia,
      slot_end_mm: [sx, sy],
      slot_width_mm: slotW,
      slot_length_mm: slotLen,
      lip_thickness_mm: lip,
      undercut_width_mm: underW,
      undercut_height_mm: underH,
      floor_depth_mm: floorDepth,
      tool_cutter_dia_mm: cutter,
      tool_neck_dia_mm: neck,
      tool_cutter_height_mm: cutterH,
      ...(finite(neckLen) ? { tool_neck_length_mm: neckLen } : {}),
      tool_source: typeof r.tool_source === "string" ? r.tool_source : "",
      ...(r.edge === "bottom"
        ? { edge: "bottom" as const, opening_z_mm: r.opening_z_mm as number }
        : {}),
    },
  };
}

/** Distance from a point to the slot centreline
 * segment (entry centre to slot end centre). */
export function keyholeCentrelineDistanceMm(
  rec: Pick<KeyholeSlotRecord, "entry_centre_mm" | "slot_end_mm">,
  x: number,
  y: number,
): number {
  const [ax, ay] = rec.entry_centre_mm;
  const [bx, by] = rec.slot_end_mm;
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0
    ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2))
    : 0;
  return Math.hypot(x - (ax + t * dx), y - (ay + t * dy));
}
