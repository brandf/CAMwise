// Modeled pocket-screw slot (v428pocketscrew) — one
// definition of the measured record and its validation,
// consumed by the classifier, the planner, the
// generator, the side-B synthesis, and the sim alike.
// Never fork these rules: a record the classifier
// emits is exactly the record the generator flies and
// the sim declares, and a hostile record (tool wider
// than the pilot slot, angle inconsistent with the
// measured seat/exit, corner radius not the tool
// radius, screw clearance arithmetic wrong or
// interfering) is no record everywhere — named, never
// guessed.
//
// Pocket-screw geometry: the open stepped form a
// router actually cuts — a rectangular head pocket
// (screw-head clearance, flat seat floor) abutting a
// narrower, deeper rectangular pilot slot that exits
// a profile edge face. The implied screw axis runs
// from the seat step centre down the pilot floor to
// the exit point on the edge face; its angle below
// the opening face is atan((pilot_depth-head_depth) /
// pilot_length), measured, never assumed. Distinct
// from a countersink (vertical cone over a hole),
// thread milling (vertical tapped hole), a biscuit
// slot (closed shallow wide slot), a mortise (closed
// deep socket), a dado (groove across a face) and a
// plain pocket/counterbore (no stepped pilot exiting
// an edge): head length 18..45, head width 9..18,
// head depth 2.5..9, pilot length 12..45, pilot
// width 3.5..9 and at least 2.5 narrower than the
// head, pilot depth head+2.5.. and blind (floor
// stands), angle 6..30 deg. A CLOSED angled tunnel
// (coaxial head/pilot cylinders under a roof) is not
// this record and not flyable on a 3-axis vertical
// spindle preserving its surfaces — the classifier
// names it pocketscrew_not_flown instead. Flown with
// a recorded endmill no wider than the pilot slot:
// head contour + longitudinal passes, then pilot
// passes to the exit edge (stepover <= 0.7 dia).
// Sharp corners leave the tool-radius fillet
// (corner_radius_mm, named). Screw clearance is
// measured only against recorded screw dims (head
// dia/height, shank dia, length) and, where the job
// carries exactly-one mating part, penetration vs
// that part's measured thickness; absent mating =
// clearance unmeasured, named, never guessed. All
// dimensions measured from the solid or recorded
// tool/screw data — never invented. A bottom record
// (edge="bottom") flies only in the side-B flip
// setup, mirrored through the flip datum; depths
// measure from the bottom face exactly as a top
// record measures from the top face.

/** Tool/screw match tolerance (mm). */
export const POCKETSCREW_MATCH_TOL_MM = 0.05;
/** Minimum land between a flown pocket-screw wall and
 * a neighbour/profile edge (mm), exit edge excepted. */
export const POCKETSCREW_MIN_LAND_MM = 1.5;
/** Multi-pass stepover cap as a fraction of tool dia. */
export const POCKETSCREW_STEPOVER_FRAC = 0.7;

export interface PocketScrewMatingRecord {
  screw_head_dia_mm: number;
  screw_head_height_mm: number;
  screw_shank_dia_mm: number;
  screw_length_mm: number;
  /** Head width - screw head dia (> 0). */
  head_clearance_mm: number;
  /** Head depth - screw head height (> 0): the head
   * seats below the opening face on the seat floor. */
  seat_clearance_mm: number;
  /** Pilot width - screw shank dia (> 0). */
  shank_clearance_mm: number;
  /** Screw length - seat-to-exit axis length (> 0):
   * how far the screw reaches past the exit point
   * into the mating part, along the screw axis. */
  penetration_mm: number;
  /** Exactly-one mating part thickness (mm), measured
   * in classifySolids; absent = penetration into the
   * mating part unmeasured (named, never guessed). */
  mating_thickness_mm?: number;
  /** Mating thickness along the screw axis minus
   * penetration: stock left before poke-through.
   * Negative = the recorded screw pokes through the
   * exactly-one mating part (named in the flag). */
  mating_remaining_mm?: number;
  source: "recorded";
}

/** The measured pocket-screw record on a POCKETSCREW
 * layer (est.pocketscrew). Entry is the head-pocket
 * centre, seat the step centre where head pocket
 * meets pilot slot, exit the point where the pilot
 * slot leaves the profile edge — all in the side-A
 * part frame; a bottom record mirrors with its layer
 * into the flipped frame. */
export interface PocketScrewRecord {
  entry_mm: [number, number];
  seat_mm: [number, number];
  exit_mm: [number, number];
  head_length_mm: number;
  head_width_mm: number;
  head_depth_mm: number;
  pilot_length_mm: number;
  pilot_width_mm: number;
  pilot_depth_mm: number;
  /** Implied screw angle below the opening face:
   * atan((pilot_depth-head_depth)/pilot_length). */
  angle_deg: number;
  /** Recorded endmill diameter (mm), <= pilot width. */
  tool_dia_mm: number;
  tool_source: string;
  /** Corner fillet the round bit leaves: tool radius. */
  corner_radius_mm: number;
  /** Opening face: absent = top face side A;
   * "bottom" flies only side B in a ready flip. */
  edge?: "bottom";
  /** Measured opening-face Z for a bottom record. */
  opening_z_mm?: number;
  mating?: PocketScrewMatingRecord;
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const pt = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every(finite);

/** Screw angle from the measured step: the axis drops
 * pilot_depth-head_depth over pilot_length. */
export function pocketScrewAngleDeg(
  rec: Pick<PocketScrewRecord,
    "head_depth_mm" | "pilot_depth_mm" | "pilot_length_mm">,
): number {
  return (Math.atan2(
    rec.pilot_depth_mm - rec.head_depth_mm,
    rec.pilot_length_mm,
  ) * 180) / Math.PI;
}

/** Seat-to-exit axis length (mm). */
export function pocketScrewAxisLengthMm(
  rec: Pick<PocketScrewRecord,
    "head_depth_mm" | "pilot_depth_mm" | "pilot_length_mm">,
): number {
  return Math.hypot(
    rec.pilot_length_mm,
    rec.pilot_depth_mm - rec.head_depth_mm,
  );
}

/** Longitudinal pass offsets across a width (from the
 * centreline): exact-width bit = one centre pass;
 * smaller bit = evenly spaced passes from one wall
 * to the other, stepover <= 0.7 dia, outermost tool
 * edges exactly on the measured walls. */
export function pocketScrewPassOffsetsMm(
  widthMm: number,
  toolDiaMm: number,
): number[] {
  const travel = widthMm - toolDiaMm;
  if (travel <= POCKETSCREW_MATCH_TOL_MM) return [0];
  const n = Math.ceil(
    travel / (POCKETSCREW_STEPOVER_FRAC * toolDiaMm)) + 1;
  return Array.from(
    { length: n },
    (_, i) => -travel / 2 + (travel * i) / (n - 1),
  );
}

/** Stepdown levels for a depth: at most one tool
 * diameter per level. */
export function pocketScrewStepdownLevels(
  depthMm: number,
  toolDiaMm: number,
): number {
  return Math.max(1, Math.ceil(depthMm / toolDiaMm - 1e-9));
}

/** Unit axis direction (seat -> exit) + across. */
export function pocketScrewFrame(
  rec: Pick<PocketScrewRecord, "seat_mm" | "exit_mm">,
): { ux: number; uy: number; vx: number; vy: number; pilot: number } {
  const dx = rec.exit_mm[0] - rec.seat_mm[0];
  const dy = rec.exit_mm[1] - rec.seat_mm[1];
  const pilot = Math.hypot(dx, dy);
  const ux = pilot > 0 ? dx / pilot : 1;
  const uy = pilot > 0 ? dy / pilot : 0;
  return { ux, uy, vx: -uy, vy: ux, pilot };
}

/** Along/across coordinates of a point in the slot
 * frame: along 0 at the seat step, positive toward
 * the exit; the head pocket spans along
 * [-head_length, 0], the pilot slot [0, pilot_length]. */
function frameCoords(
  rec: PocketScrewRecord,
  x: number,
  y: number,
): { along: number; across: number } {
  const { ux, uy, vx, vy } = pocketScrewFrame(rec);
  const rx = x - rec.seat_mm[0];
  const ry = y - rec.seat_mm[1];
  return { along: rx * ux + ry * uy, across: rx * vx + ry * vy };
}

function rectContains(
  along: number, across: number,
  a0: number, a1: number, halfW: number, r: number,
  roundStart: boolean, roundEnd: boolean,
): boolean {
  if (along < a0 - 1e-9 || along > a1 + 1e-9) return false;
  if (Math.abs(across) > halfW + 1e-9) return false;
  if (r > 0 && Math.abs(across) > halfW - r) {
    if (roundStart && along < a0 + r) {
      return Math.hypot(along - (a0 + r), Math.abs(across) - (halfW - r)) <=
        r + 1e-9;
    }
    if (roundEnd && along > a1 - r) {
      return Math.hypot(along - (a1 - r), Math.abs(across) - (halfW - r)) <=
        r + 1e-9;
    }
  }
  return true;
}

/** True when (x,y) lies in the declared pocket-screw
 * void: the head rectangle (corners rounded at the
 * tool radius on the entry end) union the pilot
 * rectangle (seat corners rounded at the tool
 * radius, square at the exit edge where the tool
 * overhangs the profile) —
 * exactly the volume the contour/passes cut. */
export function pocketScrewVoidContainsMm(
  rec: PocketScrewRecord,
  x: number,
  y: number,
): boolean {
  const { along, across } = frameCoords(rec, x, y);
  const r = rec.corner_radius_mm;
  return (
    rectContains(
      along, across, -rec.head_length_mm, 0, rec.head_width_mm / 2, r,
      true, true,
    ) ||
    rectContains(
      along, across, 0, rec.pilot_length_mm, rec.pilot_width_mm / 2, r,
      true, false,
    )
  );
}

/** Distance from a point to the stepped slot outline
 * (0 inside): neighbour/clamp clearance measure. */
export function pocketScrewRectDistanceMm(
  rec: PocketScrewRecord,
  x: number,
  y: number,
): number {
  const { along, across } = frameCoords(rec, x, y);
  const toRect = (a0: number, a1: number, halfW: number): number =>
    Math.hypot(
      Math.max(0, a0 - along, along - a1),
      Math.max(0, Math.abs(across) - halfW),
    );
  return Math.min(
    toRect(-rec.head_length_mm, 0, rec.head_width_mm / 2),
    toRect(0, rec.pilot_length_mm, rec.pilot_width_mm / 2),
  );
}

export function pocketScrewIsBottomEdge(
  rec: Pick<PocketScrewRecord, "edge">,
): boolean {
  return rec.edge === "bottom";
}

/** Validate a stored pocket-screw record. Returns the
 * record or an error sentence naming the defect.
 * Consistency is exact: pilot length is the measured
 * seat-to-exit distance, entry is the head centre
 * behind the seat, dims sit in the stepped
 * pocket-screw territory, the angle is the measured
 * step angle, the recorded endmill is no wider than
 * the pilot slot, the corner radius is the tool
 * radius, and screw clearances (when present) are
 * the measured dims minus the recorded screw dims
 * (> 0, no interference, screw reaches past the
 * exit). */
export function validatePocketScrewRecord(
  raw: unknown,
): { record: PocketScrewRecord } | { error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { error: "no est.pocketscrew record" };
  }
  const r = raw as Record<string, unknown>;
  if (!pt(r.entry_mm) || !pt(r.seat_mm) || !pt(r.exit_mm)) {
    return {
      error:
        "entry_mm/seat_mm/exit_mm are not measured [x,y] points — " +
        "the pocket-screw entry, seat and exit are part of the design",
    };
  }
  for (const key of [
    "head_length_mm", "head_width_mm", "head_depth_mm",
    "pilot_length_mm", "pilot_width_mm", "pilot_depth_mm",
    "angle_deg", "tool_dia_mm", "corner_radius_mm",
  ] as const) {
    if (!finite(r[key])) return { error: `${key} is not a finite number` };
  }
  const headLen = r.head_length_mm as number;
  const headWid = r.head_width_mm as number;
  const headDep = r.head_depth_mm as number;
  const pilotLen = r.pilot_length_mm as number;
  const pilotWid = r.pilot_width_mm as number;
  const pilotDep = r.pilot_depth_mm as number;
  const angle = r.angle_deg as number;
  const toolDia = r.tool_dia_mm as number;
  const cornerR = r.corner_radius_mm as number;
  const entry = r.entry_mm;
  const seat = r.seat_mm;
  const exit = r.exit_mm;
  const dist = Math.hypot(exit[0] - seat[0], exit[1] - seat[1]);
  if (!(pilotLen > 0) || Math.abs(pilotLen - dist) > 0.05) {
    return {
      error:
        `pocketscrew pilot length ${pilotLen} mm is not the measured ` +
        `seat-to-exit distance ${dist.toFixed(2)} mm — refusing to ` +
        `fly a guessed exit point`,
    };
  }
  const ux = (exit[0] - seat[0]) / dist;
  const uy = (exit[1] - seat[1]) / dist;
  const wantEntry: [number, number] = [
    seat[0] - ux * headLen / 2,
    seat[1] - uy * headLen / 2,
  ];
  if (Math.hypot(entry[0] - wantEntry[0], entry[1] - wantEntry[1]) > 0.05) {
    return {
      error:
        `pocketscrew entry (${entry[0]},${entry[1]}) is not the head ` +
        `pocket centre (${wantEntry[0].toFixed(2)},${wantEntry[1].toFixed(2)}) ` +
        `behind the seat — refusing to fly a guessed entry`,
    };
  }
  const wantAngle = pocketScrewAngleDeg({
    head_depth_mm: headDep,
    pilot_depth_mm: pilotDep,
    pilot_length_mm: pilotLen,
  });
  if (!(headLen >= 18 && headLen <= 45) ||
      !(headWid >= 9 && headWid <= 18) ||
      !(headDep >= 2.5 && headDep <= 9) ||
      !(pilotLen >= 12 && pilotLen <= 45) ||
      !(pilotWid >= 3.5 && pilotWid <= 9) ||
      pilotWid > headWid - 2.5 ||
      pilotDep < headDep + 2.5 ||
      !(wantAngle >= 6 && wantAngle <= 30)) {
    return {
      error:
        `pocketscrew head ${headLen}x${headWid}x${headDep} mm / pilot ` +
        `${pilotLen}x${pilotWid}x${pilotDep} mm / angle ` +
        `${wantAngle.toFixed(2)} deg is outside the stepped ` +
        `pocket-screw territory (head 18..45 x 9..18 x 2.5..9, pilot ` +
        `12..45 x 3.5..9 at least 2.5 narrower than the head and ` +
        `2.5 deeper, angle 6..30 deg) — that is a plain pocket, ` +
        `biscuit slot, mortise or dado, not a pocket-screw slot; ` +
        `re-plan from the STEP`,
    };
  }
  if (Math.abs(angle - wantAngle) > 0.05) {
    return {
      error:
        `pocketscrew angle ${angle} deg is not the measured seat-to-exit ` +
        `angle ${wantAngle.toFixed(2)} deg — inconsistent record, the ` +
        `screw angle would be guessed; re-plan from the STEP`,
    };
  }
  if (!(toolDia > 0) || toolDia > 1000) {
    return {
      error:
        `tool dia ${toolDia} mm is not a recorded endmill — tool ` +
        `data is never invented`,
    };
  }
  if (toolDia > pilotWid + POCKETSCREW_MATCH_TOL_MM) {
    return {
      error:
        `tool dia ${toolDia} mm is wider than the measured pilot slot ` +
        `width ${pilotWid} mm — tool mismatch, the bit would cut past ` +
        `the modeled pilot walls; record an endmill no wider than ` +
        `the pilot slot or remodel the slot`,
    };
  }
  if (Math.abs(cornerR - toolDia / 2) > POCKETSCREW_MATCH_TOL_MM) {
    return {
      error:
        `corner radius ${cornerR} mm is not the corner fillet ` +
        `${(toolDia / 2).toFixed(2)} mm the recorded dia ` +
        `${toolDia} mm bit leaves — inconsistent record, the ` +
        `head corner fit would be guessed; re-plan from the STEP`,
    };
  }
  if (r.edge !== undefined && r.edge !== "bottom") {
    return {
      error:
        `edge ${JSON.stringify(r.edge)} is not a measured opening ` +
        `face (absent = top face, "bottom" = bottom face side-B) ` +
        `— refusing to guess which setup flies the pocket-screw slot`,
    };
  }
  if (r.edge === "bottom" && !finite(r.opening_z_mm)) {
    return {
      error:
        "bottom pocketscrew record carries no measured opening_z_mm — " +
        "the face the depths measure from is part of the design",
    };
  }
  let mating: PocketScrewMatingRecord | undefined;
  if (r.mating !== undefined) {
    const m = r.mating as Record<string, unknown>;
    if (typeof m !== "object" || m === null ||
        !finite(m.screw_head_dia_mm) ||
        !finite(m.screw_head_height_mm) ||
        !finite(m.screw_shank_dia_mm) ||
        !finite(m.screw_length_mm) ||
        !finite(m.head_clearance_mm) ||
        !finite(m.seat_clearance_mm) ||
        !finite(m.shank_clearance_mm) ||
        !finite(m.penetration_mm) ||
        m.source !== "recorded" ||
        (m.mating_thickness_mm !== undefined &&
          !finite(m.mating_thickness_mm)) ||
        (m.mating_remaining_mm !== undefined &&
          !finite(m.mating_remaining_mm))) {
      return {
        error:
          "mating record is not recorded screw dims / clearances / " +
          "source — refusing to fly a joint whose screw " +
          "clearance is guessed",
      };
    }
    const axisLen = pocketScrewAxisLengthMm({
      head_depth_mm: headDep,
      pilot_depth_mm: pilotDep,
      pilot_length_mm: pilotLen,
    });
    const checks: [string, number, number][] = [
      ["head", m.head_clearance_mm as number,
        headWid - (m.screw_head_dia_mm as number)],
      ["seat", m.seat_clearance_mm as number,
        headDep - (m.screw_head_height_mm as number)],
      ["shank", m.shank_clearance_mm as number,
        pilotWid - (m.screw_shank_dia_mm as number)],
      ["penetration", m.penetration_mm as number,
        (m.screw_length_mm as number) - axisLen],
    ];
    for (const [label, clearance, want] of checks) {
      if (Math.abs(clearance - want) > POCKETSCREW_MATCH_TOL_MM) {
        return {
          error:
            `mating ${label} clearance ${clearance} mm is not the ` +
            `measured dim minus the recorded screw dim ` +
            `(${want.toFixed(2)} mm) — inconsistent record; ` +
            `re-plan from the STEP`,
        };
      }
      if (!(clearance > 0)) {
        return {
          error:
            `mating interference: screw ${label} clearance ` +
            `${clearance.toFixed(2)} mm — the recorded screw does ` +
            `not seat in / reach through the measured slot; remodel ` +
            `the slot larger/deeper or record a screw that seats ` +
            `with measured clearance`,
        };
      }
    }
    if (m.mating_thickness_mm !== undefined &&
        m.mating_remaining_mm !== undefined) {
      const wantRemaining =
        (m.mating_thickness_mm as number) /
          Math.cos((wantAngle * Math.PI) / 180) -
        (m.penetration_mm as number);
      if (Math.abs((m.mating_remaining_mm as number) - wantRemaining) >
          POCKETSCREW_MATCH_TOL_MM) {
        return {
          error:
            `mating remaining ${m.mating_remaining_mm} mm is not the ` +
            `measured mating thickness along the screw axis minus ` +
            `penetration (${wantRemaining.toFixed(2)} mm) — ` +
            `inconsistent record; re-plan from the STEP`,
        };
      }
    }
    mating = {
      screw_head_dia_mm: m.screw_head_dia_mm as number,
      screw_head_height_mm: m.screw_head_height_mm as number,
      screw_shank_dia_mm: m.screw_shank_dia_mm as number,
      screw_length_mm: m.screw_length_mm as number,
      head_clearance_mm: m.head_clearance_mm as number,
      seat_clearance_mm: m.seat_clearance_mm as number,
      shank_clearance_mm: m.shank_clearance_mm as number,
      penetration_mm: m.penetration_mm as number,
      ...(m.mating_thickness_mm !== undefined
        ? { mating_thickness_mm: m.mating_thickness_mm as number }
        : {}),
      ...(m.mating_remaining_mm !== undefined
        ? { mating_remaining_mm: m.mating_remaining_mm as number }
        : {}),
      source: "recorded",
    };
  }
  return {
    record: {
      entry_mm: [entry[0], entry[1]],
      seat_mm: [seat[0], seat[1]],
      exit_mm: [exit[0], exit[1]],
      head_length_mm: headLen,
      head_width_mm: headWid,
      head_depth_mm: headDep,
      pilot_length_mm: pilotLen,
      pilot_width_mm: pilotWid,
      pilot_depth_mm: pilotDep,
      angle_deg: angle,
      tool_dia_mm: toolDia,
      tool_source: typeof r.tool_source === "string" ? r.tool_source : "",
      corner_radius_mm: cornerR,
      ...(r.edge === "bottom"
        ? { edge: "bottom" as const, opening_z_mm: r.opening_z_mm as number }
        : {}),
      ...(mating ? { mating } : {}),
    },
  };
}

/** True when (x,y) lies in the head-pocket part of
 * the declared void (seat floor depth). */
export function pocketScrewHeadVoidContainsMm(
  rec: PocketScrewRecord,
  x: number,
  y: number,
): boolean {
  const { along, across } = frameCoords(rec, x, y);
  return rectContains(
    along, across, -rec.head_length_mm, 0, rec.head_width_mm / 2,
    rec.corner_radius_mm, true, true,
  );
}

/** True when (x,y) lies in the pilot-slot part of
 * the declared void (pilot floor depth, seat corners
 * rounded at the tool radius, square at the exit). */
export function pocketScrewPilotVoidContainsMm(
  rec: PocketScrewRecord,
  x: number,
  y: number,
): boolean {
  const { along, across } = frameCoords(rec, x, y);
  return rectContains(
    along, across, 0, rec.pilot_length_mm, rec.pilot_width_mm / 2,
    rec.corner_radius_mm, true, false,
  );
}
