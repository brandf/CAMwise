// Internal thread milling (v428threadmilling) — one
// definition of the thread spec, the measured record,
// and its validation, consumed by the classifier, the
// planner, the generator, and the sim alike. Never fork
// these rules: a record the classifier emits is exactly
// the record the generator flies and the sim declares,
// and a hostile record (over-deep past a blind floor,
// over-wide past the measured hole, pitch/tool
// mismatch) is no record everywhere — named, never
// guessed.
//
// Thread geometry (ISO metric internal, single-start,
// right-hand): major_dia is the nominal M size, pitch
// the named pitch, minor_dia the tap-drill diameter
// (major - pitch) the drilled hole must match within
// tolerance. The helical groove envelope the sim
// declares is the disc to the major diameter down to
// one pitch below the thread bottom (the lead-in
// runout); the generator helices one pitch per
// revolution from that runout bottom to one pitch
// above the thread top, orbit radius
// (major - tool dia)/2 so the tool edge reaches the
// major radius exactly.
//
// Bottom opening (v428bottomthreadmilling): the record
// carries edge="bottom" + handedness="right" +
// opening_z_mm (the measured bottom face); depths are
// measured from that face exactly as a top record
// measures from the top face, and the layer flies only
// in the side-B flip setup, mirrored through the flip
// datum. The mirror flips arc direction, so the
// generator builds the bottom helix CW-rising in the
// pre-mirror frame and the machine-frame helix lands
// CCW-rising toward the opening — a right-hand thread,
// never the left-hand thread a naive mirror would cut.
// A bottom record without the handedness declaration,
// or any record naming a left-hand thread, is hostile
// everywhere (classifier never emits one; generator,
// synthesis, and sim refuse it by name).
//
// Counterbore opening (v428counterborethread top/
// bottom/pocket floor, v428bottompocketcbore bottom
// pocket floor): the record carries
// counterbore_dia_mm/counterbore_depth_mm (measured
// coaxial flat counterbore over the thread, on the
// top face, the bottom face with edge="bottom", in
// a pocket floor with edge="pocket_floor", or in a
// bottom pocket floor with
// edge="bottom_pocket_floor") + handedness="right" +
// opening_z_mm (the counterbore floor/ceiling);
// depths measure from that plane, layer start_depth
// is the opening offset (counterbore depth, plus
// pocket depth in a pocket), and tool reach is
// priced through the counterbore (and pocket) from
// the opening-side face. The groove disc must clear
// the counterbore wall (counterbore dia >= major +
// 1 mm) or the helix runout past the floor would
// cut the wall — a narrower counterbore is hostile
// everywhere (cannot enter). In a pocket floor the
// recorded pocket wall clearance must also clear
// the counterbore disc itself, or the counterbore
// crosses the pocket wall.
//
// Pocket-floor opening (v428pocketfloorthread): the
// record carries edge="pocket_floor" + handedness=
// "right" + opening_z_mm (the measured pocket floor)
// + pocket_depth_mm (top face to that floor) +
// pocket_wall_clearance_mm (axis to the nearest pocket
// wall/island); depths are measured from the pocket
// floor exactly as a top record measures from the top
// face, the layer start_depth is pocket depth + start
// depth, and tool reach is priced from the top face
// (pocket depth + envelope — the holder stands at the
// pocket rim). A pocket record without the measured
// floor/clearance, or with clearance inside the major
// disc + 0.5 mm, is hostile everywhere.
//
// Bottom pocket-floor opening
// (v428bottompocketthread): edge="bottom_pocket_floor"
// with the same measured fields, pocket_depth_mm from
// the BOTTOM face to that floor; depths measure from
// the floor, layer start_depth is pocket depth +
// start depth, reach is priced from the bottom face
// (holder at the pocket rim in the flip), and the
// layer flies only in the side-B flip setup, mirrored
// through the flip datum with the bottom helix built
// CW pre-mirror so it lands right-hand.

export interface ThreadSpec {
  /** Canonical "M<major>x<pitch>" as named. */
  thread: string;
  major_dia_mm: number;
  pitch_mm: number;
  /** Tap-drill (nominal minor) diameter: major - pitch. */
  minor_dia_mm: number;
}

/** Parse an ISO metric thread spec "M6x1.0" (also
 * "M6×1", "M6X1.00"). Null on anything else — imperial
 * TPI, a bare major with no pitch (coarse pitch is
 * never guessed), a pitch that leaves no minor
 * diameter, or magnitudes no thread mill flies. */
export function parseThreadSpec(value: unknown): ThreadSpec | null {
  if (typeof value !== "string") return null;
  const m = /^M(\d+(?:\.\d+)?)[xX×](\d+(?:\.\d+)?)$/.exec(value.trim());
  if (!m) return null;
  const major = Number.parseFloat(m[1]!);
  const pitch = Number.parseFloat(m[2]!);
  if (!Number.isFinite(major) || !Number.isFinite(pitch)) return null;
  if (major < 1 || major > 100) return null;
  if (pitch < 0.1 || pitch > 10) return null;
  // The groove depth is ~0.54*pitch per side; a pitch
  // at/above the major leaves no minor diameter and no
  // hole a thread mill enters.
  if (pitch >= major) return null;
  const minor = major - pitch;
  if (minor < 0.5) return null;
  return {
    thread: value.trim(),
    major_dia_mm: major,
    pitch_mm: pitch,
    minor_dia_mm: minor,
  };
}

/** The measured thread record on a THREAD layer
 * (est.thread_milling). Every field is measured from
 * the solid or recorded tool data — never invented. */
export interface ThreadMillingRecord {
  thread: string;
  major_dia_mm: number;
  pitch_mm: number;
  minor_dia_mm: number;
  /** Measured drilled hole diameter. */
  hole_dia_mm: number;
  hole_kind: "thru" | "blind";
  /** Hole depth from the top face (thru = thickness). */
  hole_depth_mm: number;
  /** Thread top below the top face (countersink cone
   * intersection; 0 at the face). */
  start_depth_mm: number;
  /** Full thread depth from the thread top. */
  thread_depth_mm: number;
  /** Helical revolutions flown, runout included:
   * (thread_depth + 2*pitch) / pitch. */
  turns: number;
  tool_dia_mm: number;
  tool_pitch_mm: number;
  tool_reach_mm: number;
  tool_source: string;
  /** Countersink on the same hole, when measured: the
   * cone is flown by its own layer, never double-flown
   * by the thread pass. */
  countersink_top_dia_mm?: number;
  countersink_depth_mm?: number;
  /** Opening face (v428bottomthreadmilling bottom,
   * v428pocketfloorthread pocket_floor,
   * v428bottompocketthread bottom_pocket_floor):
   * absent = top-face thread flown side A; "bottom" =
   * the hole opens on the bottom face and the layer
   * flies only in the side-B flip setup, depths
   * measured from that face; "pocket_floor" = the
   * hole opens in a measured top pocket floor and
   * flies side A after the pocket, depths measured
   * from that floor; "bottom_pocket_floor" = the
   * hole opens in a measured bottom pocket floor and
   * flies only side B after the side-B pocket/drill,
   * depths measured from that floor. */
  edge?: "bottom" | "pocket_floor" | "bottom_pocket_floor";
  /** Thread handedness. Bottom records must declare
   * "right" (the mirror would otherwise silently cut
   * left-hand); a "left" claim anywhere is hostile —
   * left-hand thread milling is not flown. */
  handedness?: "right";
  /** Measured opening-face Z for a bottom/pocket-floor
   * record. */
  opening_z_mm?: number;
  /** Pocket-floor record: opening-side face (top, or
   * bottom for bottom_pocket_floor) to pocket floor. */
  pocket_depth_mm?: number;
  /** Pocket-floor record: axis to nearest pocket
   * wall/island, measured from the solid. */
  pocket_wall_clearance_mm?: number;
  /** Counterbore over the thread (v428counterborethread):
   * measured coaxial counterbore diameter; the groove
   * disc must clear its wall (dia >= major + 1). */
  counterbore_dia_mm?: number;
  /** Counterbore depth from its opening face (top face,
   * bottom face, pocket floor, or bottom pocket
   * floor) to the floor/ceiling the thread depths
   * measure from. */
  counterbore_depth_mm?: number;
}

/** Opening offset: distance from the setup's opening
 * face (top face side A, bottom face in the flipped
 * side-B frame) to the face thread depths measure
 * from — pocket depth plus counterbore depth. Layer
 * start_depth = offset + start_depth_mm everywhere
 * (classifier, generator, sim geometry, toolplan). */
export function threadOpeningOffsetMm(rec: {
  edge?: string;
  pocket_depth_mm?: number;
  counterbore_depth_mm?: number;
}): number {
  return (rec.edge === "pocket_floor" ||
      rec.edge === "bottom_pocket_floor"
    ? rec.pocket_depth_mm ?? 0 : 0) +
    (rec.counterbore_depth_mm ?? 0);
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);

/** Validate a stored thread record. Returns the record
 * or an error sentence naming the defect. Consistency
 * is exact: spec parses and matches major/pitch/minor,
 * hole matches the tap-drill within the recorded
 * tolerance window (0.5 mm absolute cap — a wider
 * claim is hostile), tool pitch equals thread pitch,
 * tool enters the hole and orbits inside the major,
 * reach covers the envelope bottom, thread depth fits
 * the hole (blind: depth + pitch runout stays above
 * the floor; thru: depth within the thickness), turns
 * is the derived helix count. */
export function validateThreadMillingRecord(
  raw: unknown,
): { record: ThreadMillingRecord } | { error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { error: "no est.thread_milling record" };
  }
  const r = raw as Record<string, unknown>;
  const spec = parseThreadSpec(r.thread);
  if (!spec) {
    return { error: `thread spec ${JSON.stringify(r.thread)} is not a metric M<major>x<pitch> spec` };
  }
  for (const key of [
    "major_dia_mm", "pitch_mm", "minor_dia_mm", "hole_dia_mm",
    "hole_depth_mm", "start_depth_mm", "thread_depth_mm", "turns",
    "tool_dia_mm", "tool_pitch_mm", "tool_reach_mm",
  ] as const) {
    if (!finite(r[key])) return { error: `${key} is not a finite number` };
  }
  const major = r.major_dia_mm as number;
  const pitch = r.pitch_mm as number;
  const minor = r.minor_dia_mm as number;
  const holeDia = r.hole_dia_mm as number;
  const holeDepth = r.hole_depth_mm as number;
  const start = r.start_depth_mm as number;
  const depth = r.thread_depth_mm as number;
  const turns = r.turns as number;
  const toolDia = r.tool_dia_mm as number;
  const toolPitch = r.tool_pitch_mm as number;
  const toolReach = r.tool_reach_mm as number;
  if (Math.abs(major - spec.major_dia_mm) > 0.01 ||
      Math.abs(pitch - spec.pitch_mm) > 0.01 ||
      Math.abs(minor - spec.minor_dia_mm) > 0.01) {
    return {
      error:
        `major/pitch/minor D${major}x${pitch}/D${minor} do not match the ` +
        `${spec.thread} spec (D${spec.major_dia_mm}x${spec.pitch_mm}/D${spec.minor_dia_mm})`,
    };
  }
  if (r.hole_kind !== "thru" && r.hole_kind !== "blind") {
    return { error: `hole_kind ${JSON.stringify(r.hole_kind)} is not thru/blind` };
  }
  if (!(holeDia > 0) || Math.abs(holeDia - minor) > 0.5) {
    return {
      error:
        `hole dia D${holeDia} is not the ${spec.thread} tap-drill ` +
        `D${minor} (oversize/undersize hole — the groove would not form the thread)`,
    };
  }
  if (!(holeDepth > 0) || holeDepth > 1000) {
    return { error: `hole depth ${holeDepth} mm is not a measured hole depth` };
  }
  if (start < 0 || start > holeDepth) {
    return { error: `start depth ${start} mm is outside the hole depth ${holeDepth} mm` };
  }
  if (!(depth >= 2 * pitch) || depth > 1000) {
    return { error: `thread depth ${depth} mm is below two pitches (${2 * pitch} mm) — no full thread forms` };
  }
  if (r.hole_kind === "blind" && start + depth + pitch > holeDepth - 0.1) {
    return {
      error:
        `thread depth ${depth} mm from start ${start} mm plus one pitch ` +
        `runout reaches ${start + depth + pitch} mm, past the blind hole ` +
        `floor at ${holeDepth} mm — over-deep record, the tool would gouge the floor`,
    };
  }
  if (r.hole_kind === "thru" && start + depth > holeDepth + 0.01) {
    return {
      error:
        `thread depth ${depth} mm from start ${start} mm exceeds the ` +
        `through hole depth ${holeDepth} mm — over-deep record`,
    };
  }
  if (Math.abs(toolPitch - pitch) > 0.01) {
    return {
      error:
        `tool pitch ${toolPitch} mm does not match the ${spec.thread} ` +
        `pitch ${pitch} mm — pitch mismatch, the groove would cross-thread`,
    };
  }
  if (!(toolDia > 0) || toolDia >= holeDia || toolDia >= major) {
    return {
      error:
        `tool dia ${toolDia} mm cannot enter the D${holeDia} hole / orbit ` +
        `inside the D${major} major — diameter mismatch`,
    };
  }
  const pocketDepthRaw = r.pocket_depth_mm;
  const pocketEdge =
    r.edge === "pocket_floor" || r.edge === "bottom_pocket_floor";
  const cboreDepthRaw = r.counterbore_depth_mm;
  const envelopeFromTop =
    (pocketEdge && finite(pocketDepthRaw)
      ? pocketDepthRaw
      : 0) +
    (finite(cboreDepthRaw) ? cboreDepthRaw : 0) +
    start + depth + pitch;
  if (!(toolReach > 0) || toolReach < envelopeFromTop - 0.01) {
    return {
      error:
        `tool reach ${toolReach} mm does not cover the envelope bottom ` +
        `${envelopeFromTop} mm from the opening-side face — reach short, ` +
        `the holder would collide with the face/pocket rim`,
    };
  }
  const wantTurns = (depth + 2 * pitch) / pitch;
  if (Math.abs(turns - wantTurns) > 0.01) {
    return {
      error:
        `turns ${turns} is not the derived helix count ${wantTurns} ` +
        `(depth ${depth} mm + runout at pitch ${pitch} mm)`,
    };
  }
  if (r.edge !== undefined && r.edge !== "bottom" &&
      r.edge !== "pocket_floor" && r.edge !== "bottom_pocket_floor") {
    return {
      error:
        `edge ${JSON.stringify(r.edge)} is not a measured opening face ` +
        `(absent = top face, "bottom" = bottom face side-B, ` +
        `"pocket_floor" = measured top pocket floor, ` +
        `"bottom_pocket_floor" = measured bottom pocket floor side-B) — ` +
        `refusing to guess which setup flies the thread`,
    };
  }
  if (r.handedness !== undefined && r.handedness !== "right") {
    return {
      error:
        `handedness ${JSON.stringify(r.handedness)} is a wrong-handed ` +
        `thread claim — only right-hand internal thread milling is ` +
        `flown, and a mirrored side-B helix must land right-hand in ` +
        `machine coordinates, never left-hand`,
    };
  }
  if (r.edge === "bottom" && r.handedness !== "right") {
    return {
      error:
        `bottom thread record carries no handedness declaration — ` +
        `the side-B mirror flips arc direction, so an undeclared ` +
        `bottom helix cannot be proven right-hand; re-plan from the STEP`,
    };
  }
  if (r.edge === "bottom" && !finite(r.opening_z_mm)) {
    return {
      error:
        `bottom thread record carries no measured opening_z_mm — ` +
        `the bottom face the depths measure from is part of the design`,
    };
  }
  if (pocketEdge) {
    const where = r.edge === "bottom_pocket_floor"
      ? "bottom pocket-floor" : "pocket-floor";
    if (r.handedness !== "right") {
      return {
        error:
          `${where} thread record carries no handedness declaration — ` +
          `the ${where} helix must be proven right-hand; re-plan from the STEP`,
      };
    }
    if (!finite(r.opening_z_mm)) {
      return {
        error:
          `${where} thread record carries no measured opening_z_mm — ` +
          `the pocket floor the depths measure from is part of the design`,
      };
    }
    if (!finite(pocketDepthRaw) || pocketDepthRaw <= 0 ||
        pocketDepthRaw > 1000) {
      return {
        error:
          `pocket_depth_mm ${JSON.stringify(pocketDepthRaw)} is not a ` +
          `measured pocket depth — the holder reach from the opening-side face ` +
          `cannot be priced; re-plan from the STEP`,
      };
    }
    const clearance = r.pocket_wall_clearance_mm;
    if (!finite(clearance) || clearance < major / 2 + 0.5 - 0.01) {
      return {
        error:
          `pocket_wall_clearance_mm ${JSON.stringify(clearance)} does not ` +
          `clear the ${spec.thread} major disc R${major / 2} mm plus 0.5 mm ` +
          `to the pocket wall — pocket-wall clearance short, the groove ` +
          `would break into the pocket wall`,
      };
    }
  } else if (r.pocket_depth_mm !== undefined ||
      r.pocket_wall_clearance_mm !== undefined) {
    return {
      error:
        `pocket_depth_mm/pocket_wall_clearance_mm on a non-pocket-floor ` +
        `record — refusing to guess which opening face flies the thread`,
    };
  }
  if (r.edge === undefined && r.opening_z_mm !== undefined &&
      !finite(r.opening_z_mm)) {
    return { error: "opening_z_mm is not a finite number" };
  }
  const cboreDia = r.counterbore_dia_mm;
  if ((cboreDia === undefined) !== (cboreDepthRaw === undefined)) {
    return { error: "counterbore dia/depth must be recorded together" };
  }
  if (cboreDia !== undefined) {
    if (r.handedness !== "right") {
      return {
        error:
          `counterbore thread record carries no handedness declaration — ` +
          `the counterbore-floor helix must be proven right-hand; re-plan from the STEP`,
      };
    }
    if (!finite(r.opening_z_mm)) {
      return {
        error:
          `counterbore thread record carries no measured opening_z_mm — ` +
          `the counterbore floor the depths measure from is part of the design`,
      };
    }
    if (!finite(cboreDia) || cboreDia < major + 1 - 0.01) {
      return {
        error:
          `counterbore dia ${JSON.stringify(cboreDia)} mm does not clear the ` +
          `${spec.thread} major D${major} mm plus 1 mm — the thread mill ` +
          `cannot enter through the counterbore and orbit the groove ` +
          `without cutting the counterbore wall; enlarge the counterbore or hand tap`,
      };
    }
    if (!finite(cboreDepthRaw) || cboreDepthRaw <= 0 || cboreDepthRaw > 1000) {
      return {
        error:
          `counterbore_depth_mm ${JSON.stringify(cboreDepthRaw)} is not a ` +
          `measured counterbore depth — the holder reach through the ` +
          `counterbore cannot be priced; re-plan from the STEP`,
      };
    }
    if (pocketEdge && finite(cboreDia) &&
        (r.pocket_wall_clearance_mm as number) < cboreDia / 2 - 0.01) {
      return {
        error:
          `pocket_wall_clearance_mm ${r.pocket_wall_clearance_mm} does not ` +
          `clear the counterbore disc R${cboreDia / 2} mm to the pocket ` +
          `wall — pocket-wall clearance short, the counterbore crosses ` +
          `the pocket wall; move the hole, enlarge the pocket, or hand tap`,
      };
    }
    if (r.countersink_top_dia_mm !== undefined ||
        r.countersink_depth_mm !== undefined) {
      return {
        error:
          `counterbore and countersink cone both recorded over the thread — ` +
          `refusing to guess which opening the helix starts from`,
      };
    }
  }
  const csTop = r.countersink_top_dia_mm;
  const csDepth = r.countersink_depth_mm;
  if ((csTop === undefined) !== (csDepth === undefined)) {
    return { error: "countersink top/depth must be recorded together" };
  }
  if (csTop !== undefined &&
      (!finite(csTop) || !finite(csDepth) || csTop <= holeDia || csDepth <= 0)) {
    return { error: "countersink top/depth is not a measured cone over the hole" };
  }
  return {
    record: {
      thread: spec.thread,
      major_dia_mm: major,
      pitch_mm: pitch,
      minor_dia_mm: minor,
      hole_dia_mm: holeDia,
      hole_kind: r.hole_kind,
      hole_depth_mm: holeDepth,
      start_depth_mm: start,
      thread_depth_mm: depth,
      turns,
      tool_dia_mm: toolDia,
      tool_pitch_mm: toolPitch,
      tool_reach_mm: toolReach,
      tool_source: typeof r.tool_source === "string" ? r.tool_source : "",
      ...(csTop !== undefined
        ? {
            countersink_top_dia_mm: csTop as number,
            countersink_depth_mm: csDepth as number,
          }
        : {}),
      ...(r.edge === "bottom"
        ? {
            edge: "bottom" as const,
            handedness: "right" as const,
            opening_z_mm: r.opening_z_mm as number,
          }
        : pocketEdge
          ? {
              edge: r.edge as "pocket_floor" | "bottom_pocket_floor",
              handedness: "right" as const,
              opening_z_mm: r.opening_z_mm as number,
              pocket_depth_mm: pocketDepthRaw as number,
              pocket_wall_clearance_mm:
                r.pocket_wall_clearance_mm as number,
            }
          : cboreDia !== undefined
            ? {
                handedness: "right" as const,
                opening_z_mm: r.opening_z_mm as number,
              }
            : {}),
      ...(cboreDia !== undefined
        ? {
            counterbore_dia_mm: cboreDia as number,
            counterbore_depth_mm: cboreDepthRaw as number,
          }
        : {}),
    },
  };
}
