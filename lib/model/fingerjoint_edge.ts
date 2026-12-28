// Modeled finger/box joint edge
// (v428fingerjointedge) — one definition of the
// measured record and its validation, consumed by
// the classifier, the planner, the generator, the
// side-B synthesis, and the sim alike. Never fork
// these rules: a record the classifier emits is
// exactly the record the generator flies and the
// sim declares, and a hostile record (tool set
// mismatching the measured pins/sockets, cheeks/
// lips inconsistent with count/pitch/centre,
// mating clearance arithmetic wrong or
// interfering, a partial step span the disc
// envelope would overcut) is no record everywhere
// — named, never guessed.
//
// Joint geometry: a straight outer edge of a board
// (height = board thickness) carrying either
// alternating pins (count >= 2 bands of pin
// thickness at uniform pitch protruding width
// from the wall outline — the pin tip line —
// first pin centre at centre_offset from the tip
// plane, face/tip cheeks either side; void is
// every band between/around the pins inside the
// protrusion) or the mating sockets (count >= 2
// channels of socket width at uniform pitch depth
// from the wall outline — the socket mouth line —
// first socket centre at centre_offset, face/tip
// lips either side; void is the channel bands
// inside the depth). Profile coordinates are
// (offset inward from the wall outline, height
// from the tip plane toward the face): height =
// tip_cheek + band + (count-1)*pitch + face_cheek,
// centre_offset = tip_cheek + band/2, pitch > band
// (a positive gap between pins / land between
// sockets). When pins and sockets measure on the
// same part and face, the mating record carries
// the measured clearance (socket width - pin
// thickness), depth clearance (socket depth - pin
// protrusion) and centre mismatch (worst band
// centre offset incl pitch drift); boards mate
// only when clearance > 0, depth clearance >= 0
// and centre mismatch <= clearance/2 — otherwise
// the joint is named not flown, never flown on
// hope. Distinct from tongue-and-groove ownership
// (exactly one band — multi-band pre-empts its
// partial claim, single-band is never claimed
// here), from rebate/step ownership and from
// scotia/cove/bead form edges (cylindrical
// profiles — this joint is planar stepped) —
// verify-first, none of those opt-ins claim it
// correctly, and it is never double-flown. Flown
// in ONE contour pass per edge with a recorded
// fingerjoint bit set (pin bit: discs at the void
// bands; socket bit: discs at the channel bands)
// whose pin thickness / socket width / protrusion
// / depth / count / pitch / centres / profile
// height match the measured joint; the bit axis
// rides outside the wall outline by the bearing
// radius (dia/2 - width > 0), tip at the tip
// plane, so the rotating envelope radius at
// height h is bearing + width inside a void band
// and bearing outside it, cutting exactly the
// modeled void/channel bands and preserving
// pin/socket surfaces. All dimensions are measured
// from the solid or recorded tool data — never
// invented. A bottom record (edge="bottom") flies
// only in the side-B flip setup, mirrored through
// the flip datum; heights measure from the tip
// plane toward the face exactly as a top record
// measures them.

/** Tool/profile match tolerance (mm). */
export const FINGERJOINT_MATCH_TOL_MM = 0.05;
/** Minimum land between a flown fingerjoint band
 * and a neighbour feature (mm). */
export const FINGERJOINT_MIN_LAND_MM = 1.5;

/** The recorded fingerjoint bit set (config or
 * crib): maximum diameter plus the joint form it
 * cuts. profile_width_mm is the wider of pin
 * protrusion / socket depth (the crib W field). */
export interface FingerjointBitRecord {
  dia_mm: number;
  profile_width_mm: number;
  profile_height_mm: number;
  pin_thickness_mm: number;
  socket_width_mm: number;
  pin_protrusion_mm: number;
  socket_depth_mm: number;
  pin_count: number;
  pitch_mm: number;
  pin_centre_offset_mm: number;
  socket_centre_offset_mm: number;
}

/** Measured mating clearance against the partner
 * edge on the same part/face. */
export interface FingerjointMatingRecord {
  clearance_mm: number;
  depth_clearance_mm: number;
  centre_mismatch_mm: number;
  /** Partner edge measured dims the clearance was
   * derived from (validator recomputes). */
  partner_band_mm: number;
  partner_width_mm: number;
  partner_centre_offset_mm: number;
  partner_pitch_mm: number;
  partner_count: number;
}

/** One measured corner on a fingerjoint record
 * (v428fingerjointcorner): this span endpoint is
 * the shared corner with a perpendicular partner
 * pins/sockets edge whose measured span/normal/
 * joint/profile/count/pitch are recorded here.
 * seam_end_mm is the inner corner of the corner
 * square (corner + own inward x width + partner
 * inward x partner width). A same-joint partner
 * profile must match this edge; a mixed partner
 * must mate with the measured clearance in the
 * mating record. */
export interface FingerjointCornerRecord {
  corner_mm: [number, number];
  seam_end_mm: [number, number];
  partner_joint: "pins" | "sockets";
  partner_start_mm: [number, number];
  partner_end_mm: [number, number];
  partner_normal_mm: [number, number];
  partner_width_mm: number;
  partner_height_mm: number;
  partner_band_mm: number;
  partner_count: number;
  partner_pitch_mm: number;
  partner_centre_offset_mm: number;
  partner_face_cheek_mm: number;
  partner_tip_cheek_mm: number;
}

/** The measured pins/sockets record on a
 * FINGERPINS/FINGERSOCKETS layer
 * (est.fingerjoint). Start/end are the span
 * endpoints on the wall outline in the side-A part
 * frame; a bottom record mirrors with its layer
 * into the flipped frame. normal_mm is the
 * outward unit normal. */
export interface FingerjointEdgeRecord {
  joint: "pins" | "sockets";
  start_mm: [number, number];
  end_mm: [number, number];
  normal_mm: [number, number];
  termination: ["corner" | "step", "corner" | "step"];
  /** Pin protrusion / socket depth. */
  width_mm: number;
  /** Board thickness (profile height). */
  height_mm: number;
  /** Pin thickness / socket channel width. */
  band_width_mm: number;
  /** Pin/socket band count (>= 2). */
  count: number;
  /** Band centre pitch across the thickness. */
  pitch_mm: number;
  /** First band centre height from the tip plane. */
  centre_offset_mm: number;
  /** Cheek/lip thickness on the face side. */
  face_cheek_mm: number;
  /** Cheek/lip thickness on the tip-plane side. */
  tip_cheek_mm: number;
  span_length_mm: number;
  face_z_mm: number;
  mating?: FingerjointMatingRecord;
  tool: FingerjointBitRecord;
  tool_source: string;
  edge?: "bottom";
  /** Measured corners (adjacent perpendicular
   * pins/sockets partner at a span endpoint), one
   * per corner endpoint; absent = no adjacent
   * partner. */
  corners?: FingerjointCornerRecord[];
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const pt = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every(finite);
const dist = (a: [number, number], b: [number, number]): number =>
  Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Worst band-centre mismatch between two patterns
 * (first centre + pitch drift over count bands). */
export function fingerjointCentreMismatchMm(
  centreA: number, pitchA: number,
  centreB: number, pitchB: number, count: number,
): number {
  let worst = 0;
  for (let i = 0; i < count; i++) {
    worst = Math.max(worst,
      Math.abs((centreA + i * pitchA) - (centreB + i * pitchB)));
  }
  return worst;
}

/** Validate a stored fingerjoint record. Returns
 * the record or an error sentence naming the
 * defect. Consistency is exact: span length is the
 * measured endpoint distance, normal is the unit
 * outward normal perpendicular to the span,
 * height = tip_cheek + band + (count-1)*pitch +
 * face_cheek, centre_offset = tip_cheek + band/2,
 * count >= 2, pitch > band, cheeks/lips positive,
 * neither termination a partial step, mating
 * clearance (when present) mates, and the recorded
 * bit set matches the measured joint with a
 * positive bearing radius. */
export function validateFingerjointEdgeRecord(
  raw: unknown,
): { record: FingerjointEdgeRecord } | { error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { error: "no est.fingerjoint record" };
  }
  const r = raw as Record<string, unknown>;
  if (r.joint !== "pins" && r.joint !== "sockets") {
    return {
      error:
        `joint ${JSON.stringify(r.joint)} is not a measured ` +
        `pins/sockets edge — refusing to guess which half ` +
        `of the joint flies`,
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
        `partial ${joint} span with a step termination into a ` +
        `sharp remainder — the fingerjoint disc envelope ` +
        `would overcut the remainder past the measured span ` +
        `end; model the ${joint} to the corners or hand-cut ` +
        `it on a router table after the CNC cut`,
    };
  }
  for (const key of [
    "width_mm", "height_mm", "band_width_mm", "pitch_mm",
    "centre_offset_mm", "face_cheek_mm", "tip_cheek_mm",
    "span_length_mm", "face_z_mm",
  ] as const) {
    if (!finite(r[key])) return { error: `${key} is not a finite number` };
  }
  if (!finite(r.count) || !Number.isInteger(r.count) ||
      (r.count as number) < 2 || (r.count as number) > 64) {
    return {
      error:
        `count ${JSON.stringify(r.count)} is not a measured ` +
        `pin/socket count >= 2 — a single band is a ` +
        `tongue-and-groove joint, not a finger joint`,
    };
  }
  const count = r.count as number;
  const width = r.width_mm as number;
  const height = r.height_mm as number;
  const band = r.band_width_mm as number;
  const pitch = r.pitch_mm as number;
  const centre = r.centre_offset_mm as number;
  const faceCheek = r.face_cheek_mm as number;
  const tipCheek = r.tip_cheek_mm as number;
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
        `fingerjoint bit to a guessed side of the wall`,
    };
  }
  if (!(width > 0) || width > 1000 || !(height > 0) || height > 1000 ||
      !(band > 0) || band > 1000 || !(pitch > band + 0.05) ||
      pitch > 1000 ||
      !(faceCheek > 0) || faceCheek > 1000 ||
      !(tipCheek > 0) || tipCheek > 1000) {
    return {
      error:
        `${joint} width ${width} mm / height ${height} mm / ` +
        `band width ${band} mm / pitch ${pitch} mm / ` +
        `face cheek ${faceCheek} mm / tip cheek ${tipCheek} mm ` +
        `is not a measured finger joint (pitch must clear the ` +
        `band with a positive gap/land, a zero cheek/lip is ` +
        `not a finger joint)`,
    };
  }
  const tol = 0.06;
  if (Math.abs(height -
        (tipCheek + band + (count - 1) * pitch + faceCheek)) > tol ||
      Math.abs(centre - (tipCheek + band / 2)) > tol) {
    return {
      error:
        `centre offset ${centre} mm / band width ${band} mm / ` +
        `count ${count} / pitch ${pitch} mm / ` +
        `face cheek ${faceCheek} mm / tip cheek ${tipCheek} mm / ` +
        `height ${height} mm are not the measured ${joint} ` +
        `profile (height = tip cheek + band + (count-1)*pitch ` +
        `+ face cheek, centre = tip cheek + band/2) — ` +
        `inconsistent fingerjoint record; re-plan from the STEP`,
    };
  }
  let mating: FingerjointMatingRecord | undefined;
  if (r.mating !== undefined) {
    const m = r.mating as Record<string, unknown>;
    if (typeof m !== "object" || m === null || Array.isArray(m) ||
        !finite(m.clearance_mm) || !finite(m.depth_clearance_mm) ||
        !finite(m.centre_mismatch_mm) ||
        !finite(m.partner_band_mm) || !finite(m.partner_width_mm) ||
        !finite(m.partner_centre_offset_mm) ||
        !finite(m.partner_pitch_mm) || !finite(m.partner_count)) {
      return {
        error:
          "mating clearance record is not measured clearance / " +
          "depth clearance / centre mismatch — refusing to fly " +
          "a joint whose mating clearance is guessed",
      };
    }
    mating = {
      clearance_mm: m.clearance_mm as number,
      depth_clearance_mm: m.depth_clearance_mm as number,
      centre_mismatch_mm: m.centre_mismatch_mm as number,
      partner_band_mm: m.partner_band_mm as number,
      partner_width_mm: m.partner_width_mm as number,
      partner_centre_offset_mm: m.partner_centre_offset_mm as number,
      partner_pitch_mm: m.partner_pitch_mm as number,
      partner_count: m.partner_count as number,
    };
    if (mating.partner_count !== count) {
      return {
        error:
          `mating partner count ${mating.partner_count} does not ` +
          `match the measured ${joint} count ${count} — the pins ` +
          `cannot mate sockets of a different count; remodel ` +
          `the joint so pin and socket counts match`,
      };
    }
    const derivedClearance = joint === "pins"
      ? mating.partner_band_mm - band
      : band - mating.partner_band_mm;
    const derivedDepth = joint === "pins"
      ? mating.partner_width_mm - width
      : width - mating.partner_width_mm;
    const derivedMismatch = fingerjointCentreMismatchMm(
      centre, pitch,
      mating.partner_centre_offset_mm, mating.partner_pitch_mm, count);
    if (Math.abs(mating.clearance_mm - derivedClearance) > tol ||
        Math.abs(mating.depth_clearance_mm - derivedDepth) > tol ||
        Math.abs(mating.centre_mismatch_mm - derivedMismatch) > tol) {
      return {
        error:
          `mating clearance ${mating.clearance_mm} mm / depth ` +
          `clearance ${mating.depth_clearance_mm} mm / centre ` +
          `mismatch ${mating.centre_mismatch_mm} mm is not the ` +
          `measured clearance against partner band ` +
          `${mating.partner_band_mm} mm width ` +
          `${mating.partner_width_mm} mm centre offset ` +
          `${mating.partner_centre_offset_mm} mm pitch ` +
          `${mating.partner_pitch_mm} mm count ` +
          `${mating.partner_count} — inconsistent ` +
          `fingerjoint record; re-plan from the STEP`,
      };
    }
    if (!(mating.clearance_mm > 0) ||
        mating.depth_clearance_mm < -tol ||
        mating.centre_mismatch_mm < 0 ||
        mating.centre_mismatch_mm > mating.clearance_mm / 2 + tol) {
      return {
        error:
          `mating clearance ${mating.clearance_mm} mm / depth ` +
          `clearance ${mating.depth_clearance_mm} mm / centre ` +
          `mismatch ${mating.centre_mismatch_mm} mm does not ` +
          `mate — interference, bottoming, or centre mismatch ` +
          `beyond half the clearance; remodel the joint so the ` +
          `pins fit the sockets with measured clearance`,
      };
    }
  }
  const toolRaw = r.tool;
  if (typeof toolRaw !== "object" || toolRaw === null ||
      Array.isArray(toolRaw)) {
    return {
      error:
        "no recorded fingerjoint bit set in the record — tool " +
        "data is never invented; record a fingerjoint bit set " +
        "in config or the tool crib",
    };
  }
  const t = toolRaw as Record<string, unknown>;
  for (const key of [
    "dia_mm", "profile_width_mm", "profile_height_mm",
    "pin_thickness_mm", "socket_width_mm",
    "pin_protrusion_mm", "socket_depth_mm",
    "pitch_mm", "pin_centre_offset_mm",
    "socket_centre_offset_mm",
  ] as const) {
    if (!finite(t[key]) || (t[key] as number) <= 0 ||
        (t[key] as number) > 1000) {
      return {
        error:
          `fingerjoint bit ${key} ${JSON.stringify(t[key])} is ` +
          `not a recorded fingerjoint bit dimension — tool ` +
          `data is never invented`,
      };
    }
  }
  if (!finite(t.pin_count) || !Number.isInteger(t.pin_count) ||
      (t.pin_count as number) < 2) {
    return {
      error:
        `fingerjoint bit pin_count ${JSON.stringify(t.pin_count)} ` +
        `is not a recorded fingerjoint bit count >= 2 — tool ` +
        `data is never invented`,
    };
  }
  const tool: FingerjointBitRecord = {
    dia_mm: t.dia_mm as number,
    profile_width_mm: t.profile_width_mm as number,
    profile_height_mm: t.profile_height_mm as number,
    pin_thickness_mm: t.pin_thickness_mm as number,
    socket_width_mm: t.socket_width_mm as number,
    pin_protrusion_mm: t.pin_protrusion_mm as number,
    socket_depth_mm: t.socket_depth_mm as number,
    pin_count: t.pin_count as number,
    pitch_mm: t.pitch_mm as number,
    pin_centre_offset_mm: t.pin_centre_offset_mm as number,
    socket_centre_offset_mm: t.socket_centre_offset_mm as number,
  };
  // The bit set itself must mate: socket width
  // clears pin thickness, socket depth clears pin
  // protrusion, pin/socket centres align within
  // half the clearance — an inconsistent set cuts
  // a joint that cannot mate.
  const bitClearance = tool.socket_width_mm - tool.pin_thickness_mm;
  if (!(bitClearance > 0) ||
      tool.socket_depth_mm < tool.pin_protrusion_mm - tol ||
      Math.abs(tool.socket_centre_offset_mm -
        tool.pin_centre_offset_mm) > bitClearance / 2 + tol) {
    return {
      error:
        `fingerjoint bit set pin thickness ` +
        `${tool.pin_thickness_mm} mm socket width ` +
        `${tool.socket_width_mm} mm pin protrusion ` +
        `${tool.pin_protrusion_mm} mm socket depth ` +
        `${tool.socket_depth_mm} mm pin centre offset ` +
        `${tool.pin_centre_offset_mm} mm socket centre offset ` +
        `${tool.socket_centre_offset_mm} mm does not mate — ` +
        `interference, bottoming, or centre mismatch beyond ` +
        `half the clearance; record the real bit set`,
    };
  }
  const mismatch = (
    what: string, toolV: number, measV: number,
  ): { error: string } => ({
    error:
      `fingerjoint bit ${what} ${toolV} mm does not match ` +
      `the measured ${joint} ${what} ${measV} mm — profile ` +
      `mismatch, the bit would cut a different joint than ` +
      `modeled; record a matching fingerjoint bit set or ` +
      `remodel the joint`,
  });
  if (Math.abs(tool.profile_height_mm - height) > FINGERJOINT_MATCH_TOL_MM) {
    return mismatch("profile height", tool.profile_height_mm, height);
  }
  if (tool.pin_count !== count) {
    return {
      error:
        `fingerjoint bit pin count ${tool.pin_count} does not ` +
        `match the measured ${joint} count ${count} — count ` +
        `mismatch, the bit would cut a different joint than ` +
        `modeled; record a matching fingerjoint bit set or ` +
        `remodel the joint`,
    };
  }
  if (Math.abs(tool.pitch_mm - pitch) > FINGERJOINT_MATCH_TOL_MM) {
    return mismatch("pitch", tool.pitch_mm, pitch);
  }
  if (joint === "pins") {
    if (Math.abs(tool.pin_thickness_mm - band) > FINGERJOINT_MATCH_TOL_MM) {
      return mismatch("pin thickness", tool.pin_thickness_mm, band);
    }
    if (Math.abs(tool.pin_protrusion_mm - width) > FINGERJOINT_MATCH_TOL_MM) {
      return mismatch("pin protrusion", tool.pin_protrusion_mm, width);
    }
    if (Math.abs(tool.pin_centre_offset_mm - centre) >
        FINGERJOINT_MATCH_TOL_MM) {
      return mismatch("pin centre offset", tool.pin_centre_offset_mm, centre);
    }
  } else {
    if (Math.abs(tool.socket_width_mm - band) > FINGERJOINT_MATCH_TOL_MM) {
      return mismatch("socket width", tool.socket_width_mm, band);
    }
    if (Math.abs(tool.socket_depth_mm - width) > FINGERJOINT_MATCH_TOL_MM) {
      return mismatch("socket depth", tool.socket_depth_mm, width);
    }
    if (Math.abs(tool.socket_centre_offset_mm - centre) >
        FINGERJOINT_MATCH_TOL_MM) {
      return mismatch(
        "socket centre offset", tool.socket_centre_offset_mm, centre);
    }
  }
  if (Math.abs(tool.profile_width_mm -
        Math.max(tool.pin_protrusion_mm, tool.socket_depth_mm)) >
      FINGERJOINT_MATCH_TOL_MM) {
    return {
      error:
        `fingerjoint bit profile width ${tool.profile_width_mm} mm ` +
        `is not the wider of pin protrusion ` +
        `${tool.pin_protrusion_mm} mm / socket depth ` +
        `${tool.socket_depth_mm} mm — inconsistent bit set; ` +
        `record the real bit set`,
    };
  }
  if (tool.dia_mm / 2 - width <= 0.05) {
    return {
      error:
        `fingerjoint bit dia ${tool.dia_mm} mm leaves bearing ` +
        `radius ${(tool.dia_mm / 2 - width).toFixed(2)} mm ` +
        `against the ${joint} width ${width} mm — the bit axis ` +
        `would sit inside the wall outline with no bearing on ` +
        `the wall; record a larger-dia fingerjoint bit set`,
    };
  }

  // Corner records (v428fingerjointcorner): each
  // corner is a distinct span endpoint with a corner
  // termination, shared with a perpendicular partner
  // whose inward direction runs along this span away
  // from the corner (convex quadrant), whose profile
  // matches (same joint) or mates with the measured
  // clearance (mixed joint), seam one band width
  // inward from both walls.
  let corners: FingerjointCornerRecord[] | undefined;
  if (r.corners !== undefined) {
    if (!Array.isArray(r.corners) || r.corners.length < 1 ||
        r.corners.length > 2) {
      return {
        error:
          `corners ${JSON.stringify(r.corners)} is not one or two ` +
          `measured fingerjoint corners — refusing to fly a ` +
          `guessed adjacent pins/sockets corner`,
      };
    }
    corners = [];
    const seenEnds = new Set<number>();
    for (const rawC of r.corners) {
      if (typeof rawC !== "object" || rawC === null ||
          Array.isArray(rawC)) {
        return { error: "fingerjoint corner is not a measured record" };
      }
      const c = rawC as Record<string, unknown>;
      if (c.partner_joint !== "pins" && c.partner_joint !== "sockets") {
        return {
          error:
            `corner partner_joint ${JSON.stringify(c.partner_joint)} ` +
            `is not a measured pins/sockets partner — refusing ` +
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
        "partner_width_mm", "partner_height_mm", "partner_band_mm",
        "partner_pitch_mm", "partner_centre_offset_mm",
        "partner_face_cheek_mm", "partner_tip_cheek_mm",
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
      if (!finite(c.partner_count) ||
          !Number.isInteger(c.partner_count) ||
          (c.partner_count as number) < 2 ||
          (c.partner_count as number) > 64) {
        return {
          error:
            `corner partner_count ${JSON.stringify(c.partner_count)} ` +
            `is not a measured partner pin/socket count >= 2`,
        };
      }
      const corner = c.corner_mm;
      const endIdx = dist(corner, [sx, sy]) <= 0.05 ? 0
        : dist(corner, [ex, ey]) <= 0.05 ? 1 : -1;
      if (endIdx < 0 || seenEnds.has(endIdx)) {
        return {
          error:
            `fingerjoint corner (${corner[0]},${corner[1]}) is ` +
            `not a distinct measured span endpoint ` +
            `(${sx},${sy})-(${ex},${ey}) — refusing to form a ` +
            `corner at a guessed point`,
        };
      }
      seenEnds.add(endIdx);
      if (term[endIdx] !== "corner") {
        return {
          error:
            `fingerjoint corner (${corner[0]},${corner[1]}) ` +
            `sits on a ${term[endIdx]} termination — a partial ` +
            `step span cannot meet a partner at the corner; ` +
            `model the ${joint} to the corner or hand-cut it ` +
            `on a router table`,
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
            `perpendicular adjacent pins/sockets corner ` +
            `flies; hand-cut the corner on a router table`,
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
            `pins/sockets corner; re-plan from the STEP`,
        };
      }
      const pWidth = c.partner_width_mm as number;
      const pHeight = c.partner_height_mm as number;
      const pBand = c.partner_band_mm as number;
      const pCount = c.partner_count as number;
      const pPitch = c.partner_pitch_mm as number;
      const pCentre = c.partner_centre_offset_mm as number;
      const pFace = c.partner_face_cheek_mm as number;
      const pTip = c.partner_tip_cheek_mm as number;
      if (Math.abs(pHeight -
            (pTip + pBand + (pCount - 1) * pPitch + pFace)) > tol ||
          Math.abs(pCentre - (pTip + pBand / 2)) > tol ||
          !(pPitch > pBand + 0.05) ||
          Math.abs(pHeight - height) > FINGERJOINT_MATCH_TOL_MM) {
        return {
          error:
            `corner partner profile width ${pWidth} mm height ` +
            `${pHeight} mm band ${pBand} mm count ${pCount} ` +
            `pitch ${pPitch} mm centre offset ${pCentre} mm ` +
            `face cheek/lip ${pFace} mm tip cheek/lip ` +
            `${pTip} mm is not a measured partner joint on ` +
            `this board height ${height} mm — inconsistent ` +
            `fingerjoint corner record; re-plan from the STEP`,
        };
      }
      if (pJoint === joint) {
        if (Math.abs(pWidth - width) > FINGERJOINT_MATCH_TOL_MM ||
            Math.abs(pBand - band) > FINGERJOINT_MATCH_TOL_MM ||
            pCount !== count ||
            Math.abs(pPitch - pitch) > FINGERJOINT_MATCH_TOL_MM ||
            Math.abs(pCentre - centre) > FINGERJOINT_MATCH_TOL_MM ||
            Math.abs(pFace - faceCheek) > FINGERJOINT_MATCH_TOL_MM ||
            Math.abs(pTip - tipCheek) > FINGERJOINT_MATCH_TOL_MM) {
          return {
            error:
              `corner partner ${pJoint} profile width ${pWidth} ` +
              `mm band ${pBand} mm count ${pCount} pitch ` +
              `${pPitch} mm centre offset ${pCentre} mm face ` +
              `cheek/lip ${pFace} mm tip cheek/lip ${pTip} mm ` +
              `mismatches this ${joint} profile width ${width} ` +
              `mm band ${band} mm count ${count} pitch ` +
              `${pitch} mm centre offset ${centre} mm face ` +
              `cheek/lip ${faceCheek} mm tip cheek/lip ` +
              `${tipCheek} mm — mismatched profiles at a ` +
              `corner cannot form one joint; remodel both ` +
              `edges to one profile or hand-cut the corner on ` +
              `a router table`,
          };
        }
      } else if (!mating ||
          Math.abs(mating.partner_band_mm - pBand) > tol ||
          Math.abs(mating.partner_width_mm - pWidth) > tol ||
          Math.abs(mating.partner_centre_offset_mm - pCentre) > tol ||
          Math.abs(mating.partner_pitch_mm - pPitch) > tol ||
          mating.partner_count !== pCount) {
        return {
          error:
            `corner partner ${pJoint} band ${pBand} mm width ` +
            `${pWidth} mm count ${pCount} pitch ${pPitch} mm ` +
            `centre offset ${pCentre} mm carries no measured ` +
            `mating clearance against this ${joint} — a mixed ` +
            `pins+sockets corner flies only with measured ` +
            `clearance as modeled; re-plan from the STEP`,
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
            `one band width inward from both walls — ` +
            `inconsistent fingerjoint corner record; ` +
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
        partner_band_mm: pBand,
        partner_count: pCount,
        partner_pitch_mm: pPitch,
        partner_centre_offset_mm: pCentre,
        partner_face_cheek_mm: pFace,
        partner_tip_cheek_mm: pTip,
      });
    }
  }
  if (r.edge !== undefined && r.edge !== "bottom") {
    return {
      error:
        `edge ${JSON.stringify(r.edge)} is not a measured face ` +
        `(absent = top face, "bottom" = bottom face side-B) — ` +
        `refusing to guess which setup flies the ${joint} edge`,
    };
  }
  return {
    record: {
      joint,
      start_mm: [sx, sy],
      end_mm: [ex, ey],
      normal_mm: [nx, ny],
      termination: term as FingerjointEdgeRecord["termination"],
      width_mm: width,
      height_mm: height,
      band_width_mm: band,
      count,
      pitch_mm: pitch,
      centre_offset_mm: centre,
      face_cheek_mm: faceCheek,
      tip_cheek_mm: tipCheek,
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
 * (v428fingerjointcorner): every corner must have
 * its reciprocal partner record in the same set
 * (same face, partner span/joint matching a record,
 * that record carrying the reciprocal corner at the
 * same corner naming this span, partner profile
 * matching the record it names). A one-sided/
 * asymmetric corner is hostile — the pair flies
 * together or not at all. Returns an error sentence
 * naming the defect, or null when paired. */
export function fingerjointCornerPairingProblem(
  records: FingerjointEdgeRecord[],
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
      const partner = records.find((o) => o !== rec &&
        (o.edge ?? "top") === (rec.edge ?? "top") &&
        o.joint === c.partner_joint &&
        spanEq(o.start_mm, o.end_mm,
          c.partner_start_mm, c.partner_end_mm));
      if (!partner) {
        return (
          `fingerjoint corner (${c.corner_mm[0]},` +
          `${c.corner_mm[1]}) names partner ${c.partner_joint} ` +
          `span (${c.partner_start_mm[0]},` +
          `${c.partner_start_mm[1]})-(${c.partner_end_mm[0]},` +
          `${c.partner_end_mm[1]}) but no partner fingerjoint ` +
          `record carries that span — the corner pair flies ` +
          `together or not at all; re-plan from the STEP`
        );
      }
      const reciprocal = (partner.corners ?? []).some((pc) =>
        ptEq(pc.corner_mm, c.corner_mm) &&
        pc.partner_joint === rec.joint &&
        spanEq(pc.partner_start_mm, pc.partner_end_mm,
          rec.start_mm, rec.end_mm));
      if (!reciprocal) {
        return (
          `fingerjoint corner (${c.corner_mm[0]},` +
          `${c.corner_mm[1]}) is asymmetric: the partner ` +
          `${partner.joint} edge span ` +
          `(${partner.start_mm[0]},${partner.start_mm[1]})-` +
          `(${partner.end_mm[0]},${partner.end_mm[1]}) carries ` +
          `no reciprocal corner record — the corner pair ` +
          `flies together or not at all; re-plan from the STEP`
        );
      }
      if (Math.abs(partner.width_mm - c.partner_width_mm) >
            FINGERJOINT_MATCH_TOL_MM ||
          Math.abs(partner.height_mm - c.partner_height_mm) >
            FINGERJOINT_MATCH_TOL_MM ||
          Math.abs(partner.band_width_mm - c.partner_band_mm) >
            FINGERJOINT_MATCH_TOL_MM ||
          partner.count !== c.partner_count ||
          Math.abs(partner.pitch_mm - c.partner_pitch_mm) >
            FINGERJOINT_MATCH_TOL_MM ||
          Math.abs(partner.centre_offset_mm -
            c.partner_centre_offset_mm) >
            FINGERJOINT_MATCH_TOL_MM ||
          Math.abs(partner.face_cheek_mm -
            c.partner_face_cheek_mm) >
            FINGERJOINT_MATCH_TOL_MM ||
          Math.abs(partner.tip_cheek_mm - c.partner_tip_cheek_mm) >
            FINGERJOINT_MATCH_TOL_MM ||
          Math.abs(partner.normal_mm[0] - c.partner_normal_mm[0]) >
            0.01 ||
          Math.abs(partner.normal_mm[1] - c.partner_normal_mm[1]) >
            0.01) {
        return (
          `fingerjoint corner partner ${partner.joint} profile ` +
          `width ${partner.width_mm} mm height ` +
          `${partner.height_mm} mm band ` +
          `${partner.band_width_mm} mm count ${partner.count} ` +
          `pitch ${partner.pitch_mm} mm centre offset ` +
          `${partner.centre_offset_mm} mm mismatches the ` +
          `corner record partner width ${c.partner_width_mm} ` +
          `mm height ${c.partner_height_mm} mm band ` +
          `${c.partner_band_mm} mm count ${c.partner_count} ` +
          `pitch ${c.partner_pitch_mm} mm centre offset ` +
          `${c.partner_centre_offset_mm} mm at corner ` +
          `(${c.corner_mm[0]},${c.corner_mm[1]}) — ` +
          `mismatched corner profiles cannot form one joint; ` +
          `re-plan from the STEP`
        );
      }
    }
  }
  return null;
}

type FingerjointShape = Pick<
  FingerjointEdgeRecord,
  "joint" | "width_mm" | "height_mm" | "band_width_mm" |
  "count" | "pitch_mm" | "centre_offset_mm" |
  "face_cheek_mm" | "tip_cheek_mm"
>;

/** Band height intervals [lo,hi] above the tip
 * plane (pin bands / socket channel bands). */
export function fingerjointBandIntervalsMm(
  rec: FingerjointShape,
): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < rec.count; i++) {
    const lo = rec.tip_cheek_mm + i * rec.pitch_mm;
    out.push([lo, lo + rec.band_width_mm]);
  }
  return out;
}

/** Void height intervals above the tip plane at
 * inward offset o from the wall outline: pins —
 * every band between/around the pins inside the
 * protrusion; sockets — the channel bands inside
 * the depth. Empty past the width. The pins /
 * socket lands outside the intervals stay intended
 * material, so cutting them reads gouge/oopsie. */
export function fingerjointVoidIntervalsAtOffsetMm(
  rec: FingerjointShape,
  o: number,
): [number, number][] {
  if (o >= rec.width_mm || o < 0) return [];
  const bands = fingerjointBandIntervalsMm(rec);
  if (rec.joint === "sockets") return bands;
  const out: [number, number][] = [];
  let prev = 0;
  for (const [lo, hi] of bands) {
    if (lo > prev) out.push([prev, lo]);
    prev = hi;
  }
  if (prev < rec.height_mm) out.push([prev, rec.height_mm]);
  return out;
}

/** Profile offset from the wall outline at height
 * h above the tip plane: width inside a void band
 * (the disc reaches the shoulder/socket bottom),
 * 0 outside it (the shaft/bearing tangent at the
 * wall outline preserves pins/lands). */
export function fingerjointOffsetAtHeightMm(
  rec: FingerjointShape,
  h: number,
): number {
  const inVoid = fingerjointVoidIntervalsAtOffsetMm(rec, 0)
    .some(([lo, hi]) => h >= lo && h < hi);
  return inVoid ? rec.width_mm : 0;
}

/** Project a point onto the fingerjoint band:
 * along-span parameter t and inward offset from
 * the wall outline. */
export function fingerjointBandProjectionMm(
  rec: Pick<FingerjointEdgeRecord, "start_mm" | "end_mm" |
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

/** Upper void floor height at offset o (start of
 * the topmost void interval; height when no void
 * reaches the face — socket channels). */
export function fingerjointUpperHeightAtOffsetMm(
  rec: FingerjointShape, o: number,
): number {
  const iv = fingerjointVoidIntervalsAtOffsetMm(rec, o);
  const upper = iv[iv.length - 1];
  return upper && upper[1] >= rec.height_mm ? upper[0] : rec.height_mm;
}

/** Lower void ceiling height at offset o (end of
 * the bottommost void interval when it starts at
 * the tip plane — pin tip cheek; 0 for sockets). */
export function fingerjointLowerHeightAtOffsetMm(
  rec: FingerjointShape, o: number,
): number {
  const iv = fingerjointVoidIntervalsAtOffsetMm(rec, o);
  const lower = iv[0];
  return lower && lower[0] <= 0 ? lower[1] : 0;
}
