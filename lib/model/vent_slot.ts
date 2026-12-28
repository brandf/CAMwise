// Modeled ventilation slot array (v428ventslot) —
// one definition of the measured record and its
// validation, consumed by the classifier, the planner,
// the generator, the side-B synthesis, and the sim
// alike. Never fork these rules: a record the
// classifier emits is exactly the record the generator
// flies and the sim declares, and a hostile record
// (pitch/land/open-area inconsistent with the measured
// centres and slot dims, tool wider than the slot,
// airflow ratio arithmetic wrong or insufficient) is
// no record everywhere — named, never guessed.
//
// Vent geometry: a uniform array of >= 3 equal oblong
// through slots (capsules: overall length 24..140 mm,
// width 4..16 mm, length >= 2x width) on a straight
// axis-aligned pitch line, pitch uniform so the lands
// between slots survive and the total open area is as
// modeled. Distinct from a generic slot/pocket
// (single/two/rectangular/blind slots), a keyhole
// (entry + undercut) and a dado groove. Flown with a
// recorded endmill no wider than the slot (contour +
// centreline clearing, stepdown through the panel);
// airflow is measured only against a recorded required
// open area, absent requirement = named unmeasured.
// All dimensions measured from the solid or recorded
// tool/requirement data — never invented. A bottom
// record (edge="bottom": slots flush on the bottom
// face, top opening recessed) flies only in the
// side-B flip setup, mirrored through the flip datum;
// depth is the full panel thickness either way.

/** Tool/record match tolerance (mm). */
export const VENTSLOT_MATCH_TOL_MM = 0.05;
/** Minimum land between a flown slot wall and a
 * neighbour/profile edge (mm). */
export const VENTSLOT_MIN_LAND_MM = 1.5;
/** Pitch uniformity / alignment cap (mm). */
export const VENTSLOT_PATTERN_TOL_MM = 0.25;

export interface VentslotAirflowRecord {
  required_open_area_mm2: number;
  /** Total open area / required (>= 1: airflow met). */
  ratio: number;
  /** Total open area - required (>= 0). */
  surplus_mm2: number;
}

/** The measured vent array record on a VENTSLOT layer
 * (est.ventslot). Centres are slot centres in the
 * side-A part frame, ordered along the pitch line; a
 * bottom record mirrors with its layer into the
 * flipped frame. orientation is the slot long axis. */
export interface VentSlotRecord {
  centres_mm: [number, number][];
  orientation: "x" | "y";
  slot_length_mm: number;
  slot_width_mm: number;
  /** Full panel thickness (through slots). */
  depth_mm: number;
  /** Mean consecutive centre distance (measured). */
  pitch_mm: number;
  /** Max |gap - pitch| over consecutive centres. */
  pitch_dev_mm: number;
  /** Max centre deviation along the slot axis from
   * the first centre (array alignment). */
  alignment_mm: number;
  /** Land between adjacent slot walls: pitch - width
   * (>= min land, or the lands do not survive). */
  land_mm: number;
  /** Nearest slot wall to nearest profile edge. */
  edge_land_mm: number;
  /** One slot capsule area: (L-W)*W + pi*(W/2)^2. */
  slot_area_mm2: number;
  /** Total modeled open area: count * slot area. */
  open_area_mm2: number;
  /** Measured profile (panel) area. */
  panel_area_mm2: number;
  /** Open area / panel area. */
  open_ratio: number;
  /** Recorded tool diameter (mm), <= slot width. */
  tool_dia_mm: number;
  tool_source: string;
  /** Opening face: absent = top face side A;
   * "bottom" flies only side B in a ready flip. */
  edge?: "bottom";
  /** Measured opening-face Z for a bottom record. */
  opening_z_mm?: number;
  airflow?: VentslotAirflowRecord;
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const pt = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every(finite);

/** Capsule area of one oblong slot. */
export function ventslotSlotAreaMm2(
  lengthMm: number, widthMm: number,
): number {
  return (lengthMm - widthMm) * widthMm +
    Math.PI * (widthMm / 2) ** 2;
}

/** Measured pitch geometry from ordered centres:
 * mean gap, max gap deviation, max alignment
 * deviation along the slot axis. */
export function ventslotPatternMm(
  centres: [number, number][],
  orientation: "x" | "y",
): { pitch_mm: number; pitch_dev_mm: number; alignment_mm: number } {
  const gaps: number[] = [];
  for (let i = 1; i < centres.length; i++) {
    gaps.push(Math.hypot(
      centres[i]![0] - centres[i - 1]![0],
      centres[i]![1] - centres[i - 1]![1],
    ));
  }
  const pitch = gaps.length
    ? gaps.reduce((s, g) => s + g, 0) / gaps.length : 0;
  const dev = gaps.length
    ? Math.max(...gaps.map((g) => Math.abs(g - pitch))) : 0;
  const along = orientation === "x" ? 0 : 1;
  const first = centres[0]?.[along] ?? 0;
  const alignment = centres.length
    ? Math.max(...centres.map((c) => Math.abs(c[along] - first))) : 0;
  return { pitch_mm: pitch, pitch_dev_mm: dev, alignment_mm: alignment };
}

/** Stepdown levels for the through depth: at most
 * one tool diameter per level. */
export function ventslotStepdownLevels(
  rec: Pick<VentSlotRecord, "depth_mm" | "tool_dia_mm">,
): number {
  return Math.max(1, Math.ceil(rec.depth_mm / rec.tool_dia_mm - 1e-9));
}

/** End centres of one slot capsule. */
export function ventslotEndCentresMm(
  rec: Pick<VentSlotRecord, "orientation" | "slot_length_mm" | "slot_width_mm">,
  centre: [number, number],
): [[number, number], [number, number]] {
  const half = (rec.slot_length_mm - rec.slot_width_mm) / 2;
  return rec.orientation === "x"
    ? [[centre[0] - half, centre[1]], [centre[0] + half, centre[1]]]
    : [[centre[0], centre[1] - half], [centre[0], centre[1] + half]];
}

/** Distance from a point to one slot centreline
 * segment. */
export function ventslotCentrelineDistanceMm(
  rec: Pick<VentSlotRecord, "orientation" | "slot_length_mm" | "slot_width_mm">,
  centre: [number, number],
  x: number,
  y: number,
): number {
  const [[ax, ay], [bx, by]] = ventslotEndCentresMm(rec, centre);
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0
    ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2))
    : 0;
  return Math.hypot(x - (ax + t * dx), y - (ay + t * dy));
}

/** True when (x,y) lies in a declared slot void:
 * exactly the capsules the passes cut. */
export function ventslotVoidContainsMm(
  rec: VentSlotRecord,
  x: number,
  y: number,
): boolean {
  return rec.centres_mm.some((c) =>
    ventslotCentrelineDistanceMm(rec, c, x, y) <=
      rec.slot_width_mm / 2 + 1e-9);
}

/** Distance from a point to the nearest slot capsule
 * (0 inside): neighbour/clamp clearance measure. */
export function ventslotCapsuleDistanceMm(
  rec: VentSlotRecord,
  x: number,
  y: number,
): number {
  return Math.min(...rec.centres_mm.map((c) =>
    Math.max(0,
      ventslotCentrelineDistanceMm(rec, c, x, y) -
        rec.slot_width_mm / 2)));
}

export function ventslotIsBottomEdge(
  rec: Pick<VentSlotRecord, "edge">,
): boolean {
  return rec.edge === "bottom";
}

/** Validate a stored vent slot record. Returns the
 * record or an error sentence naming the defect.
 * Consistency is exact: pitch/dev/alignment are the
 * measured centre geometry, dims sit in the vent
 * territory, land is pitch minus width, open area is
 * count times the capsule area, the recorded tool
 * fits the slot width, and airflow (when present) is
 * the measured open area against the recorded
 * requirement (no shortfall). */
export function validateVentSlotRecord(
  raw: unknown,
): { record: VentSlotRecord } | { error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { error: "no est.ventslot record" };
  }
  const r = raw as Record<string, unknown>;
  const centresRaw = r.centres_mm;
  if (!Array.isArray(centresRaw) || centresRaw.length < 3 ||
      !centresRaw.every(pt)) {
    return {
      error:
        "centres_mm is not >= 3 measured [x,y] slot centres — " +
        "the vent array pattern is part of the design",
    };
  }
  const centres = (centresRaw as [number, number][])
    .map(([x, y]): [number, number] => [x, y]);
  if (r.orientation !== "x" && r.orientation !== "y") {
    return {
      error:
        `orientation ${JSON.stringify(r.orientation)} is not a ` +
        `measured slot long axis ("x"/"y") — refusing to guess ` +
        `which way the slots run`,
    };
  }
  const orientation = r.orientation;
  for (const key of [
    "slot_length_mm", "slot_width_mm", "depth_mm", "pitch_mm",
    "pitch_dev_mm", "alignment_mm", "land_mm", "edge_land_mm",
    "slot_area_mm2", "open_area_mm2", "panel_area_mm2",
    "open_ratio", "tool_dia_mm",
  ] as const) {
    if (!finite(r[key])) return { error: `${key} is not a finite number` };
  }
  const length = r.slot_length_mm as number;
  const width = r.slot_width_mm as number;
  const depth = r.depth_mm as number;
  const pitch = r.pitch_mm as number;
  const pitchDev = r.pitch_dev_mm as number;
  const alignment = r.alignment_mm as number;
  const land = r.land_mm as number;
  const edgeLand = r.edge_land_mm as number;
  const slotArea = r.slot_area_mm2 as number;
  const openArea = r.open_area_mm2 as number;
  const panelArea = r.panel_area_mm2 as number;
  const openRatio = r.open_ratio as number;
  const toolDia = r.tool_dia_mm as number;
  if (!(width >= 4 && width <= 16) ||
      !(length >= 24 && length <= 140) ||
      length < 2 * width - VENTSLOT_MATCH_TOL_MM ||
      !(depth >= 6 && depth <= 40)) {
    return {
      error:
        `vent slot length ${length} mm / width ${width} mm / depth ` +
        `${depth} mm is outside the vent territory (length 24..140, ` +
        `width 4..16, length >= 2x width, depth 6..40) — that is ` +
        `a generic slot/pocket, not a vent array; re-plan from the STEP`,
    };
  }
  const measured = ventslotPatternMm(centres, orientation);
  if (Math.abs(pitch - measured.pitch_mm) > VENTSLOT_MATCH_TOL_MM ||
      Math.abs(pitchDev - measured.pitch_dev_mm) > VENTSLOT_MATCH_TOL_MM ||
      Math.abs(alignment - measured.alignment_mm) >
        VENTSLOT_MATCH_TOL_MM) {
    return {
      error:
        `pitch ${pitch} mm / pitch dev ${pitchDev} mm / alignment ` +
        `${alignment} mm is not the measured centre geometry ` +
        `(pitch ${measured.pitch_mm.toFixed(2)} mm, dev ` +
        `${measured.pitch_dev_mm.toFixed(2)} mm, alignment ` +
        `${measured.alignment_mm.toFixed(2)} mm) — refusing to ` +
        `fly a guessed vent array`,
    };
  }
  if (pitchDev > VENTSLOT_PATTERN_TOL_MM ||
      alignment > VENTSLOT_PATTERN_TOL_MM) {
    return {
      error:
        `vent array pitch dev ${pitchDev} mm / alignment ` +
        `${alignment} mm exceeds the ${VENTSLOT_PATTERN_TOL_MM} mm ` +
        `uniformity cap — ambiguous vent array, the lands/open ` +
        `area would not be as modeled; remodel the array uniform ` +
        `and aligned`,
    };
  }
  if (Math.abs(land - (pitch - width)) > VENTSLOT_MATCH_TOL_MM) {
    return {
      error:
        `land ${land} mm is not the measured pitch ${pitch} mm ` +
        `minus the slot width ${width} mm — inconsistent record, ` +
        `the land between slots would be guessed; re-plan from the STEP`,
    };
  }
  if (land < VENTSLOT_MIN_LAND_MM - VENTSLOT_MATCH_TOL_MM) {
    return {
      error:
        `land ${land} mm between adjacent slot walls is below ` +
        `the ${VENTSLOT_MIN_LAND_MM} mm minimum — merged slots, ` +
        `the lands between vents would not survive; remodel ` +
        `the pitch wider or the slots narrower`,
    };
  }
  if (edgeLand < VENTSLOT_MIN_LAND_MM - VENTSLOT_MATCH_TOL_MM) {
    return {
      error:
        `edge land ${edgeLand} mm from the slot wall to the ` +
        `profile edge is below the ${VENTSLOT_MIN_LAND_MM} mm ` +
        `minimum — the slot wall would break out of the part ` +
        `edge; remodel the array further from the edge`,
    };
  }
  const wantSlotArea = ventslotSlotAreaMm2(length, width);
  if (Math.abs(slotArea - wantSlotArea) > 0.5 ||
      Math.abs(openArea - centres.length * wantSlotArea) > 0.5) {
    return {
      error:
        `open area ${openArea} mm2 (slot area ${slotArea} mm2) is ` +
        `not ${centres.length} modeled capsules of ` +
        `${wantSlotArea.toFixed(2)} mm2 — inconsistent record, ` +
        `the airflow area would be guessed; re-plan from the STEP`,
    };
  }
  if (!(panelArea > 0) ||
      Math.abs(openRatio - openArea / panelArea) > 0.001) {
    return {
      error:
        `open ratio ${openRatio} is not the measured open area ` +
        `${openArea} mm2 over the panel area ${panelArea} mm2 — ` +
        `inconsistent record; re-plan from the STEP`,
    };
  }
  if (!(toolDia > 0) || toolDia > 1000) {
    return {
      error:
        `tool dia ${toolDia} mm is not a recorded tool — tool ` +
        `data is never invented`,
    };
  }
  if (toolDia > width + VENTSLOT_MATCH_TOL_MM ||
      toolDia < Math.max(2, width / 4) - VENTSLOT_MATCH_TOL_MM) {
    return {
      error:
        `tool dia ${toolDia} mm does not fit the measured slot ` +
        `width ${width} mm — tool mismatch, a wider tool would ` +
        `cut past the modeled walls and a much smaller tool ` +
        `cannot clear the slot; record an endmill no wider ` +
        `than the slot (no silent substitution is made)`,
    };
  }
  if (r.edge !== undefined && r.edge !== "bottom") {
    return {
      error:
        `edge ${JSON.stringify(r.edge)} is not a measured opening ` +
        `face (absent = top face, "bottom" = bottom face side-B) ` +
        `— refusing to guess which setup flies the vent array`,
    };
  }
  if (r.edge === "bottom" && !finite(r.opening_z_mm)) {
    return {
      error:
        "bottom vent slot record carries no measured opening_z_mm — " +
        "the face the depth measures from is part of the design",
    };
  }
  let airflow: VentslotAirflowRecord | undefined;
  if (r.airflow !== undefined) {
    const s = r.airflow as Record<string, unknown>;
    if (typeof s !== "object" || s === null ||
        !finite(s.required_open_area_mm2) || !finite(s.ratio) ||
        !finite(s.surplus_mm2)) {
      return {
        error:
          "airflow record is not a recorded requirement / ratio — " +
          "refusing to fly an airflow claim that is guessed",
      };
    }
    const required = s.required_open_area_mm2 as number;
    const ratio = s.ratio as number;
    const surplus = s.surplus_mm2 as number;
    if (!(required > 0) ||
        Math.abs(ratio - openArea / required) > 0.01 ||
        Math.abs(surplus - (openArea - required)) > 0.5) {
      return {
        error:
          `airflow ratio ${ratio} / surplus ${surplus} mm2 is not ` +
          `the measured open area ${openArea} mm2 against the ` +
          `recorded required open area ${required} mm2 — ` +
          `inconsistent record; re-plan from the STEP`,
      };
    }
    if (ratio < 1 - 0.001) {
      return {
        error:
          `airflow insufficient: measured open area ` +
          `${openArea.toFixed(2)} mm2 is below the recorded ` +
          `required open area ${required} mm2 (ratio ` +
          `${ratio.toFixed(3)}) — the panel would not breathe ` +
          `as required; remodel more/larger slots or record ` +
          `the true requirement`,
      };
    }
    airflow = {
      required_open_area_mm2: required,
      ratio,
      surplus_mm2: surplus,
    };
  }
  return {
    record: {
      centres_mm: centres,
      orientation,
      slot_length_mm: length,
      slot_width_mm: width,
      depth_mm: depth,
      pitch_mm: pitch,
      pitch_dev_mm: pitchDev,
      alignment_mm: alignment,
      land_mm: land,
      edge_land_mm: edgeLand,
      slot_area_mm2: slotArea,
      open_area_mm2: openArea,
      panel_area_mm2: panelArea,
      open_ratio: openRatio,
      tool_dia_mm: toolDia,
      tool_source: typeof r.tool_source === "string" ? r.tool_source : "",
      ...(r.edge === "bottom"
        ? { edge: "bottom" as const, opening_z_mm: r.opening_z_mm as number }
        : {}),
      ...(airflow ? { airflow } : {}),
    },
  };
}
