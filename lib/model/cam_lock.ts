// Modeled cam-lock housing (v428camlock): measured
// record + validation shared by classifier, planner,
// generator, side-B synthesis and sim. Hostile record
// (tool wider than housing, bolt offset inconsistent,
// edge land inconsistent, seat arithmetic wrong or
// interfering/bottoming) is no record everywhere.
// Housing dia 12..20 depth 8..16 depth>=0.5dia blind
// flat floor full-height wall + exactly one blind
// bolt hole dia 4..9 depth 5..16 offset 10..30 nearer
// the profile edge than the housing. Distinct from
// hinge cup (dia24..42 shallow + two pilots), plain
// pocket/bore, mortise/biscuit, dado. Recorded
// endmill <= housing: exact-dia plunge or contour +
// concentric rings stepover<=0.7dia; bolt flies as
// measured drill. Seat measured only vs recorded cam
// dims else named unmeasured. Bottom flies side-B
// only mirrored.
export const CAMLOCK_MATCH_TOL_MM = 0.05;
export const CAMLOCK_MIN_LAND_MM = 1.5;
export const CAMLOCK_STEPOVER_FRAC = 0.7;

export interface CamlockSeatRecord {
  cam_dia_mm: number;
  cam_depth_mm: number;
  cam_bolt_dia_mm: number;
  dia_clearance_mm: number;
  depth_clearance_mm: number;
  bolt_dia_diff_mm: number;
}

export interface CamLockRecord {
  centre_mm: [number, number];
  housing_dia_mm: number;
  depth_mm: number;
  edge_distance_mm: number;
  edge_land_mm: number;
  bolt_centre_mm: [number, number];
  bolt_dia_mm: number;
  bolt_depth_mm: number;
  bolt_offset_mm: number;
  bolt_edge_distance_mm: number;
  bolt_edge_land_mm: number;
  tool_dia_mm: number;
  tool_source: string;
  edge?: "bottom";
  opening_z_mm?: number;
  seat?: CamlockSeatRecord;
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const pt = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every(finite);

export function camlockRingRadiiMm(
  rec: Pick<CamLockRecord, "housing_dia_mm" | "tool_dia_mm">,
): number[] {
  const outer = (rec.housing_dia_mm - rec.tool_dia_mm) / 2;
  if (outer <= CAMLOCK_MATCH_TOL_MM) return [0];
  const step = CAMLOCK_STEPOVER_FRAC * rec.tool_dia_mm;
  const radii: number[] = [];
  for (let r = outer; r > rec.tool_dia_mm / 2; r -= step) radii.push(r);
  const last = radii[radii.length - 1]!;
  const inner = Math.max(0, last - step);
  if (inner < last - 1e-9) radii.push(inner);
  return radii;
}

export function camlockStepdownLevels(
  rec: Pick<CamLockRecord, "depth_mm" | "tool_dia_mm">,
): number {
  return Math.max(1, Math.ceil(rec.depth_mm / rec.tool_dia_mm - 1e-9));
}

export function camlockVoidContainsMm(
  rec: CamLockRecord, x: number, y: number,
): boolean {
  return Math.hypot(x - rec.centre_mm[0], y - rec.centre_mm[1]) <=
    rec.housing_dia_mm / 2 + 1e-9;
}

export function camlockDiscDistanceMm(
  rec: CamLockRecord, x: number, y: number,
): number {
  return Math.max(0,
    Math.hypot(x - rec.centre_mm[0], y - rec.centre_mm[1]) -
      rec.housing_dia_mm / 2);
}

export function camlockIsBottomEdge(
  rec: Pick<CamLockRecord, "edge">,
): boolean {
  return rec.edge === "bottom";
}

export function validateCamLockRecord(
  raw: unknown,
): { record: CamLockRecord } | { error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { error: "no est.camlock record" };
  }
  const r = raw as Record<string, unknown>;
  if (!pt(r.centre_mm)) {
    return { error: "centre_mm is not a measured [x,y] housing centre — the cam-lock position is part of the design" };
  }
  if (!pt(r.bolt_centre_mm)) {
    return { error: "bolt_centre_mm is not a measured [x,y] bolt centre — the bolt alignment is part of the design" };
  }
  for (const key of [
    "housing_dia_mm", "depth_mm", "edge_distance_mm", "edge_land_mm",
    "bolt_dia_mm", "bolt_depth_mm", "bolt_offset_mm",
    "bolt_edge_distance_mm", "bolt_edge_land_mm", "tool_dia_mm",
  ] as const) {
    if (!finite(r[key])) return { error: `${key} is not a finite number` };
  }
  const dia = r.housing_dia_mm as number;
  const depth = r.depth_mm as number;
  const edgeDist = r.edge_distance_mm as number;
  const edgeLand = r.edge_land_mm as number;
  const boltDia = r.bolt_dia_mm as number;
  const boltDepth = r.bolt_depth_mm as number;
  const boltOffset = r.bolt_offset_mm as number;
  const boltEdgeDist = r.bolt_edge_distance_mm as number;
  const boltEdgeLand = r.bolt_edge_land_mm as number;
  const toolDia = r.tool_dia_mm as number;
  const [cx, cy] = r.centre_mm;
  const [bx, by] = r.bolt_centre_mm;
  if (!(dia >= 12 && dia <= 20) || !(depth >= 8 && depth <= 16) ||
      depth < 0.5 * dia) {
    return { error: `cam-lock housing dia ${dia} mm / depth ${depth} mm is outside the cam-lock territory (dia 12..20, depth 8..16 and at least 0.5x dia) — that is a plain pocket, bore or hinge cup, not a cam lock; re-plan from the STEP` };
  }
  const measuredOffset = Math.hypot(bx - cx, by - cy);
  if (Math.abs(boltOffset - measuredOffset) > CAMLOCK_MATCH_TOL_MM) {
    return { error: `bolt offset ${boltOffset} mm is not the measured bolt-centre distance ${measuredOffset.toFixed(2)} mm — refusing to fly a guessed bolt alignment` };
  }
  if (!(boltOffset >= 10 && boltOffset <= 30) ||
      !(boltDia >= 4 && boltDia <= 9) ||
      !(boltDepth >= 5 && boltDepth <= 16)) {
    return { error: `bolt pattern offset ${boltOffset} mm / dia ${boltDia} mm / depth ${boltDepth} mm is outside the cam-lock bolt pattern (offset 10..30, dia 4..9, depth 5..16) — not a cam-lock pattern; re-plan from the STEP` };
  }
  const boltLand = measuredOffset - dia / 2 - boltDia / 2;
  if (boltLand < CAMLOCK_MIN_LAND_MM - CAMLOCK_MATCH_TOL_MM) {
    return { error: `bolt at (${bx},${by}) land to the housing wall is ${boltLand.toFixed(2)} mm, below the ${CAMLOCK_MIN_LAND_MM} mm minimum — the bolt would break into the housing; remodel the pattern with measured land` };
  }
  if (Math.abs(edgeLand - (edgeDist - dia / 2)) > CAMLOCK_MATCH_TOL_MM) {
    return { error: `edge land ${edgeLand} mm is not the measured edge distance ${edgeDist} mm minus the housing radius ${(dia / 2).toFixed(2)} mm — inconsistent record, the panel-edge position would be guessed; re-plan from the STEP` };
  }
  if (edgeLand < CAMLOCK_MIN_LAND_MM - CAMLOCK_MATCH_TOL_MM) {
    return { error: `edge land ${edgeLand} mm from the housing wall to the profile edge is below the ${CAMLOCK_MIN_LAND_MM} mm minimum — the housing wall would break out of the part edge; remodel the housing further from the edge` };
  }
  if (Math.abs(boltEdgeLand - (boltEdgeDist - boltDia / 2)) > CAMLOCK_MATCH_TOL_MM) {
    return { error: `bolt edge land ${boltEdgeLand} mm is not the measured bolt edge distance ${boltEdgeDist} mm minus the bolt radius ${(boltDia / 2).toFixed(2)} mm — inconsistent record; re-plan from the STEP` };
  }
  if (boltEdgeLand < CAMLOCK_MIN_LAND_MM - CAMLOCK_MATCH_TOL_MM) {
    return { error: `bolt edge land ${boltEdgeLand} mm from the bolt wall to the profile edge is below the ${CAMLOCK_MIN_LAND_MM} mm minimum — the bolt would break out of the part edge; remodel the bolt further from the edge` };
  }
  if (!(boltEdgeDist < edgeDist - CAMLOCK_MATCH_TOL_MM)) {
    return { error: `bolt edge distance ${boltEdgeDist} mm is not nearer the profile edge than the housing edge distance ${edgeDist} mm — the bolt does not run toward the edge, so this is not a cam-lock pattern; remodel the bolt toward the edge` };
  }
  if (!(toolDia > 0) || toolDia > 1000) {
    return { error: `tool dia ${toolDia} mm is not a recorded endmill — tool data is never invented` };
  }
  if (toolDia > dia + CAMLOCK_MATCH_TOL_MM) {
    return { error: `tool dia ${toolDia} mm is wider than the measured housing dia ${dia} mm — tool mismatch, the bit would cut past the modeled housing wall; record an endmill no wider than the housing or remodel the housing` };
  }
  if (r.edge !== undefined && r.edge !== "bottom") {
    return { error: `edge ${JSON.stringify(r.edge)} is not a measured opening face (absent = top face, "bottom" = bottom face side-B) — refusing to guess which setup flies the cam lock` };
  }
  if (r.edge === "bottom" && !finite(r.opening_z_mm)) {
    return { error: "bottom cam-lock record carries no measured opening_z_mm — the face the depths measure from is part of the design" };
  }
  let seat: CamlockSeatRecord | undefined;
  if (r.seat !== undefined) {
    const s = r.seat as Record<string, unknown>;
    if (typeof s !== "object" || s === null ||
        !finite(s.cam_dia_mm) || !finite(s.cam_depth_mm) ||
        !finite(s.cam_bolt_dia_mm) ||
        !finite(s.dia_clearance_mm) || !finite(s.depth_clearance_mm) ||
        !finite(s.bolt_dia_diff_mm)) {
      return { error: "seat record is not measured cam dims / clearances — refusing to fly a cam seat that is guessed" };
    }
    const checks: [string, number, number][] = [
      ["dia", s.dia_clearance_mm as number, dia - (s.cam_dia_mm as number)],
      ["depth", s.depth_clearance_mm as number, depth - (s.cam_depth_mm as number)],
      ["bolt dia", s.bolt_dia_diff_mm as number,
        Math.abs(boltDia - (s.cam_bolt_dia_mm as number))],
    ];
    for (const [label, clearance, want] of checks) {
      if (Math.abs(clearance - want) > CAMLOCK_MATCH_TOL_MM) {
        return { error: `seat ${label} clearance ${clearance} mm is not the measured housing dim against the recorded cam dim (${want.toFixed(2)} mm) — inconsistent record; re-plan from the STEP` };
      }
    }
    const diaClear = s.dia_clearance_mm as number;
    const depthClear = s.depth_clearance_mm as number;
    if (diaClear < -CAMLOCK_MATCH_TOL_MM ||
        depthClear < -CAMLOCK_MATCH_TOL_MM) {
      return { error: `seat interference${depthClear < -CAMLOCK_MATCH_TOL_MM ? "/bottoming" : ""}: cam dia clearance ${diaClear.toFixed(2)} mm depth clearance ${depthClear.toFixed(2)} mm — the cam does not seat in the measured housing; remodel the housing larger/deeper or record the true cam so it seats flush with measured clearance` };
    }
    if (diaClear > 2 + CAMLOCK_MATCH_TOL_MM ||
        depthClear > 2 + CAMLOCK_MATCH_TOL_MM) {
      return { error: `seat sloppy/recessed: cam dia clearance ${diaClear.toFixed(2)} mm depth clearance ${depthClear.toFixed(2)} mm — the cam would not seat flush in the measured housing; remodel the housing to the recorded cam or record the true cam` };
    }
    if ((s.bolt_dia_diff_mm as number) > 0.5 + CAMLOCK_MATCH_TOL_MM) {
      return { error: `bolt mismatch: bolt dia diff ${(s.bolt_dia_diff_mm as number).toFixed(2)} mm against the recorded cam bolt — the bolt would not pull the cam tight; remodel the bolt hole or record the true cam` };
    }
    seat = {
      cam_dia_mm: s.cam_dia_mm as number,
      cam_depth_mm: s.cam_depth_mm as number,
      cam_bolt_dia_mm: s.cam_bolt_dia_mm as number,
      dia_clearance_mm: diaClear,
      depth_clearance_mm: depthClear,
      bolt_dia_diff_mm: s.bolt_dia_diff_mm as number,
    };
  }
  return {
    record: {
      centre_mm: [cx, cy],
      housing_dia_mm: dia,
      depth_mm: depth,
      edge_distance_mm: edgeDist,
      edge_land_mm: edgeLand,
      bolt_centre_mm: [bx, by],
      bolt_dia_mm: boltDia,
      bolt_depth_mm: boltDepth,
      bolt_offset_mm: boltOffset,
      bolt_edge_distance_mm: boltEdgeDist,
      bolt_edge_land_mm: boltEdgeLand,
      tool_dia_mm: toolDia,
      tool_source: typeof r.tool_source === "string" ? r.tool_source : "",
      ...(r.edge === "bottom"
        ? { edge: "bottom" as const, opening_z_mm: r.opening_z_mm as number }
        : {}),
      ...(seat ? { seat } : {}),
    },
  };
}
