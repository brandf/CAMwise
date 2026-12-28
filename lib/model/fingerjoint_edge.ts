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
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const pt = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every(finite);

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
    },
  };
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
