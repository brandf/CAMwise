// Modeled half-lap edge joint
// (v428halflapedge) — one definition of the
// measured record and its validation, consumed by
// the classifier, the planner, the generator, the
// side-B synthesis, and the sim alike. Never fork
// these rules: a record the classifier emits is
// exactly the record the generator flies and the
// sim declares, and a hostile record (tool set
// mismatching the measured lap, depth/shoulder
// inconsistent with length/thickness, mating
// clearance arithmetic wrong or interfering, a
// partial step span the disc envelope would
// overcut) is no record everywhere — named, never
// guessed.
//
// Joint geometry: a straight outer edge of a board
// (height = board thickness) carrying a half-lap:
// lap material of lap_thickness (~half the board
// thickness) remaining over lap length width from
// the wall outline (the edge line) to the shoulder
// plane at shoulder_offset = width, the rest of
// the thickness over the lap removed (lap_depth =
// height - lap_thickness). A lower lap keeps the
// bottom half (lap face opens to the top face,
// flown side A); an upper lap keeps the top half
// (lap face opens to the bottom face, flown only
// side-B in a ready flip, mirrored). When one
// lower + one upper lap measure on the same part,
// the mating record carries the measured thickness
// clearance (height - lower thickness - upper
// thickness) and length clearance (upper length -
// lower length); boards mate flush only when
// clearance > 0 and length clearance >= 0 —
// otherwise the joint is named not flown, never
// flown on hope. Distinct from tongue-and-groove
// ownership (band pair with two cheeks/lips — a
// half-lap has one lap face and one shoulder),
// fingerjoint ownership (>= 2 bands), rebate/step
// ownership (remaining thickness far from half)
// and scotia/cove/bead form edges (cylindrical
// profiles — this joint is planar stepped) —
// verify-first, none of those opt-ins claim it
// correctly, and it is never double-flown. Flown
// in ONE contour pass per edge with a recorded
// halflap bit set (lower bit / upper bit: cutter
// disc over the lap-depth band, bearing over the
// lap-thickness band) whose lower/upper thickness
// + length and profile height match the measured
// joint; the bit axis rides outside the wall
// outline by the bearing radius (dia/2 - width
// > 0), tip at the tip plane, so the rotating
// envelope radius at height h is bearing + width
// inside the lap-depth waste band and bearing
// outside it, cutting exactly the modeled lap
// waste and preserving lap/shoulder surfaces. All
// dimensions are measured from the solid or
// recorded tool data — never invented. Heights in
// the record measure from the tip plane toward the
// face exactly as a top record measures them: for
// a lower lap the waste band is
// [lap_thickness, height] above the bottom tip
// plane; for an upper lap (bottom record) the
// waste band in its flipped setup frame is the
// same form against the flipped stock.

/** Tool/profile match tolerance (mm). */
export const HALFLAP_MATCH_TOL_MM = 0.05;
/** Minimum land between a flown halflap band and
 * a neighbour feature (mm). */
export const HALFLAP_MIN_LAND_MM = 1.5;

/** The recorded halflap bit set (config or crib):
 * maximum diameter plus the joint form it cuts.
 * profile_width_mm is the wider of lower / upper
 * lap length (the crib W field). */
export interface HalflapBitRecord {
  dia_mm: number;
  profile_width_mm: number;
  profile_height_mm: number;
  lower_thickness_mm: number;
  upper_thickness_mm: number;
  lower_length_mm: number;
  upper_length_mm: number;
}

/** Measured mating clearance against the partner
 * lap on the same part. */
export interface HalflapMatingRecord {
  clearance_mm: number;
  length_clearance_mm: number;
  /** Partner lap measured dims the clearance was
   * derived from (validator recomputes). */
  partner_thickness_mm: number;
  partner_width_mm: number;
}

/** One measured corner on a halflap record
 * (v428halflapcorner): this span endpoint is the
 * shared corner with a perpendicular partner lap
 * whose measured span/normal/joint/profile are
 * recorded here. seam_end_mm is the inner corner
 * of the corner square (corner + own inward x
 * lap length + partner inward x partner lap
 * length). A same-joint partner profile must
 * match this edge; a mixed partner must mate
 * with the measured clearance in the mating
 * record. */
export interface HalflapCornerRecord {
  corner_mm: [number, number];
  seam_end_mm: [number, number];
  partner_joint: "lower" | "upper";
  partner_start_mm: [number, number];
  partner_end_mm: [number, number];
  partner_normal_mm: [number, number];
  partner_width_mm: number;
  partner_height_mm: number;
  partner_thickness_mm: number;
}

/** The measured half-lap record on a
 * HALFLAPLOWER/HALFLAPUPPER layer (est.halflap).
 * Start/end are the span endpoints on the wall
 * outline in the side-A part frame; a bottom
 * (upper) record mirrors with its layer into the
 * flipped frame. normal_mm is the outward unit
 * normal. */
export interface HalflapEdgeRecord {
  joint: "lower" | "upper";
  start_mm: [number, number];
  end_mm: [number, number];
  normal_mm: [number, number];
  termination: ["corner" | "step", "corner" | "step"];
  /** Lap length from wall outline to shoulder. */
  width_mm: number;
  /** Board thickness (profile height). */
  height_mm: number;
  /** Remaining lap material thickness (~half). */
  lap_thickness_mm: number;
  /** Removed thickness over the lap. */
  lap_depth_mm: number;
  /** Shoulder plane offset from the wall outline
   * (= lap length, measured). */
  shoulder_offset_mm: number;
  span_length_mm: number;
  face_z_mm: number;
  mating?: HalflapMatingRecord;
  tool: HalflapBitRecord;
  tool_source: string;
  edge?: "bottom";
  /** Measured corners (adjacent perpendicular lap
   * partner at a span endpoint), one per corner
   * endpoint; absent = no adjacent partner. */
  corners?: HalflapCornerRecord[];
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const pt = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every(finite);
const dist = (a: [number, number], b: [number, number]): number =>
  Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Validate a stored halflap record. Returns the
 * record or an error sentence naming the defect.
 * Consistency is exact: span length is the
 * measured endpoint distance, normal is the unit
 * outward normal perpendicular to the span,
 * lap_depth = height - lap_thickness,
 * shoulder_offset = width, lap thickness is a
 * half-lap (between 35% and 65% of height),
 * neither termination a partial step, joint/face
 * agree (lower = top, upper = bottom side-B),
 * mating clearance (when present) mates, and the
 * recorded bit set matches the measured joint
 * with a positive bearing radius. */
export function validateHalflapEdgeRecord(
  raw: unknown,
): { record: HalflapEdgeRecord } | { error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { error: "no est.halflap record" };
  }
  const r = raw as Record<string, unknown>;
  if (r.joint !== "lower" && r.joint !== "upper") {
    return {
      error:
        `joint ${JSON.stringify(r.joint)} is not a measured ` +
        `lower/upper half-lap edge — refusing to guess which ` +
        `half of the joint flies`,
    };
  }
  const joint = r.joint;
  if (!pt(r.start_mm) || !pt(r.end_mm) || !pt(r.normal_mm)) {
    return {
      error:
        "start_mm/end_mm/normal_mm are not measured [x,y] span " +
        "endpoints + outward normal — the edge contour is part " +
        "of the design",
    };
  }
  const term = r.termination;
  if (
    !Array.isArray(term) || term.length !== 2 ||
    !term.every((t) => t === "corner" || t === "step")
  ) {
    return {
      error:
        `termination ${JSON.stringify(term)} is not two measured ` +
        `corner/step span terminations — refusing to fly a ` +
        `guessed span end`,
    };
  }
  if (term.includes("step")) {
    return {
      error:
        `partial ${joint} lap span with a step termination into ` +
        `a sharp remainder — the halflap disc envelope would ` +
        `overcut the remainder past the measured span end; ` +
        `model the lap to the corners or hand-cut it on a ` +
        `router table after the CNC cut`,
    };
  }
  for (const key of [
    "width_mm", "height_mm", "lap_thickness_mm", "lap_depth_mm",
    "shoulder_offset_mm", "span_length_mm", "face_z_mm",
  ] as const) {
    if (!finite(r[key])) return { error: `${key} is not a finite number` };
  }
  const width = r.width_mm as number;
  const height = r.height_mm as number;
  const thickness = r.lap_thickness_mm as number;
  const depth = r.lap_depth_mm as number;
  const shoulder = r.shoulder_offset_mm as number;
  const span = r.span_length_mm as number;
  const [sx, sy] = r.start_mm;
  const [ex, ey] = r.end_mm;
  const [nx, ny] = r.normal_mm;
  const spanDist = Math.hypot(ex - sx, ey - sy);
  if (!(span > 0) || Math.abs(span - spanDist) > 0.05) {
    return {
      error:
        `span length ${span} mm is not the measured start-to-end ` +
        `distance ${spanDist.toFixed(2)} mm — refusing to fly a ` +
        `guessed edge contour`,
    };
  }
  if (Math.abs(Math.hypot(nx, ny) - 1) > 0.01 ||
      Math.abs(((ex - sx) * nx + (ey - sy) * ny) / spanDist) > 0.01) {
    return {
      error:
        `normal (${nx},${ny}) is not the unit outward normal ` +
        `perpendicular to the span — refusing to offset the ` +
        `halflap bit to a guessed side of the wall`,
    };
  }
  if (!(width > 0) || width > 1000 || !(height > 0) || height > 1000 ||
      !(thickness > 0) || thickness > 1000 ||
      !(depth > 0) || depth > 1000) {
    return {
      error:
        `${joint} lap length ${width} mm / height ${height} mm / ` +
        `lap thickness ${thickness} mm / lap depth ${depth} mm ` +
        `is not a measured half-lap joint`,
    };
  }
  const tol = 0.06;
  if (Math.abs(depth - (height - thickness)) > tol ||
      Math.abs(shoulder - width) > tol) {
    return {
      error:
        `lap thickness ${thickness} mm / lap depth ${depth} mm / ` +
        `shoulder offset ${shoulder} mm / lap length ${width} mm / ` +
        `height ${height} mm are not the measured ${joint} lap ` +
        `profile (lap depth = height - lap thickness, shoulder ` +
        `offset = lap length) — inconsistent halflap record; ` +
        `re-plan from the STEP`,
    };
  }
  if (thickness < height * 0.35 - tol ||
      thickness > height * 0.65 + tol) {
    return {
      error:
        `lap thickness ${thickness} mm against height ${height} mm ` +
        `is not a half-lap (remaining thickness must measure ` +
        `near half the board thickness) — a rebate/step keeps ` +
        `its own ownership; remodel the joint as a half-lap`,
    };
  }
  if (r.edge !== undefined && r.edge !== "bottom") {
    return {
      error:
        `edge ${JSON.stringify(r.edge)} is not a measured face ` +
        `(absent = top face, "bottom" = bottom face side-B) — ` +
        `refusing to guess which setup flies the ${joint} lap`,
    };
  }
  if ((joint === "upper") !== (r.edge === "bottom")) {
    return {
      error:
        `${joint} lap with edge ${JSON.stringify(r.edge)} does ` +
        `not agree — a lower lap opens to the top face and an ` +
        `upper lap opens to the bottom face (side-B only); ` +
        `refusing to fly it in a guessed setup`,
    };
  }
  let mating: HalflapMatingRecord | undefined;
  if (r.mating !== undefined) {
    const m = r.mating as Record<string, unknown>;
    if (typeof m !== "object" || m === null || Array.isArray(m) ||
        !finite(m.clearance_mm) || !finite(m.length_clearance_mm) ||
        !finite(m.partner_thickness_mm) || !finite(m.partner_width_mm)) {
      return {
        error:
          "mating clearance record is not measured clearance / " +
          "length clearance — refusing to fly a joint whose " +
          "mating clearance is guessed",
      };
    }
    mating = {
      clearance_mm: m.clearance_mm as number,
      length_clearance_mm: m.length_clearance_mm as number,
      partner_thickness_mm: m.partner_thickness_mm as number,
      partner_width_mm: m.partner_width_mm as number,
    };
    const derivedClearance =
      height - thickness - mating.partner_thickness_mm;
    const derivedLength = joint === "lower"
      ? mating.partner_width_mm - width
      : width - mating.partner_width_mm;
    if (Math.abs(mating.clearance_mm - derivedClearance) > tol ||
        Math.abs(mating.length_clearance_mm - derivedLength) > tol) {
      return {
        error:
          `mating clearance ${mating.clearance_mm} mm / length ` +
          `clearance ${mating.length_clearance_mm} mm is not the ` +
          `measured clearance against partner lap thickness ` +
          `${mating.partner_thickness_mm} mm length ` +
          `${mating.partner_width_mm} mm — inconsistent halflap ` +
          `record; re-plan from the STEP`,
      };
    }
    if (!(mating.clearance_mm > 0) ||
        mating.length_clearance_mm < -tol) {
      return {
        error:
          `mating clearance ${mating.clearance_mm} mm / length ` +
          `clearance ${mating.length_clearance_mm} mm does not ` +
          `mate — interference or bottoming; remodel the joint ` +
          `so the laps overlap flush with measured clearance`,
      };
    }
  }
  const toolRaw = r.tool;
  if (typeof toolRaw !== "object" || toolRaw === null ||
      Array.isArray(toolRaw)) {
    return {
      error:
        "no recorded halflap bit set in the record — tool data " +
        "is never invented; record a halflap bit set in config " +
        "or the tool crib",
    };
  }
  const t = toolRaw as Record<string, unknown>;
  for (const key of [
    "dia_mm", "profile_width_mm", "profile_height_mm",
    "lower_thickness_mm", "upper_thickness_mm",
    "lower_length_mm", "upper_length_mm",
  ] as const) {
    if (!finite(t[key]) || (t[key] as number) <= 0 ||
        (t[key] as number) > 1000) {
      return {
        error:
          `halflap bit ${key} ${JSON.stringify(t[key])} is not a ` +
          `recorded halflap bit dimension — tool data is never ` +
          `invented`,
      };
    }
  }
  const tool: HalflapBitRecord = {
    dia_mm: t.dia_mm as number,
    profile_width_mm: t.profile_width_mm as number,
    profile_height_mm: t.profile_height_mm as number,
    lower_thickness_mm: t.lower_thickness_mm as number,
    upper_thickness_mm: t.upper_thickness_mm as number,
    lower_length_mm: t.lower_length_mm as number,
    upper_length_mm: t.upper_length_mm as number,
  };
  // The bit set itself must mate: lower + upper
  // thickness clears the profile height, upper
  // length clears lower length — an inconsistent
  // set cuts a joint that cannot mate flush.
  const bitClearance = tool.profile_height_mm -
    tool.lower_thickness_mm - tool.upper_thickness_mm;
  if (!(bitClearance > 0) ||
      tool.upper_length_mm < tool.lower_length_mm - tol) {
    return {
      error:
        `halflap bit set lower thickness ` +
        `${tool.lower_thickness_mm} mm upper thickness ` +
        `${tool.upper_thickness_mm} mm profile height ` +
        `${tool.profile_height_mm} mm lower length ` +
        `${tool.lower_length_mm} mm upper length ` +
        `${tool.upper_length_mm} mm does not mate — ` +
        `interference or bottoming; record the real bit set`,
    };
  }
  const mismatch = (
    what: string, toolV: number, measV: number,
  ): { error: string } => ({
    error:
      `halflap bit ${what} ${toolV} mm does not match the ` +
      `measured ${joint} lap ${what} ${measV} mm — profile ` +
      `mismatch, the bit would cut a different joint than ` +
      `modeled; record a matching halflap bit set or remodel ` +
      `the joint`,
  });
  if (Math.abs(tool.profile_height_mm - height) > HALFLAP_MATCH_TOL_MM) {
    return mismatch("profile height", tool.profile_height_mm, height);
  }
  if (joint === "lower") {
    if (Math.abs(tool.lower_thickness_mm - thickness) >
        HALFLAP_MATCH_TOL_MM) {
      return mismatch(
        "lower thickness", tool.lower_thickness_mm, thickness);
    }
    if (Math.abs(tool.lower_length_mm - width) > HALFLAP_MATCH_TOL_MM) {
      return mismatch("lower length", tool.lower_length_mm, width);
    }
  } else {
    if (Math.abs(tool.upper_thickness_mm - thickness) >
        HALFLAP_MATCH_TOL_MM) {
      return mismatch(
        "upper thickness", tool.upper_thickness_mm, thickness);
    }
    if (Math.abs(tool.upper_length_mm - width) > HALFLAP_MATCH_TOL_MM) {
      return mismatch("upper length", tool.upper_length_mm, width);
    }
  }
  if (Math.abs(tool.profile_width_mm -
        Math.max(tool.lower_length_mm, tool.upper_length_mm)) >
      HALFLAP_MATCH_TOL_MM) {
    return {
      error:
        `halflap bit profile width ${tool.profile_width_mm} mm is ` +
        `not the wider of lower length ${tool.lower_length_mm} mm ` +
        `/ upper length ${tool.upper_length_mm} mm — inconsistent ` +
        `bit set; record the real bit set`,
    };
  }
  if (tool.dia_mm / 2 - width <= 0.05) {
    return {
      error:
        `halflap bit dia ${tool.dia_mm} mm leaves bearing radius ` +
        `${(tool.dia_mm / 2 - width).toFixed(2)} mm against the ` +
        `${joint} lap length ${width} mm — the bit axis would ` +
        `sit inside the wall outline with no bearing on the ` +
        `wall; record a larger-dia halflap bit set`,
    };
  }
  // Corner records (v428halflapcorner): each
  // corner is a distinct span endpoint with a
  // corner termination, shared with a perpendicular
  // partner whose inward direction runs along this
  // span away from the corner (convex quadrant),
  // whose profile matches (same joint) or mates
  // with the measured clearance (mixed joint), seam
  // one lap length inward from both walls.
  let corners: HalflapCornerRecord[] | undefined;
  if (r.corners !== undefined) {
    if (!Array.isArray(r.corners) || r.corners.length < 1 ||
        r.corners.length > 2) {
      return {
        error:
          `corners ${JSON.stringify(r.corners)} is not one or two ` +
          `measured halflap corners — refusing to fly a ` +
          `guessed adjacent half-lap corner`,
      };
    }
    corners = [];
    const seenEnds = new Set<number>();
    for (const rawC of r.corners) {
      if (typeof rawC !== "object" || rawC === null ||
          Array.isArray(rawC)) {
        return { error: "halflap corner is not a measured record" };
      }
      const c = rawC as Record<string, unknown>;
      if (c.partner_joint !== "lower" && c.partner_joint !== "upper") {
        return {
          error:
            `corner partner_joint ${JSON.stringify(c.partner_joint)} ` +
            `is not a measured lower/upper partner — refusing ` +
            `to guess which half of the joint meets at the corner`,
        };
      }
      if (!pt(c.corner_mm) || !pt(c.seam_end_mm) ||
          !pt(c.partner_start_mm) || !pt(c.partner_end_mm) ||
          !pt(c.partner_normal_mm)) {
        return {
          error:
            "corner corner/seam_end/partner span/normal are not " +
            "measured [x,y] points — the corner geometry is part " +
            "of the design; re-plan from the STEP",
        };
      }
      for (const key of [
        "partner_width_mm", "partner_height_mm",
        "partner_thickness_mm",
      ] as const) {
        if (!finite(c[key]) || (c[key] as number) <= 0 ||
            (c[key] as number) > 1000) {
          return {
            error:
              `corner ${key} ${JSON.stringify(c[key])} is not a ` +
              `measured partner profile dimension`,
          };
        }
      }
      const corner = c.corner_mm;
      const endIdx = dist(corner, [sx, sy]) <= 0.05 ? 0
        : dist(corner, [ex, ey]) <= 0.05 ? 1 : -1;
      if (endIdx < 0 || seenEnds.has(endIdx)) {
        return {
          error:
            `halflap corner (${corner[0]},${corner[1]}) is ` +
            `not a distinct measured span endpoint ` +
            `(${sx},${sy})-(${ex},${ey}) — refusing to form a ` +
            `corner at a guessed point`,
        };
      }
      seenEnds.add(endIdx);
      if (term[endIdx] !== "corner") {
        return {
          error:
            `halflap corner (${corner[0]},${corner[1]}) ` +
            `sits on a ${term[endIdx]} termination — a partial ` +
            `step span cannot meet a partner at the corner; ` +
            `model the ${joint} lap to the corner or hand-cut ` +
            `it on a router table`,
        };
      }
      const pJoint = c.partner_joint;
      const pStart = c.partner_start_mm;
      const pEnd = c.partner_end_mm;
      const pNormal = c.partner_normal_mm;
      if (Math.min(dist(corner, pStart), dist(corner, pEnd)) > 0.05) {
        return {
          error:
            `corner partner span (${pStart[0]},${pStart[1]})-` +
            `(${pEnd[0]},${pEnd[1]}) does not share the corner ` +
            `(${corner[0]},${corner[1]}) — refusing to fly an ` +
            `adjacent edge that does not meet this one`,
        };
      }
      const pLen = dist(pStart, pEnd);
      if (!(pLen > 0) ||
          Math.abs(Math.hypot(pNormal[0], pNormal[1]) - 1) > 0.01 ||
          Math.abs(((pEnd[0] - pStart[0]) * pNormal[0] +
            (pEnd[1] - pStart[1]) * pNormal[1]) / pLen) > 0.01) {
        return {
          error:
            `corner partner normal (${pNormal[0]},${pNormal[1]}) ` +
            `is not the unit outward normal perpendicular to ` +
            `the partner span — refusing a guessed corner`,
        };
      }
      if (Math.abs(nx * pNormal[0] + ny * pNormal[1]) > 0.02) {
        return {
          error:
            `corner partner edge is non-perpendicular to this ` +
            `edge (outward normals (${nx},${ny}) and ` +
            `(${pNormal[0]},${pNormal[1]})) — only a ` +
            `perpendicular adjacent half-lap corner flies; ` +
            `hand-cut the corner on a router table`,
        };
      }
      const ownDir: [number, number] = endIdx === 0
        ? [(ex - sx) / spanDist, (ey - sy) / spanDist]
        : [(sx - ex) / spanDist, (sy - ey) / spanDist];
      const pFar = dist(corner, pStart) <= 0.05 ? pEnd : pStart;
      const pDir: [number, number] = [
        (pFar[0] - corner[0]) / pLen, (pFar[1] - corner[1]) / pLen,
      ];
      if ((-pNormal[0]) * ownDir[0] + (-pNormal[1]) * ownDir[1] < 0.98 ||
          (-nx) * pDir[0] + (-ny) * pDir[1] < 0.98) {
        return {
          error:
            `corner partner span does not leave the corner ` +
            `(${corner[0]},${corner[1]}) into the material ` +
            `quadrant of this edge — not a measured convex ` +
            `half-lap corner; re-plan from the STEP`,
        };
      }
      const pWidth = c.partner_width_mm as number;
      const pHeight = c.partner_height_mm as number;
      const pThickness = c.partner_thickness_mm as number;
      if (pThickness < pHeight * 0.35 - tol ||
          pThickness > pHeight * 0.65 + tol ||
          Math.abs(pHeight - height) > HALFLAP_MATCH_TOL_MM) {
        return {
          error:
            `corner partner profile lap length ${pWidth} mm ` +
            `height ${pHeight} mm lap thickness ` +
            `${pThickness} mm is not a measured partner ` +
            `half-lap on this board height ${height} mm — ` +
            `inconsistent halflap corner record; ` +
            `re-plan from the STEP`,
        };
      }
      if (pJoint === joint) {
        if (Math.abs(pWidth - width) > HALFLAP_MATCH_TOL_MM ||
            Math.abs(pThickness - thickness) >
              HALFLAP_MATCH_TOL_MM) {
          return {
            error:
              `corner partner ${pJoint} profile lap length ` +
              `${pWidth} mm lap thickness ${pThickness} mm ` +
              `mismatches this ${joint} profile lap length ` +
              `${width} mm lap thickness ${thickness} mm — ` +
              `mismatched profiles at a corner cannot form ` +
              `one joint; remodel both edges to one profile ` +
              `or hand-cut the corner on a router table`,
          };
        }
      } else if (!mating ||
          Math.abs(mating.partner_thickness_mm - pThickness) > tol ||
          Math.abs(mating.partner_width_mm - pWidth) > tol) {
        return {
          error:
            `corner partner ${pJoint} lap thickness ` +
            `${pThickness} mm lap length ${pWidth} mm carries ` +
            `no measured mating clearance against this ` +
            `${joint} lap — a mixed lower+upper corner flies ` +
            `only with measured clearance as modeled; ` +
            `re-plan from the STEP`,
        };
      }
      const seam = c.seam_end_mm;
      const seamWant: [number, number] = [
        corner[0] - nx * width - pNormal[0] * pWidth,
        corner[1] - ny * width - pNormal[1] * pWidth,
      ];
      if (dist(seam, seamWant) > 0.05) {
        return {
          error:
            `corner seam end (${seam[0]},${seam[1]}) is not ` +
            `the measured seam end ` +
            `(${seamWant[0].toFixed(2)},${seamWant[1].toFixed(2)}) ` +
            `one lap length inward from both walls — ` +
            `inconsistent halflap corner record; ` +
            `re-plan from the STEP`,
        };
      }
      corners.push({
        corner_mm: [corner[0], corner[1]],
        seam_end_mm: [seam[0], seam[1]],
        partner_joint: pJoint,
        partner_start_mm: [pStart[0], pStart[1]],
        partner_end_mm: [pEnd[0], pEnd[1]],
        partner_normal_mm: [pNormal[0], pNormal[1]],
        partner_width_mm: pWidth,
        partner_height_mm: pHeight,
        partner_thickness_mm: pThickness,
      });
    }
  }
  return {
    record: {
      joint,
      start_mm: [sx, sy],
      end_mm: [ex, ey],
      normal_mm: [nx, ny],
      termination: term as HalflapEdgeRecord["termination"],
      width_mm: width,
      height_mm: height,
      lap_thickness_mm: thickness,
      lap_depth_mm: depth,
      shoulder_offset_mm: shoulder,
      span_length_mm: span,
      face_z_mm: r.face_z_mm as number,
      ...(mating ? { mating } : {}),
      tool,
      tool_source: typeof r.tool_source === "string" ? r.tool_source : "",
      ...(r.edge === "bottom" ? { edge: "bottom" as const } : {}),
      ...(corners ? { corners } : {}),
    },
  };
}

/** Cross-record corner pairing check
 * (v428halflapcorner): every corner must have its
 * reciprocal partner record in the same set
 * (partner span/joint matching a record, that
 * record carrying the reciprocal corner naming
 * this span, partner profile matching the record
 * it names). A mixed lower+upper corner spans two
 * setups (lower side A, upper mirrored side B), so
 * the partner may match by measured signature
 * (joint/lap length/thickness/height/span length,
 * perpendicular normal) when its span lives in the
 * flipped frame; a same-setup partner matches by
 * exact span. A one-sided/asymmetric corner is
 * hostile — the pair flies together or not at
 * all. Returns an error sentence naming the
 * defect, or null when paired. */
export function halflapCornerPairingProblem(
  records: HalflapEdgeRecord[],
): string | null {
  const ptEq = (
    a: [number, number], b: [number, number],
  ): boolean => Math.hypot(a[0] - b[0], a[1] - b[1]) <= 0.05;
  const spanEq = (
    a0: [number, number], a1: [number, number],
    b0: [number, number], b1: [number, number],
  ): boolean =>
    (ptEq(a0, b0) && ptEq(a1, b1)) || (ptEq(a0, b1) && ptEq(a1, b0));
  for (const rec of records) {
    for (const c of rec.corners ?? []) {
      const pSpanLen = dist(c.partner_start_mm, c.partner_end_mm);
      const exact = records.find((o) => o !== rec &&
        o.joint === c.partner_joint &&
        spanEq(o.start_mm, o.end_mm,
          c.partner_start_mm, c.partner_end_mm));
      const partner = exact ?? records.find((o) => o !== rec &&
        o.joint === c.partner_joint &&
        Math.abs(o.span_length_mm - pSpanLen) <= 0.05 &&
        Math.abs(o.width_mm - c.partner_width_mm) <=
          HALFLAP_MATCH_TOL_MM &&
        Math.abs(o.lap_thickness_mm - c.partner_thickness_mm) <=
          HALFLAP_MATCH_TOL_MM &&
        Math.abs(o.height_mm - c.partner_height_mm) <=
          HALFLAP_MATCH_TOL_MM &&
        Math.abs(o.normal_mm[0] * rec.normal_mm[0] +
          o.normal_mm[1] * rec.normal_mm[1]) <= 0.02);
      if (!partner) {
        return (
          `halflap corner (${c.corner_mm[0]},` +
          `${c.corner_mm[1]}) names partner ${c.partner_joint} ` +
          `span (${c.partner_start_mm[0]},` +
          `${c.partner_start_mm[1]})-(${c.partner_end_mm[0]},` +
          `${c.partner_end_mm[1]}) but no partner halflap ` +
          `record carries that span — the corner pair flies ` +
          `together or not at all; re-plan from the STEP`
        );
      }
      const reciprocal = (partner.corners ?? []).some((pc) => {
        if (pc.partner_joint !== rec.joint) return false;
        if (spanEq(pc.partner_start_mm, pc.partner_end_mm,
            rec.start_mm, rec.end_mm)) {
          return !exact || ptEq(pc.corner_mm, c.corner_mm);
        }
        return Math.abs(
            dist(pc.partner_start_mm, pc.partner_end_mm) -
            rec.span_length_mm) <= 0.05 &&
          Math.abs(pc.partner_width_mm - rec.width_mm) <=
            HALFLAP_MATCH_TOL_MM &&
          Math.abs(pc.partner_thickness_mm -
            rec.lap_thickness_mm) <= HALFLAP_MATCH_TOL_MM &&
          Math.abs(pc.partner_height_mm - rec.height_mm) <=
            HALFLAP_MATCH_TOL_MM;
      });
      if (!reciprocal) {
        return (
          `halflap corner (${c.corner_mm[0]},` +
          `${c.corner_mm[1]}) is asymmetric: the partner ` +
          `${partner.joint} edge span ` +
          `(${partner.start_mm[0]},${partner.start_mm[1]})-` +
          `(${partner.end_mm[0]},${partner.end_mm[1]}) carries ` +
          `no reciprocal corner record — the corner pair ` +
          `flies together or not at all; re-plan from the STEP`
        );
      }
      if (Math.abs(partner.width_mm - c.partner_width_mm) >
            HALFLAP_MATCH_TOL_MM ||
          Math.abs(partner.height_mm - c.partner_height_mm) >
            HALFLAP_MATCH_TOL_MM ||
          Math.abs(partner.lap_thickness_mm -
            c.partner_thickness_mm) > HALFLAP_MATCH_TOL_MM ||
          (exact !== undefined &&
            (Math.abs(partner.normal_mm[0] -
              c.partner_normal_mm[0]) > 0.01 ||
            Math.abs(partner.normal_mm[1] -
              c.partner_normal_mm[1]) > 0.01))) {
        return (
          `halflap corner partner ${partner.joint} profile ` +
          `lap length ${partner.width_mm} mm height ` +
          `${partner.height_mm} mm lap thickness ` +
          `${partner.lap_thickness_mm} mm mismatches the ` +
          `corner record partner lap length ` +
          `${c.partner_width_mm} mm height ` +
          `${c.partner_height_mm} mm lap thickness ` +
          `${c.partner_thickness_mm} mm at corner ` +
          `(${c.corner_mm[0]},${c.corner_mm[1]}) — ` +
          `mismatched corner profiles cannot form one joint; ` +
          `re-plan from the STEP`
        );
      }
    }
  }
  return null;
}

type HalflapShape = Pick<
  HalflapEdgeRecord,
  "joint" | "width_mm" | "height_mm" | "lap_thickness_mm" |
  "lap_depth_mm"
>;

/** Lap waste height interval [lo,hi] above the tip
 * plane in the setup frame (lower: above the lap
 * face; upper in its flipped frame: same form). */
export function halflapBandIntervalsMm(
  rec: HalflapShape,
): [number, number][] {
  return [[rec.lap_thickness_mm, rec.height_mm]];
}

/** Void height intervals above the tip plane at
 * inward offset o from the wall outline: the
 * lap-depth waste band inside the lap length.
 * Empty past the shoulder. The lap material
 * below the band and the board past the shoulder
 * stay intended material, so cutting them reads
 * gouge/oopsie. */
export function halflapVoidIntervalsAtOffsetMm(
  rec: HalflapShape,
  o: number,
): [number, number][] {
  if (o >= rec.width_mm || o < 0) return [];
  return halflapBandIntervalsMm(rec);
}

/** Profile offset from the wall outline at height
 * h above the tip plane: width inside the waste
 * band (the disc reaches the shoulder), 0 outside
 * it (the bearing tangent at the wall outline
 * preserves the lap). */
export function halflapOffsetAtHeightMm(
  rec: HalflapShape,
  h: number,
): number {
  const inVoid = halflapVoidIntervalsAtOffsetMm(rec, 0)
    .some(([lo, hi]) => h >= lo && h < hi);
  return inVoid ? rec.width_mm : 0;
}

/** Project a point onto the halflap band:
 * along-span parameter t and inward offset from
 * the wall outline. */
export function halflapBandProjectionMm(
  rec: Pick<HalflapEdgeRecord, "start_mm" | "end_mm" |
    "normal_mm" | "span_length_mm">,
  x: number,
  y: number,
): { along: number; offset: number } {
  const [sx, sy] = rec.start_mm;
  const len = Math.max(rec.span_length_mm, 1e-9);
  const ux = (rec.end_mm[0] - sx) / len;
  const uy = (rec.end_mm[1] - sy) / len;
  const dx = x - sx;
  const dy = y - sy;
  return {
    along: dx * ux + dy * uy,
    offset: -(dx * rec.normal_mm[0] + dy * rec.normal_mm[1]),
  };
}

/** Upper void floor height at offset o (lap face
 * height inside the lap length; height past the
 * shoulder where no void reaches the face). */
export function halflapUpperHeightAtOffsetMm(
  rec: HalflapShape, o: number,
): number {
  const iv = halflapVoidIntervalsAtOffsetMm(rec, o);
  const upper = iv[iv.length - 1];
  return upper && upper[1] >= rec.height_mm ? upper[0] : rec.height_mm;
}

/** Lower void ceiling height at offset o (0: the
 * waste band never starts at the tip plane — lap
 * material stands below it). */
export function halflapLowerHeightAtOffsetMm(
  rec: HalflapShape, o: number,
): number {
  const iv = halflapVoidIntervalsAtOffsetMm(rec, o);
  const lower = iv[0];
  return lower && lower[0] <= 0 ? lower[1] : 0;
}
