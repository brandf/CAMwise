// Modeled kerf-bend living hinge (v428kerfbend) —
// one definition of the measured record and its
// validation, consumed by the classifier, the planner,
// the generator, the side-B synthesis, and the sim
// alike. Never fork these rules: a record the
// classifier emits is exactly the record the generator
// flies and the sim declares, and a hostile record
// (pitch/land/span inconsistent with the measured
// centres and slot dims, skin not thickness minus
// depth, tool wider than the slot, bend clearance
// arithmetic wrong/insufficient/too tight) is no
// record everywhere — named, never guessed.
//
// Kerf geometry: a uniform pattern of >= 5 equal
// oblong blind slots (capsules: overall length
// 40..160 mm, width 3..10 mm, length >= 5x width) on
// a straight axis-aligned pitch line (pitch <= 16 mm),
// cut deep enough to leave a thin flexible skin
// (0.8..4 mm, depth >= 60% of thickness) so the panel
// bends along the pattern without severing. Distinct
// from a vent array (through slots, skin severed), a
// fold V-groove (single V) and a dado/plain pocket/
// slot (single/few/rectangular). Flown with a recorded
// endmill no wider than the slot (contour + centreline
// clearing, stepdown to the measured floor, skin
// preserved); bend clearance/strain measured only
// against recorded bend radius+angle, absent dims =
// named unmeasured. All dimensions measured from the
// solid or recorded tool/bend data — never invented.
// A bottom record (edge="bottom": slots open on the
// bottom face, skin on top) flies only in the side-B
// flip setup, mirrored through the flip datum.

/** Tool/record match tolerance (mm). */
export const KERFBEND_MATCH_TOL_MM = 0.05;
/** Minimum land between a flown slot wall and a
 * neighbour/profile edge (mm). */
export const KERFBEND_MIN_LAND_MM = 1.5;
/** Pitch uniformity / alignment cap (mm). */
export const KERFBEND_PATTERN_TOL_MM = 0.25;
/** Flexible skin bounds (mm). */
export const KERFBEND_MIN_SKIN_MM = 0.8;
export const KERFBEND_MAX_SKIN_MM = 4;
/** Outer-fibre strain cap for a recorded bend. */
export const KERFBEND_MAX_STRAIN = 0.08;

export interface KerfbendBendRecord {
  radius_mm: number;
  angle_deg: number;
  /** (radius + skin/2) * angle in radians. */
  neutral_arc_mm: number;
  /** Pattern span - neutral arc (>= 0: pattern long
   * enough for the recorded bend). */
  clearance_mm: number;
  /** (skin/2) / (radius + skin/2). */
  outer_strain_ratio: number;
}

/** The measured kerf pattern record on a KERFBEND
 * layer (est.kerfbend). Centres are slot centres in
 * the side-A part frame, ordered along the pitch
 * line; a bottom record mirrors with its layer into
 * the flipped frame. orientation is the slot long
 * axis (the hinge bend axis). */
export interface KerfBendRecord {
  centres_mm: [number, number][];
  orientation: "x" | "y";
  slot_length_mm: number;
  slot_width_mm: number;
  /** Blind slot depth from the opening face. */
  depth_mm: number;
  thickness_mm: number;
  /** Remaining flexible skin: thickness - depth. */
  skin_mm: number;
  /** Mean consecutive centre distance (measured). */
  pitch_mm: number;
  /** Max |gap - pitch| over consecutive centres. */
  pitch_dev_mm: number;
  /** Max centre deviation along the slot axis from
   * the first centre (pattern alignment). */
  alignment_mm: number;
  /** Land between adjacent slot walls: pitch - width
   * (>= min land, or the lands do not survive). */
  land_mm: number;
  /** Nearest slot wall to nearest profile edge. */
  edge_land_mm: number;
  /** Pattern extent across the pitch line:
   * (count - 1) * pitch + width. */
  pattern_span_mm: number;
  /** Recorded tool diameter (mm), <= slot width. */
  tool_dia_mm: number;
  tool_source: string;
  /** Opening face: absent = top face side A;
   * "bottom" flies only side B in a ready flip. */
  edge?: "bottom";
  /** Measured opening-face Z for a bottom record. */
  opening_z_mm?: number;
  bend?: KerfbendBendRecord;
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const pt = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every(finite);

/** Measured pitch geometry from ordered centres:
 * mean gap, max gap deviation, max alignment
 * deviation along the slot axis. */
export function kerfbendPatternMm(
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

/** Bend arithmetic from measured span/skin and the
 * recorded bend radius+angle. */
export function kerfbendBendMm(
  patternSpanMm: number,
  skinMm: number,
  radiusMm: number,
  angleDeg: number,
): KerfbendBendRecord {
  const neutral = (radiusMm + skinMm / 2) * angleDeg * Math.PI / 180;
  return {
    radius_mm: radiusMm,
    angle_deg: angleDeg,
    neutral_arc_mm: neutral,
    clearance_mm: patternSpanMm - neutral,
    outer_strain_ratio: (skinMm / 2) / (radiusMm + skinMm / 2),
  };
}

/** Stepdown levels for the blind depth: at most
 * one tool diameter per level. */
export function kerfbendStepdownLevels(
  rec: Pick<KerfBendRecord, "depth_mm" | "tool_dia_mm">,
): number {
  return Math.max(1, Math.ceil(rec.depth_mm / rec.tool_dia_mm - 1e-9));
}

/** End centres of one slot capsule. */
export function kerfbendEndCentresMm(
  rec: Pick<KerfBendRecord, "orientation" | "slot_length_mm" | "slot_width_mm">,
  centre: [number, number],
): [[number, number], [number, number]] {
  const half = (rec.slot_length_mm - rec.slot_width_mm) / 2;
  return rec.orientation === "x"
    ? [[centre[0] - half, centre[1]], [centre[0] + half, centre[1]]]
    : [[centre[0], centre[1] - half], [centre[0], centre[1] + half]];
}

/** Distance from a point to one slot centreline
 * segment. */
export function kerfbendCentrelineDistanceMm(
  rec: Pick<KerfBendRecord, "orientation" | "slot_length_mm" | "slot_width_mm">,
  centre: [number, number],
  x: number,
  y: number,
): number {
  const [[ax, ay], [bx, by]] = kerfbendEndCentresMm(rec, centre);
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
export function kerfbendVoidContainsMm(
  rec: KerfBendRecord,
  x: number,
  y: number,
): boolean {
  return rec.centres_mm.some((c) =>
    kerfbendCentrelineDistanceMm(rec, c, x, y) <=
      rec.slot_width_mm / 2 + 1e-9);
}

/** Distance from a point to the nearest slot capsule
 * (0 inside): neighbour/clamp clearance measure. */
export function kerfbendCapsuleDistanceMm(
  rec: KerfBendRecord,
  x: number,
  y: number,
): number {
  return Math.min(...rec.centres_mm.map((c) =>
    Math.max(0,
      kerfbendCentrelineDistanceMm(rec, c, x, y) -
        rec.slot_width_mm / 2)));
}

export function kerfbendIsBottomEdge(
  rec: Pick<KerfBendRecord, "edge">,
): boolean {
  return rec.edge === "bottom";
}

/** Validate a stored kerf bend record. Returns the
 * record or an error sentence naming the defect.
 * Consistency is exact: pitch/dev/alignment are the
 * measured centre geometry, dims sit in the kerf
 * territory, skin is thickness minus depth, land is
 * pitch minus width, pattern span is the pitch-line
 * extent, the recorded tool fits the slot width, and
 * bend (when present) is the measured span/skin
 * against the recorded radius+angle (sufficient
 * clearance, strain within cap). */
export function validateKerfBendRecord(
  raw: unknown,
): { record: KerfBendRecord } | { error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { error: "no est.kerfbend record" };
  }
  const r = raw as Record<string, unknown>;
  const centresRaw = r.centres_mm;
  if (!Array.isArray(centresRaw) || centresRaw.length < 5 ||
      !centresRaw.every(pt)) {
    return {
      error:
        "centres_mm is not >= 5 measured [x,y] slot centres — " +
        "the kerf pattern is part of the design",
    };
  }
  const centres = (centresRaw as [number, number][])
    .map(([x, y]): [number, number] => [x, y]);
  if (r.orientation !== "x" && r.orientation !== "y") {
    return {
      error:
        `orientation ${JSON.stringify(r.orientation)} is not a ` +
        `measured slot long axis ("x"/"y") — refusing to guess ` +
        `which way the hinge bends`,
    };
  }
  const orientation = r.orientation;
  for (const key of [
    "slot_length_mm", "slot_width_mm", "depth_mm", "thickness_mm",
    "skin_mm", "pitch_mm", "pitch_dev_mm", "alignment_mm",
    "land_mm", "edge_land_mm", "pattern_span_mm", "tool_dia_mm",
  ] as const) {
    if (!finite(r[key])) return { error: `${key} is not a finite number` };
  }
  const length = r.slot_length_mm as number;
  const width = r.slot_width_mm as number;
  const depth = r.depth_mm as number;
  const thickness = r.thickness_mm as number;
  const skin = r.skin_mm as number;
  const pitch = r.pitch_mm as number;
  const pitchDev = r.pitch_dev_mm as number;
  const alignment = r.alignment_mm as number;
  const land = r.land_mm as number;
  const edgeLand = r.edge_land_mm as number;
  const span = r.pattern_span_mm as number;
  const toolDia = r.tool_dia_mm as number;
  if (!(width >= 3 && width <= 10) ||
      !(length >= 40 && length <= 160) ||
      length < 5 * width - KERFBEND_MATCH_TOL_MM ||
      !(thickness >= 10 && thickness <= 40)) {
    return {
      error:
        `kerf slot length ${length} mm / width ${width} mm / ` +
        `thickness ${thickness} mm is outside the kerf-bend ` +
        `territory (length 40..160, width 3..10, length >= 5x ` +
        `width, thickness 10..40) — that is a generic ` +
        `slot/pocket, not a living hinge; re-plan from the STEP`,
    };
  }
  if (Math.abs(skin - (thickness - depth)) > KERFBEND_MATCH_TOL_MM) {
    return {
      error:
        `skin ${skin} mm is not the measured thickness ` +
        `${thickness} mm minus the slot depth ${depth} mm — ` +
        `inconsistent record, the remaining skin would be ` +
        `guessed; re-plan from the STEP`,
    };
  }
  if (skin < KERFBEND_MIN_SKIN_MM - KERFBEND_MATCH_TOL_MM ||
      skin > KERFBEND_MAX_SKIN_MM + KERFBEND_MATCH_TOL_MM ||
      depth < 0.6 * thickness - KERFBEND_MATCH_TOL_MM) {
    return {
      error:
        `skin ${skin} mm at depth ${depth} mm in thickness ` +
        `${thickness} mm is outside the flexible-skin territory ` +
        `(skin ${KERFBEND_MIN_SKIN_MM}..${KERFBEND_MAX_SKIN_MM} mm, ` +
        `depth >= 60% of thickness) — too thin severs, too ` +
        `thick will not bend; remodel the slot depth`,
    };
  }
  const measured = kerfbendPatternMm(centres, orientation);
  if (Math.abs(pitch - measured.pitch_mm) > KERFBEND_MATCH_TOL_MM ||
      Math.abs(pitchDev - measured.pitch_dev_mm) > KERFBEND_MATCH_TOL_MM ||
      Math.abs(alignment - measured.alignment_mm) >
        KERFBEND_MATCH_TOL_MM) {
    return {
      error:
        `pitch ${pitch} mm / pitch dev ${pitchDev} mm / alignment ` +
        `${alignment} mm is not the measured centre geometry ` +
        `(pitch ${measured.pitch_mm.toFixed(2)} mm, dev ` +
        `${measured.pitch_dev_mm.toFixed(2)} mm, alignment ` +
        `${measured.alignment_mm.toFixed(2)} mm) — refusing to ` +
        `fly a guessed kerf pattern`,
    };
  }
  if (pitch > 16 + KERFBEND_MATCH_TOL_MM ||
      pitchDev > KERFBEND_PATTERN_TOL_MM ||
      alignment > KERFBEND_PATTERN_TOL_MM) {
    return {
      error:
        `kerf pitch ${pitch} mm / pitch dev ${pitchDev} mm / ` +
        `alignment ${alignment} mm exceeds the kerf caps ` +
        `(pitch <= 16, dev/alignment <= ` +
        `${KERFBEND_PATTERN_TOL_MM} mm) — ambiguous kerf ` +
        `pattern, the hinge would not flex evenly; remodel ` +
        `the pattern uniform and aligned`,
    };
  }
  if (Math.abs(land - (pitch - width)) > KERFBEND_MATCH_TOL_MM) {
    return {
      error:
        `land ${land} mm is not the measured pitch ${pitch} mm ` +
        `minus the slot width ${width} mm — inconsistent record, ` +
        `the land between slots would be guessed; re-plan from the STEP`,
    };
  }
  if (land < KERFBEND_MIN_LAND_MM - KERFBEND_MATCH_TOL_MM) {
    return {
      error:
        `land ${land} mm between adjacent slot walls is below ` +
        `the ${KERFBEND_MIN_LAND_MM} mm minimum — merged slots, ` +
        `the lands between kerfs would not survive; remodel ` +
        `the pitch wider or the slots narrower`,
    };
  }
  if (edgeLand < KERFBEND_MIN_LAND_MM - KERFBEND_MATCH_TOL_MM) {
    return {
      error:
        `edge land ${edgeLand} mm from the slot wall to the ` +
        `profile edge is below the ${KERFBEND_MIN_LAND_MM} mm ` +
        `minimum — the slot wall would break out of the part ` +
        `edge; remodel the pattern further from the edge`,
    };
  }
  const wantSpan = (centres.length - 1) * pitch + width;
  if (Math.abs(span - wantSpan) > KERFBEND_MATCH_TOL_MM) {
    return {
      error:
        `pattern span ${span} mm is not the measured ` +
        `${centres.length} slots at pitch ${pitch} mm plus ` +
        `width ${width} mm (${wantSpan.toFixed(2)} mm) — ` +
        `inconsistent record, the bend extent would be ` +
        `guessed; re-plan from the STEP`,
    };
  }
  if (!(toolDia > 0) || toolDia > 1000) {
    return {
      error:
        `tool dia ${toolDia} mm is not a recorded tool — tool ` +
        `data is never invented`,
    };
  }
  if (toolDia > width + KERFBEND_MATCH_TOL_MM ||
      toolDia < Math.max(2, width / 4) - KERFBEND_MATCH_TOL_MM) {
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
        `— refusing to guess which setup flies the kerf pattern`,
    };
  }
  if (r.edge === "bottom" && !finite(r.opening_z_mm)) {
    return {
      error:
        "bottom kerf bend record carries no measured opening_z_mm — " +
        "the face the depth measures from is part of the design",
    };
  }
  let bend: KerfbendBendRecord | undefined;
  if (r.bend !== undefined) {
    const s = r.bend as Record<string, unknown>;
    if (typeof s !== "object" || s === null ||
        !finite(s.radius_mm) || !finite(s.angle_deg) ||
        !finite(s.neutral_arc_mm) || !finite(s.clearance_mm) ||
        !finite(s.outer_strain_ratio)) {
      return {
        error:
          "bend record is not a recorded radius/angle — " +
          "refusing to fly a bend claim that is guessed",
      };
    }
    const radius = s.radius_mm as number;
    const angle = s.angle_deg as number;
    if (!(radius > 0) || !(angle > 0 && angle <= 180)) {
      return {
        error:
          `bend radius ${radius} mm / angle ${angle} deg is not ` +
          `a recorded bend (radius > 0, angle 0..180) — bend ` +
          `data is never invented`,
      };
    }
    const want = kerfbendBendMm(span, skin, radius, angle);
    if (Math.abs((s.neutral_arc_mm as number) - want.neutral_arc_mm) > 0.05 ||
        Math.abs((s.clearance_mm as number) - want.clearance_mm) > 0.05 ||
        Math.abs((s.outer_strain_ratio as number) -
          want.outer_strain_ratio) > 0.001) {
      return {
        error:
          `bend clearance ${s.clearance_mm} mm / neutral arc ` +
          `${s.neutral_arc_mm} mm / strain ${s.outer_strain_ratio} ` +
          `is not the measured pattern span ${span} mm and skin ` +
          `${skin} mm against the recorded bend radius ${radius} ` +
          `mm angle ${angle} deg — inconsistent record; ` +
          `re-plan from the STEP`,
      };
    }
    if (want.clearance_mm < -KERFBEND_MATCH_TOL_MM) {
      return {
        error:
          `bend clearance insufficient: pattern span ${span} mm ` +
          `is below the neutral arc ${want.neutral_arc_mm.toFixed(2)} ` +
          `mm for the recorded bend radius ${radius} mm angle ` +
          `${angle} deg (clearance ${want.clearance_mm.toFixed(2)} ` +
          `mm) — the hinge pattern is too short for the bend; ` +
          `remodel more slots or record the true bend`,
      };
    }
    if (want.outer_strain_ratio > KERFBEND_MAX_STRAIN) {
      return {
        error:
          `bend too tight: outer strain ` +
          `${want.outer_strain_ratio.toFixed(4)} at skin ${skin} mm ` +
          `and recorded bend radius ${radius} mm exceeds the ` +
          `${KERFBEND_MAX_STRAIN} cap — the skin would crack; ` +
          `remodel a thinner skin or record a larger bend radius`,
      };
    }
    bend = {
      radius_mm: radius,
      angle_deg: angle,
      neutral_arc_mm: s.neutral_arc_mm as number,
      clearance_mm: s.clearance_mm as number,
      outer_strain_ratio: s.outer_strain_ratio as number,
    };
  }
  return {
    record: {
      centres_mm: centres,
      orientation,
      slot_length_mm: length,
      slot_width_mm: width,
      depth_mm: depth,
      thickness_mm: thickness,
      skin_mm: skin,
      pitch_mm: pitch,
      pitch_dev_mm: pitchDev,
      alignment_mm: alignment,
      land_mm: land,
      edge_land_mm: edgeLand,
      pattern_span_mm: span,
      tool_dia_mm: toolDia,
      tool_source: typeof r.tool_source === "string" ? r.tool_source : "",
      ...(r.edge === "bottom"
        ? { edge: "bottom" as const, opening_z_mm: r.opening_z_mm as number }
        : {}),
      ...(bend ? { bend } : {}),
    },
  };
}
