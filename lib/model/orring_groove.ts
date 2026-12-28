// Modeled O-ring groove (v428orringgroove) — one
// definition of the measured record and its
// validation, consumed by the classifier, the planner,
// the generator, the side-B synthesis, and the sim
// alike. Never fork these rules: a record the
// classifier emits is exactly the record the generator
// flies and the sim declares, and a hostile record
// (width inconsistent with the measured radii, tool
// wider than the groove, seat squeeze/clearance/
// stretch arithmetic wrong or unsealing) is no record
// everywhere — named, never guessed.
//
// O-ring geometry: a closed circular annular groove
// (concentric inner/outer full-height cylindrical
// walls, flat annular floor, island face at the
// opening plane) around a bore or on a face, seating
// a recorded O-ring. Distinct from a generic annular
// pocket, a counterbore (its inner wall continues
// below the floor to the bore — no island face), a
// plain bore/pocket and fluting (concave channel):
// groove width 2.5..14 mm, depth 1.2..9 mm, width at
// least 0.75x depth, inner radius >= 8 mm. Flown with
// a recorded endmill no wider than the groove width
// in concentric clearing rings (stepover <= 0.7 dia)
// before the profile; the bore stands as its measured
// artifact. Seal squeeze/clearance/stretch are
// measured only against recorded ring dims; absent
// ring = seat unmeasured, named, never guessed. All
// dimensions measured from the solid or recorded
// tool/ring data — never invented. A bottom record
// (edge="bottom") flies only in the side-B flip
// setup, mirrored through the flip datum; depth
// measures from the bottom face exactly as a top
// record measures from the top face.

/** Tool/record match tolerance (mm). */
export const ORRINGGROOVE_MATCH_TOL_MM = 0.05;
/** Minimum land between a flown groove wall and a
 * neighbour/profile edge/bore (mm). */
export const ORRINGGROOVE_MIN_LAND_MM = 1.5;
/** Clearing-ring stepover cap as a fraction of tool dia. */
export const ORRINGGROOVE_STEPOVER_FRAC = 0.7;

export interface OrringgrooveSeatRecord {
  ring_cross_section_mm: number;
  ring_inner_dia_mm: number;
  /** (cross-section - depth) / cross-section * 100
   * (5..40: the ring is squeezed, not crushed). */
  squeeze_pct: number;
  /** Groove width - cross-section (>= 0: room for the
   * squeezed ring to deform into). */
  width_clearance_mm: number;
  /** (groove mean dia - ring mean dia) / ring mean
   * dia * 100 (-2..8: the ring stays seated without
   * over-stretch). Ring mean dia = inner dia +
   * cross-section. */
  stretch_pct: number;
}

/** The measured O-ring groove record on an
 * ORRINGGROOVE layer (est.orringgroove). Centre is in
 * the side-A part frame; a bottom record mirrors with
 * its layer into the flipped frame. */
export interface OrringGrooveRecord {
  centre_mm: [number, number];
  inner_radius_mm: number;
  outer_radius_mm: number;
  /** (inner + outer) / 2. */
  mean_radius_mm: number;
  /** Outer - inner radius. */
  groove_width_mm: number;
  depth_mm: number;
  /** Annular floor area: pi*(outer^2 - inner^2). */
  floor_area_mm2: number;
  /** Outer wall to nearest profile edge (>= min land). */
  edge_land_mm: number;
  /** Concentric bore dia when a bore stands inside
   * the island; absent on a face groove. */
  bore_dia_mm?: number;
  /** Inner wall to bore wall (>= min land). */
  bore_land_mm?: number;
  /** Recorded endmill diameter (mm), <= groove width. */
  tool_dia_mm: number;
  tool_source: string;
  /** Opening face: absent = top face side A;
   * "bottom" flies only side B in a ready flip. */
  edge?: "bottom";
  /** Measured opening-face Z for a bottom record. */
  opening_z_mm?: number;
  seat?: OrringgrooveSeatRecord;
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const pt = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every(finite);

/** Concentric clearing-ring radii (tool centreline):
 * exact-width bit = one mean-radius ring; smaller bit
 * = rings from the inner contour (inner radius + tool
 * radius) to the outer contour (outer radius - tool
 * radius), stepover <= 0.7 dia. */
export function orringgrooveRingRadiiMm(
  rec: Pick<OrringGrooveRecord,
    "inner_radius_mm" | "outer_radius_mm" | "tool_dia_mm">,
): number[] {
  const lo = rec.inner_radius_mm + rec.tool_dia_mm / 2;
  const hi = rec.outer_radius_mm - rec.tool_dia_mm / 2;
  if (hi - lo <= ORRINGGROOVE_MATCH_TOL_MM) {
    return [(rec.inner_radius_mm + rec.outer_radius_mm) / 2];
  }
  const step = ORRINGGROOVE_STEPOVER_FRAC * rec.tool_dia_mm;
  const n = Math.max(2, Math.ceil((hi - lo) / step - 1e-9) + 1);
  return Array.from({ length: n }, (_, i) => lo + ((hi - lo) * i) / (n - 1));
}

/** Stepdown levels for the groove depth: at most one
 * tool diameter per level. */
export function orringgrooveStepdownLevels(
  rec: Pick<OrringGrooveRecord, "depth_mm" | "tool_dia_mm">,
): number {
  return Math.max(1, Math.ceil(rec.depth_mm / rec.tool_dia_mm - 1e-9));
}

/** True when (x,y) lies in the declared groove void:
 * exactly the annulus the rings cut. */
export function orringgrooveVoidContainsMm(
  rec: OrringGrooveRecord,
  x: number,
  y: number,
): boolean {
  const d = Math.hypot(x - rec.centre_mm[0], y - rec.centre_mm[1]);
  return d >= rec.inner_radius_mm - 1e-9 &&
    d <= rec.outer_radius_mm + 1e-9;
}

/** Distance from a point to the groove annulus
 * (0 inside): neighbour/clamp clearance measure. */
export function orringgrooveAnnulusDistanceMm(
  rec: OrringGrooveRecord,
  x: number,
  y: number,
): number {
  const d = Math.hypot(x - rec.centre_mm[0], y - rec.centre_mm[1]);
  if (d < rec.inner_radius_mm) return rec.inner_radius_mm - d;
  if (d > rec.outer_radius_mm) return d - rec.outer_radius_mm;
  return 0;
}

export function orringgrooveIsBottomEdge(
  rec: Pick<OrringGrooveRecord, "edge">,
): boolean {
  return rec.edge === "bottom";
}

/** Validate a stored O-ring groove record. Returns
 * the record or an error sentence naming the defect.
 * Consistency is exact: width/mean/floor area are the
 * measured radii, dims sit in the O-ring territory,
 * lands clear the minimum, the recorded endmill fits
 * the groove width, and seat squeeze/clearance/
 * stretch (when present) are the measured groove dims
 * against the recorded ring dims (squeezed not
 * crushed, width room to deform, no over-stretch). */
export function validateOrringGrooveRecord(
  raw: unknown,
): { record: OrringGrooveRecord } | { error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { error: "no est.orringgroove record" };
  }
  const r = raw as Record<string, unknown>;
  if (!pt(r.centre_mm)) {
    return {
      error:
        "centre_mm is not a measured [x,y] groove centre — " +
        "the O-ring groove position is part of the design",
    };
  }
  for (const key of [
    "inner_radius_mm", "outer_radius_mm", "mean_radius_mm",
    "groove_width_mm", "depth_mm", "floor_area_mm2",
    "edge_land_mm", "tool_dia_mm",
  ] as const) {
    if (!finite(r[key])) return { error: `${key} is not a finite number` };
  }
  const inner = r.inner_radius_mm as number;
  const outer = r.outer_radius_mm as number;
  const mean = r.mean_radius_mm as number;
  const width = r.groove_width_mm as number;
  const depth = r.depth_mm as number;
  const floorArea = r.floor_area_mm2 as number;
  const edgeLand = r.edge_land_mm as number;
  const toolDia = r.tool_dia_mm as number;
  const [cx, cy] = r.centre_mm;
  if (Math.abs(width - (outer - inner)) > ORRINGGROOVE_MATCH_TOL_MM ||
      Math.abs(mean - (inner + outer) / 2) > ORRINGGROOVE_MATCH_TOL_MM) {
    return {
      error:
        `groove width ${width} mm / mean radius ${mean} mm is not ` +
        `the measured inner radius ${inner} mm / outer radius ` +
        `${outer} mm — inconsistent record, the seal seat would ` +
        `be guessed; re-plan from the STEP`,
    };
  }
  if (!(width >= 2.5 && width <= 14) ||
      !(depth >= 1.2 && depth <= 9) ||
      width < 0.75 * depth - ORRINGGROOVE_MATCH_TOL_MM ||
      !(inner >= 8) || !(outer <= 100)) {
    return {
      error:
        `O-ring groove width ${width} mm / depth ${depth} mm / ` +
        `inner radius ${inner} mm / outer radius ${outer} mm is ` +
        `outside the O-ring groove territory (width 2.5..14, ` +
        `depth 1.2..9, width >= 0.75x depth, inner radius >= 8, ` +
        `outer radius <= 100) — that is a generic annular pocket ` +
        `or counterbore, not a seal groove; re-plan from the STEP`,
    };
  }
  const wantArea = Math.PI * (outer ** 2 - inner ** 2);
  if (Math.abs(floorArea - wantArea) > 0.5) {
    return {
      error:
        `floor area ${floorArea} mm2 is not the measured annulus ` +
        `area ${wantArea.toFixed(2)} mm2 — inconsistent record; ` +
        `re-plan from the STEP`,
    };
  }
  if (edgeLand < ORRINGGROOVE_MIN_LAND_MM - ORRINGGROOVE_MATCH_TOL_MM) {
    return {
      error:
        `edge land ${edgeLand} mm from the groove outer wall to ` +
        `the profile edge is below the ${ORRINGGROOVE_MIN_LAND_MM} ` +
        `mm minimum — the groove wall would break out of the ` +
        `part edge; remodel the groove further from the edge`,
    };
  }
  let boreDia: number | undefined;
  let boreLand: number | undefined;
  if (r.bore_dia_mm !== undefined || r.bore_land_mm !== undefined) {
    if (!finite(r.bore_dia_mm) || !finite(r.bore_land_mm)) {
      return {
        error:
          "bore_dia_mm/bore_land_mm is not a measured bore — " +
          "the bore inside the groove island is part of the design",
      };
    }
    boreDia = r.bore_dia_mm as number;
    boreLand = r.bore_land_mm as number;
    if (Math.abs(boreLand - (inner - boreDia / 2)) >
        ORRINGGROOVE_MATCH_TOL_MM) {
      return {
        error:
          `bore land ${boreLand} mm is not the measured inner ` +
          `radius ${inner} mm minus the bore radius ` +
          `${(boreDia / 2).toFixed(2)} mm — inconsistent record; ` +
          `re-plan from the STEP`,
      };
    }
    if (boreLand < ORRINGGROOVE_MIN_LAND_MM - ORRINGGROOVE_MATCH_TOL_MM) {
      return {
        error:
          `bore land ${boreLand} mm from the groove inner wall ` +
          `to the bore wall is below the ` +
          `${ORRINGGROOVE_MIN_LAND_MM} mm minimum — the seal ` +
          `land between groove and bore would not survive; ` +
          `remodel the groove further from the bore`,
      };
    }
  }
  if (!(toolDia > 0) || toolDia > 1000) {
    return {
      error:
        `tool dia ${toolDia} mm is not a recorded endmill — tool ` +
        `data is never invented`,
    };
  }
  if (toolDia > width + ORRINGGROOVE_MATCH_TOL_MM ||
      toolDia < Math.max(1.5, width / 4) - ORRINGGROOVE_MATCH_TOL_MM) {
    return {
      error:
        `tool dia ${toolDia} mm does not fit the measured groove ` +
        `width ${width} mm — tool mismatch, a wider tool would ` +
        `cut past the modeled groove walls and a much smaller ` +
        `tool cannot clear the groove; record an endmill no ` +
        `wider than the groove width (no silent substitution ` +
        `is made)`,
    };
  }
  if (r.edge !== undefined && r.edge !== "bottom") {
    return {
      error:
        `edge ${JSON.stringify(r.edge)} is not a measured opening ` +
        `face (absent = top face, "bottom" = bottom face side-B) ` +
        `— refusing to guess which setup flies the O-ring groove`,
    };
  }
  if (r.edge === "bottom" && !finite(r.opening_z_mm)) {
    return {
      error:
        "bottom O-ring groove record carries no measured " +
        "opening_z_mm — the face the depth measures from is " +
        "part of the design",
    };
  }
  let seat: OrringgrooveSeatRecord | undefined;
  if (r.seat !== undefined) {
    const s = r.seat as Record<string, unknown>;
    if (typeof s !== "object" || s === null ||
        !finite(s.ring_cross_section_mm) ||
        !finite(s.ring_inner_dia_mm) ||
        !finite(s.squeeze_pct) || !finite(s.width_clearance_mm) ||
        !finite(s.stretch_pct)) {
      return {
        error:
          "seat record is not recorded ring dims / squeeze — " +
          "refusing to fly a seal seat that is guessed",
      };
    }
    const cs = s.ring_cross_section_mm as number;
    const ringId = s.ring_inner_dia_mm as number;
    const squeeze = s.squeeze_pct as number;
    const widthClear = s.width_clearance_mm as number;
    const stretch = s.stretch_pct as number;
    if (!(cs > 0) || !(ringId > 0)) {
      return {
        error:
          `recorded ring cross-section ${cs} mm / inner dia ` +
          `${ringId} mm is not a recorded O-ring — ring data ` +
          `is never invented`,
      };
    }
    const wantSqueeze = ((cs - depth) / cs) * 100;
    const wantStretch =
      ((2 * mean - (ringId + cs)) / (ringId + cs)) * 100;
    if (Math.abs(squeeze - wantSqueeze) > 0.1 ||
        Math.abs(widthClear - (width - cs)) >
          ORRINGGROOVE_MATCH_TOL_MM ||
        Math.abs(stretch - wantStretch) > 0.1) {
      return {
        error:
          `seat squeeze ${squeeze}% / width clearance ` +
          `${widthClear} mm / stretch ${stretch}% is not the ` +
          `measured groove (width ${width} mm depth ${depth} mm ` +
          `mean dia ${(2 * mean).toFixed(2)} mm) against the ` +
          `recorded ring (cross-section ${cs} mm inner dia ` +
          `${ringId} mm: squeeze ${wantSqueeze.toFixed(2)}% ` +
          `width clearance ${(width - cs).toFixed(2)} mm stretch ` +
          `${wantStretch.toFixed(2)}%) — inconsistent record; ` +
          `re-plan from the STEP`,
      };
    }
    if (squeeze < 5 - 0.1) {
      return {
        error:
          `seat squeeze ${squeeze.toFixed(2)}% is below the 5% ` +
          `minimum — no squeeze, the recorded ring ` +
          `(cross-section ${cs} mm) sits below the opening face ` +
          `in a groove ${depth} mm deep and would not seal; ` +
          `remodel the groove shallower or record the true ring`,
      };
    }
    if (squeeze > 40 + 0.1) {
      return {
        error:
          `seat squeeze ${squeeze.toFixed(2)}% exceeds the 40% ` +
          `maximum — the recorded ring (cross-section ${cs} mm) ` +
          `would be crushed in a groove ${depth} mm deep; ` +
          `remodel the groove deeper or record the true ring`,
      };
    }
    if (widthClear < -ORRINGGROOVE_MATCH_TOL_MM) {
      return {
        error:
          `seat width interference: groove width ${width} mm is ` +
          `narrower than the recorded ring cross-section ${cs} ` +
          `mm (width clearance ${widthClear.toFixed(2)} mm) — ` +
          `the squeezed ring has no room to deform and would ` +
          `not seat; remodel the groove wider or record the ` +
          `true ring`,
      };
    }
    if (stretch < -2 - 0.1 || stretch > 8 + 0.1) {
      return {
        error:
          `seat stretch ${stretch.toFixed(2)}% is outside ` +
          `-2..8% — the recorded ring (inner dia ${ringId} mm) ` +
          `${stretch > 8 ? "would be over-stretched" : "would not stay seated"} ` +
          `on the measured groove mean dia ${(2 * mean).toFixed(2)} ` +
          `mm; remodel the groove or record the true ring`,
      };
    }
    seat = {
      ring_cross_section_mm: cs,
      ring_inner_dia_mm: ringId,
      squeeze_pct: squeeze,
      width_clearance_mm: widthClear,
      stretch_pct: stretch,
    };
  }
  return {
    record: {
      centre_mm: [cx, cy],
      inner_radius_mm: inner,
      outer_radius_mm: outer,
      mean_radius_mm: mean,
      groove_width_mm: width,
      depth_mm: depth,
      floor_area_mm2: floorArea,
      edge_land_mm: edgeLand,
      ...(boreDia !== undefined
        ? { bore_dia_mm: boreDia, bore_land_mm: boreLand }
        : {}),
      tool_dia_mm: toolDia,
      tool_source: typeof r.tool_source === "string" ? r.tool_source : "",
      ...(r.edge === "bottom"
        ? { edge: "bottom" as const, opening_z_mm: r.opening_z_mm as number }
        : {}),
      ...(seat ? { seat } : {}),
    },
  };
}
