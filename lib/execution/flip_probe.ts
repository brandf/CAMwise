#!/usr/bin/env bun
// execution/flip_probe.ts — flip re-register probe (PRb).
//
// After side A, the operator flips the sheet onto the dowel
// pins/fence F2 computed (flip_registration) and side B cuts
// in the mirrored frame. Nothing verified the sheet actually
// seated — a mis-seated flip scraps side B. This posts a
// separate, inspectable side-B probe program: three G38.2
// edge touches in the mirrored frame (fence edge at two
// insets = seating + rotation, perpendicular edge once =
// lateral position), expected DRO reading +/- the configured
// tolerance named per touch, an M0 confirm gate after every
// touch, and the work-offset update only after an
// in-tolerance gate. Out-of-tolerance
// (flip_probe_out_of_tolerance) or missed
// (flip_probe_missed_touch) = abort at the gate, re-seat the
// sheet on the dowels/fence and re-run — never cycle-start
// past it, never cut side B on an unverified flip.
//
// Datum choice, justified from the F2 record: the dowel
// holes are occupied by the pins after the flip and pin
// height/flushness is recorded nowhere, so probing a hole or
// pin would invent hardware facts. The stock edges in the
// mirrored frame are exact from the record (sheet_mm + fence
// line): the fence edge is the same physical edge before and
// after the flip (y = 0 vertical / x = 0 horizontal), the
// perpendicular edge at 0 in the side-B frame is the former
// opposite edge. Expected reading = edge - stylus radius
// (centre sits one radius outside the edge at trip, the PRa
// compensation). The first fence touch is verify-only so
// rotation is checked (both fence readings in tolerance)
// before any offset moves; the second fence touch updates
// the fence axis, the side touch the other — each at its
// trip position, after its gate, exactly the PRa pattern
// (G10 L20.1 labelled UNPROVEN, or operator DRO entry; the
// hardware/feed/approach/search/retract/safe-Z/stylus dims
// are stock_probe's config, never duplicated or invented).
//
// Tolerance vs travel: tolerance must be below approach_mm
// (a sheet mis-seated outward by the tolerance must not
// already intersect the stylus at the approach point) and
// below search_mm (a sheet mis-seated inward by more than
// the tolerance must still trip inside the search bound so
// the operator sees an out-of-tolerance reading, not a
// missed probe) — refused by name otherwise.
//
// No I/O: pure plan + program text + verifier, like PRa.

import {
  displayZ, validateFlipProbeConfig, validateStockProbeConfig,
  type FlipProbeConfig, type FlipSheetPlan, type StockProbeConfig,
  type ZZero,
} from "../model/index.ts";
import { parseGcode } from "./gcode_parse.ts";
import type { StockProbeClamp } from "./stock_probe.ts";

export class FlipProbeError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export interface FlipProbeInput {
  jobId: string;
  sheetIndex: number | null;
  postId: string;
  config: FlipProbeConfig;
  /** PRa probe hardware; null = unconfigured (refused). */
  probe: StockProbeConfig | null;
  /** F2 flip sheet plan; null = no registration record. */
  flip: FlipSheetPlan | null;
  stockTopMm: number;
  zZero: ZZero;
  /** Side-B (mirrored) clamp positions, or null when clamp
   * geometry is unknown (named warning). */
  clamps: StockProbeClamp[] | null;
  twoSided: boolean;
}

export interface FlipProbeTouch {
  datum: "fence_a" | "fence_b" | "side";
  axis: "x" | "y";
  /** Edge coordinate in the side-B frame (0), mm. */
  surface_mm: number;
  /** Expected DRO reading on the touch axis at trip. */
  expected_dro_mm: number;
  tolerance_mm: number;
  acceptable_dro_mm: [number, number];
  compensation_mm: number;
  approach_centre_mm: [number, number];
  target_centre_mm: [number, number];
  trip_centre_mm: [number, number];
  z_machine_mm: number;
  feed_mm_min: number;
  /** True when this touch writes the offset after its gate
   * (fence_a is verify-only). */
  offset_update: boolean;
}

export interface FlipProbePlan {
  text: string;
  touches: FlipProbeTouch[];
  tolerance_mm: number;
  fence: { edge: string; line: string };
  frame: { axis: "vertical" | "horizontal"; formula: string | null };
  sheet_mm: [number, number];
  registration_holes: { x_mm: number; y_mm: number; diameter_mm: number }[];
  stock_top_mm: number;
  z_zero: ZZero;
  offset_update: StockProbeConfig["offset_update"];
  safe_z_machine_mm: number;
  warnings: string[];
  recovery: string;
}

const MASSO_BED_MM = 1222.4;
const MASSO_Z_TRAVEL_MM = 165;
const MM_PER_INCH = 25.4;

function fail(code: string, message: string): never {
  throw new FlipProbeError(code, `${code}: ${message}`);
}
function round3(n: number): number {
  const r = Math.round(n * 1000) / 1000;
  return r === 0 ? 0 : r;
}

function segmentHitsRect(
  a: [number, number], b: [number, number],
  rect: { minX: number; minY: number; maxX: number; maxY: number },
): boolean {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  let t0 = 0;
  let t1 = 1;
  const slabs: [number, number, number, number][] = [
    [a[0], dx, rect.minX, rect.maxX],
    [a[1], dy, rect.minY, rect.maxY],
  ];
  for (const [p, d, lo, hi] of slabs) {
    if (Math.abs(d) < 1e-12) {
      if (p < lo || p > hi) return false;
    } else {
      let ta = (lo - p) / d;
      let tb = (hi - p) / d;
      if (ta > tb) [ta, tb] = [tb, ta];
      t0 = Math.max(t0, ta);
      t1 = Math.min(t1, tb);
      if (t0 > t1) return false;
    }
  }
  return true;
}

/** Plan + post the side-B re-register probe program for one
 * sheet. Throws FlipProbeError with a named code — every
 * refusal happens before any file is written (gcode.ts plans
 * every context first). Deterministic text. */
export function buildFlipProbeProgram(input: FlipProbeInput): FlipProbePlan {
  let cfg: FlipProbeConfig;
  try {
    const validated = validateFlipProbeConfig(input.config, "job flip_probe");
    if (validated === false) {
      fail("flip_probe_invalid", "flip_probe is false — no re-register program to post");
    }
    cfg = validated as FlipProbeConfig;
  } catch (e) {
    if (e instanceof FlipProbeError) throw e;
    const message = e instanceof Error ? e.message : String(e);
    const code = /flip_probe_[a-z_]+/.exec(message)?.[0] ?? "flip_probe_invalid";
    fail(code, message);
  }
  if (!input.twoSided) {
    fail(
      "flip_probe_one_sided",
      "flip_probe is configured but the job is one-sided (no side-B operations) — there is no flip to re-register; refusing before posting (remove flip_probe, or plan the two-sided job)",
    );
  }
  if (input.probe === null || input.probe === undefined) {
    fail(
      "flip_probe_probe_unconfigured",
      "flip_probe is configured but no stock_probe probe hardware is configured — the re-register cycle reuses the stock_probe stylus/feed/approach dims and never invents them; refusing before posting (configure stock_probe, or remove flip_probe)",
    );
  }
  let probe: StockProbeConfig;
  try {
    const validated = validateStockProbeConfig(input.probe, "job stock_probe");
    if (validated === false) {
      fail("flip_probe_probe_unconfigured", "stock_probe is false — no probe hardware for the flip re-register cycle");
    }
    probe = validated as StockProbeConfig;
  } catch (e) {
    if (e instanceof FlipProbeError) throw e;
    const message = e instanceof Error ? e.message : String(e);
    const code = /stock_probe_[a-z_]+/.exec(message)?.[0] ?? "flip_probe_invalid";
    fail(code, message);
  }
  if (
    probe.kind !== "stylus" ||
    !probe.axes.includes("x") || !probe.axes.includes("y") ||
    probe.stylus_radius_mm === undefined ||
    probe.touch_inset_mm === undefined ||
    probe.edge_touch_below_top_mm === undefined
  ) {
    fail(
      "flip_probe_probe_axes_unsupported",
      `flip re-register touches are x/y stylus edge touches, but stock_probe is kind ${probe.kind} axes ${probe.axes.join("/")} — a touch plate / z-only probe cannot verify flip registration; refusing before posting (configure a stylus with x and y axes)`,
    );
  }
  if (input.flip === null || input.flip === undefined) {
    fail(
      "flip_probe_registration_missing",
      "flip_probe is configured but the job carries no flip_registration record for this sheet — expected readings come from the F2 mirrored frame and are never invented; refusing before posting (re-plan/guides so flip registration is recorded)",
    );
  }
  const flip = input.flip;
  if (
    flip.status !== "ready" || flip.sheet_mm === null ||
    flip.registration_holes.length !== 2 || flip.thickness_mm === null
  ) {
    fail(
      "flip_probe_registration_refused",
      `flip registration for this sheet is refused (${flip.reason ?? "no ready dowel pair"}) — there is no datum to verify the flip against; DO NOT FLIP, refusing before posting`,
    );
  }
  if (input.postId !== "masso-mm" && input.postId !== "masso-inch") {
    fail(
      "flip_probe_post_unsupported",
      `flip_probe is configured but post ${input.postId} is not a Masso post — the G38.2 cycle is Masso-sourced; refusing to post it through ${input.postId}`,
    );
  }
  if (probe.z_zero !== input.zZero) {
    fail(
      "flip_probe_z_zero_mismatch",
      `stock_probe.z_zero is "${probe.z_zero}" but the job's z_zero frame is "${input.zZero}" — the re-register cycle would touch at the wrong height; refusing before posting`,
    );
  }
  const tol = cfg.tolerance_mm;
  if (tol >= probe.approach_mm) {
    fail(
      "flip_probe_tolerance_exceeds_approach",
      `flip_probe.tolerance_mm ${tol} is not below stock_probe.approach_mm ${probe.approach_mm} — a sheet mis-seated outward by the tolerance would already intersect the stylus at the approach point; refusing before posting (tighten the tolerance or raise approach_mm)`,
    );
  }
  if (tol >= probe.search_mm) {
    fail(
      "flip_probe_tolerance_exceeds_search",
      `flip_probe.tolerance_mm ${tol} is not below stock_probe.search_mm ${probe.search_mm} — a sheet mis-seated inward past tolerance would miss the probe instead of tripping out-of-tolerance inside the search bound; refusing before posting (tighten the tolerance or raise search_mm)`,
    );
  }
  const [w, h] = flip.sheet_mm;
  if (Math.abs(flip.thickness_mm - input.stockTopMm) > 0.001) {
    fail(
      "flip_probe_stock_top_mismatch",
      `flip sheet thickness ${flip.thickness_mm} mm does not match the job stock top ${input.stockTopMm} mm the cutting post zeroes on — edge touches would land at the wrong height; refusing before posting`,
    );
  }
  if (w > MASSO_BED_MM || h > MASSO_BED_MM) {
    fail(
      "flip_probe_touch_outside_bed",
      `sheet ${w} x ${h} mm exceeds the Masso bed ${MASSO_BED_MM} mm — touch travel cannot fit; refusing before posting`,
    );
  }
  if (probe.safe_z_mm + flip.thickness_mm > MASSO_Z_TRAVEL_MM) {
    fail(
      "flip_probe_z_travel_exceeded",
      `safe retract ${probe.safe_z_mm} mm above a ${flip.thickness_mm} mm sheet exceeds the Masso Z travel ${MASSO_Z_TRAVEL_MM} mm; refusing before posting`,
    );
  }
  const radius = probe.stylus_radius_mm;
  const inset = probe.touch_inset_mm;
  const belowTop = probe.edge_touch_below_top_mm;
  if (belowTop >= flip.thickness_mm) {
    fail(
      "flip_probe_edge_touch_below_bed",
      `edge_touch_below_top_mm ${belowTop} reaches the bed through the ${flip.thickness_mm} mm sheet — the stylus would probe below the sheet edge; refusing before posting`,
    );
  }
  const vertical = flip.frame.axis === "vertical";
  const fenceLength = vertical ? w : h;
  const sideLength = vertical ? h : w;
  if (
    inset <= radius ||
    inset >= fenceLength / 2 - radius ||
    inset >= sideLength - radius
  ) {
    fail(
      "flip_probe_touch_outside_stock",
      `touch_inset_mm ${inset} does not place the fence touches (inset and ${fenceLength} - inset on the ${fenceLength} mm fence edge) and the side touch (${sideLength} mm edge) clear of the corners by a stylus radius (${radius} mm) — refusing before posting`,
    );
  }

  const warnings: string[] = [];
  if (input.clamps === null) {
    warnings.push(
      "clamp geometry unknown (guides not run) — touch points were not checked against the mirrored side-B clamps; keep the probe path clear of clamps by eye",
    );
  }
  if (probe.offset_update === "g10_l20_1") {
    warnings.push(
      "offset_update g10_l20_1 is UNPROVEN on this machine (MASSO L20.1 reported buggy on v5.13) — dry-run and verify the DRO after the first update before trusting the offset",
    );
  }

  const top = input.stockTopMm;
  const safeZMachine = displayZ(top + probe.safe_z_mm, top, input.zZero);
  const zMachine = displayZ(top - belowTop, top, input.zZero);
  const expected = round3(-radius);
  const mkTouch = (
    datum: FlipProbeTouch["datum"],
    axis: "x" | "y",
    along: number,
    offsetUpdate: boolean,
  ): FlipProbeTouch => {
    const approach: [number, number] = axis === "y"
      ? [along, round3(-(radius + probe.approach_mm))]
      : [round3(-(radius + probe.approach_mm)), along];
    const target: [number, number] = axis === "y"
      ? [along, round3(-radius + probe.search_mm)]
      : [round3(-radius + probe.search_mm), along];
    const trip: [number, number] = axis === "y"
      ? [along, expected]
      : [expected, along];
    return {
      datum, axis, surface_mm: 0,
      expected_dro_mm: expected, tolerance_mm: tol,
      acceptable_dro_mm: [round3(expected - tol), round3(expected + tol)],
      compensation_mm: radius,
      approach_centre_mm: approach, target_centre_mm: target,
      trip_centre_mm: trip, z_machine_mm: zMachine,
      feed_mm_min: probe.feed_mm_min, offset_update: offsetUpdate,
    };
  };
  const fenceAxis: "x" | "y" = vertical ? "y" : "x";
  const sideAxis: "x" | "y" = vertical ? "x" : "y";
  const touches: FlipProbeTouch[] = [
    mkTouch("fence_a", fenceAxis, round3(inset), false),
    mkTouch("fence_b", fenceAxis, round3(fenceLength - inset), true),
    mkTouch("side", sideAxis, round3(inset), true),
  ];

  if (input.clamps !== null) {
    for (const touch of touches) {
      for (const clamp of input.clamps) {
        const rect = {
          minX: clamp.x_mm - clamp.footprint_mm[0] / 2 - radius,
          maxX: clamp.x_mm + clamp.footprint_mm[0] / 2 + radius,
          minY: clamp.y_mm - clamp.footprint_mm[1] / 2 - radius,
          maxY: clamp.y_mm + clamp.footprint_mm[1] / 2 + radius,
        };
        if (segmentHitsRect(touch.approach_centre_mm, touch.target_centre_mm, rect)) {
          fail(
            "flip_probe_clamp_collision",
            `${touch.datum} touch path (${touch.approach_centre_mm.join(", ")}) -> (${touch.target_centre_mm.join(", ")}) mm collides with mirrored side-B clamp ${clamp.clamp_id} at (${clamp.x_mm}, ${clamp.y_mm}) mm footprint ${clamp.footprint_mm.join("x")} — move touch_inset_mm or re-run guides; refusing before posting`,
          );
        }
      }
    }
  }
  for (const touch of touches) {
    for (const hole of flip.registration_holes) {
      const rect = {
        minX: hole.x_mm - hole.diameter_mm / 2 - radius,
        maxX: hole.x_mm + hole.diameter_mm / 2 + radius,
        minY: hole.y_mm - hole.diameter_mm / 2 - radius,
        maxY: hole.y_mm + hole.diameter_mm / 2 + radius,
      };
      if (segmentHitsRect(touch.approach_centre_mm, touch.target_centre_mm, rect)) {
        fail(
          "flip_probe_dowel_collision",
          `${touch.datum} touch path (${touch.approach_centre_mm.join(", ")}) -> (${touch.target_centre_mm.join(", ")}) mm reaches the D${hole.diameter_mm} registration hole/dowel at (${hole.x_mm}, ${hole.y_mm}) mm — the stylus would trip on the pin, not the edge; refusing before posting`,
        );
      }
    }
  }

  const recovery =
    "Record the old G54 offsets before running. flip_probe_out_of_tolerance " +
    "or flip_probe_missed_touch at any gate: press Feed Hold/ESC, do NOT " +
    "cycle start, do not cut side B — re-seat the sheet on the dowel pins " +
    "against the fence, re-clamp, and re-run the whole re-register cycle. " +
    "If an earlier axis already updated, restore the recorded G54 first.";

  const inch = input.postId === "masso-inch";
  const fmt = (mm: number) => inch ? (mm / MM_PER_INCH).toFixed(4) : mm.toFixed(3);
  const fmtFeed = (mmMin: number) =>
    inch ? (mmMin / MM_PER_INCH).toFixed(2) : mmMin.toFixed(1);
  const unit = inch ? "inch" : "mm";
  const sheetLabel = input.sheetIndex === null ? "" : ` sheet ${input.sheetIndex + 1}`;
  const [hole1, hole2] = flip.registration_holes;
  const lines: string[] = [
    `(Generated by camwise V4 — flip re-register probe, post ${input.postId})`,
    `(Job: ${input.jobId}${sheetLabel} side B — verify the flipped sheet against the flip datum before cutting)`,
    `(Sheet ${w} x ${h} x ${flip.thickness_mm} mm; side-B frame ${flip.frame.formula}; fence ${flip.fence_datum.edge} edge (${flip.fence_datum.line}))`,
    `(Registration holes D${hole1!.diameter_mm} at (${hole1!.x_mm}, ${hole1!.y_mm}) and (${hole2!.x_mm}, ${hole2!.y_mm}) swap onto the dowel pins)`,
    `(Tolerance ${tol} mm: every touch must read expected DRO +/- ${tol} mm at its M0 gate)`,
    `(Z-zero: ${input.zZero === "top" ? "TOP of material" : "BOTTOM of material (bed)"}; work offset G54; spindle stays OFF)`,
    `(UNPROVEN ON THIS MACHINE — dry-run first. G38.2 probing per MASSO docs:)`,
    `(docs.masso.com.au measure-touch-probe, moves until contact, then stops)`,
    probe.offset_update === "g10_l20_1"
      ? `(Offset update G10 L20.1 write-Working-DRO is reported buggy on MASSO v5.13)`
      : `(Offset update is operator DRO entry at the update gates, no G10 is emitted)`,
    `(Out-of-tolerance (flip_probe_out_of_tolerance) or missed (flip_probe_missed_touch):)`,
    `(Feed Hold/ESC, do NOT cycle start, re-seat on dowels/fence and re-run.)`,
    `(Recovery: ${recovery})`,
    ...warnings.map((warn) => `(WARNING: ${warn})`),
    "M5",
    "G90",
    "G17",
    inch ? "G20" : "G21",
    "G94",
    "G40",
    "G54",
    `(Sheet flipped onto the dowel pins, ${flip.fence_datum.edge} edge against the fence, re-clamped mirrored.)`,
    `(Place the stylus in the spindle, spindle OFF, test the probe trigger, record old G54,)`,
    `(jog clear above the sheet, then cycle start.)`,
    "M0",
    `G0 Z${fmt(safeZMachine)}`,
  ];
  for (const touch of touches) {
    const axisWord = touch.axis.toUpperCase();
    const [ax, ay] = touch.approach_centre_mm;
    const target = touch.axis === "x"
      ? touch.target_centre_mm[0]
      : touch.target_centre_mm[1];
    lines.push(
      `(${touch.datum} touch: ${touch.datum === "side" ? "perpendicular" : "fence"} edge ${axisWord} = ${touch.surface_mm} mm, compensation ${touch.compensation_mm} mm,)`,
      `(expected DRO ${axisWord} ${touch.expected_dro_mm} mm +/- tolerance ${tol} mm, acceptable ${touch.acceptable_dro_mm[0]} to ${touch.acceptable_dro_mm[1]} mm)`,
      `G0 X${fmt(ax)} Y${fmt(ay)}`,
      `G1 Z${fmt(touch.z_machine_mm)} F${fmtFeed(probe.feed_mm_min)}`,
      `G38.2 ${axisWord}${fmt(target)} F${fmtFeed(probe.feed_mm_min)}`,
      `(CONFIRM ${touch.datum} touch tripped and DRO ${axisWord} reads ${touch.expected_dro_mm} +/- ${tol} mm.)`,
      `(Outside that range is flip_probe_out_of_tolerance; no trip is flip_probe_missed_touch:)`,
      `(abort with Feed Hold/ESC, do not cycle start, re-seat and re-run. Do not jog.)`,
    );
    if (!touch.offset_update) {
      lines.push(
        `(Verify-only touch: no offset update here — rotation is checked before any update.)`,
        `(In tolerance: cycle start to continue.)`,
        "M0",
      );
    } else if (probe.offset_update === "g10_l20_1") {
      lines.push(
        `(In tolerance only: cycle start writes DRO ${axisWord} = ${fmt(touch.expected_dro_mm)} ${unit} via G10 L20.1.)`,
        "M0",
        `G10 L20.1 P1 ${axisWord}${fmt(touch.expected_dro_mm)}`,
      );
    } else {
      lines.push(
        `(In tolerance only: set DRO ${axisWord} to ${fmt(touch.expected_dro_mm)} ${unit} (${touch.expected_dro_mm} mm compensated), then cycle start.)`,
        "M0",
      );
    }
    const retractCentre: [number, number] = touch.axis === "x"
      ? [round3(touch.trip_centre_mm[0] - probe.retract_mm), touch.trip_centre_mm[1]]
      : [touch.trip_centre_mm[0], round3(touch.trip_centre_mm[1] - probe.retract_mm)];
    lines.push(
      `G1 X${fmt(retractCentre[0])} Y${fmt(retractCentre[1])} F${fmtFeed(probe.feed_mm_min)}`,
      `G0 Z${fmt(safeZMachine)}`,
    );
  }
  lines.push(
    "M5",
    `(Re-register verified within ${tol} mm. Remove the stylus, then cycle start to end.)`,
    `(Side B may cut only after every touch above confirmed in tolerance.)`,
    "M0",
    "M30",
  );

  return {
    text: lines.join("\n") + "\n",
    touches,
    tolerance_mm: tol,
    fence: { edge: flip.fence_datum.edge, line: flip.fence_datum.line },
    frame: { axis: flip.frame.axis, formula: flip.frame.formula },
    sheet_mm: [w, h],
    registration_holes: flip.registration_holes.map((hole) => ({
      x_mm: hole.x_mm, y_mm: hole.y_mm, diameter_mm: hole.diameter_mm,
    })),
    stock_top_mm: top,
    z_zero: input.zZero,
    offset_update: probe.offset_update,
    safe_z_machine_mm: safeZMachine,
    warnings,
    recovery,
  };
}

/** Verify a re-register program against its plan: parses
 * through the probe parser mode and cross-checks touch
 * targets/feeds, expected-reading offset updates gated by M0
 * (verify-only touch writes nothing), tolerance/abort
 * labelling, spindle-off interlock. Verifies the posted
 * bytes, never the machine. */
export function verifyFlipProbeProgram(
  text: string,
  plan: FlipProbePlan,
): { ok: boolean; problems: string[] } {
  const problems: string[] = [];
  const inch = text.includes("\nG20\n") || text.startsWith("G20");
  const tolMm = inch ? 0.03 : 0.001;
  if (!text.includes("UNPROVEN")) {
    problems.push("program header does not label the cycle UNPROVEN on this machine");
  }
  if (!text.includes("flip_probe_out_of_tolerance") || !text.includes("flip_probe_missed_touch")) {
    problems.push("program does not name the out-of-tolerance/missed abort codes");
  }
  if (!/re-seat/i.test(text)) {
    problems.push("program carries no re-seat recovery instruction");
  }
  if (!text.includes(`tolerance ${plan.tolerance_mm} mm`)) {
    problems.push(`program does not name tolerance ${plan.tolerance_mm} mm`);
  }
  if (!text.trimEnd().endsWith("M30")) {
    problems.push("program does not end with M30");
  }
  let parsed;
  try {
    parsed = parseGcode(text, {
      stockTopMm: plan.stock_top_mm,
      zZero: plan.z_zero,
      probeProgram: true,
    });
  } catch (e) {
    problems.push(`flip probe program does not parse: ${e instanceof Error ? e.message : String(e)}`);
    return { ok: false, problems };
  }
  const probeTouches = parsed.probe_touches ?? [];
  const offsetUpdates = parsed.offset_updates ?? [];
  const pauses = parsed.pauses ?? [];
  if ((parsed.spindle_on_lines ?? []).length > 0) {
    problems.push(
      `spindle-on (M3) at line(s) ${(parsed.spindle_on_lines ?? []).join(", ")} — the probe cycle must never spin the spindle`,
    );
  }
  const lines = text.split("\n");
  const firstTouchLine = probeTouches[0]?.line ?? Infinity;
  if (!lines.slice(0, firstTouchLine - 1).some((l) => l.trim() === "M5")) {
    problems.push("no M5 spindle-off interlock before the first probe touch");
  }
  if (probeTouches.length !== plan.touches.length) {
    problems.push(
      `program has ${probeTouches.length} G38.2 touch(es), plan has ${plan.touches.length}`,
    );
  }
  const updateTouches = plan.touches.filter((t) => t.offset_update);
  plan.touches.forEach((touch, i) => {
    const got = probeTouches[i];
    if (!got) return;
    const wantTarget = touch.axis === "x"
      ? touch.target_centre_mm[0]
      : touch.target_centre_mm[1];
    if (got.axis !== touch.axis || Math.abs(got.target_mm - wantTarget) > tolMm) {
      problems.push(
        `${touch.datum} touch target is ${got.axis}${got.target_mm} mm, plan is ${touch.axis}${wantTarget} mm`,
      );
    }
    if (got.feed_mm_min === null || Math.abs(got.feed_mm_min - touch.feed_mm_min) > 0.5) {
      problems.push(
        `${touch.datum} touch feed is ${got.feed_mm_min} mm/min, plan is ${touch.feed_mm_min} mm/min`,
      );
    }
    const nextTouchLine = probeTouches[i + 1]?.line ?? Infinity;
    if (!pauses.some((p) => p > got.line && p < nextTouchLine)) {
      problems.push(`${touch.datum} touch has no M0 confirm gate after it`);
    }
  });
  if (plan.offset_update === "g10_l20_1") {
    if (offsetUpdates.length !== updateTouches.length) {
      problems.push(
        `program has ${offsetUpdates.length} offset update(s), plan has ${updateTouches.length} (verify-only touch must write nothing)`,
      );
    }
    updateTouches.forEach((touch, i) => {
      const update = offsetUpdates[i];
      if (!update) return;
      if (update.axis !== touch.axis || Math.abs(update.value_mm - touch.expected_dro_mm) > tolMm) {
        problems.push(
          `${touch.datum} offset update writes DRO ${update.axis}=${update.value_mm} mm, expected DRO is ${touch.expected_dro_mm} mm`,
        );
      }
      const touchLine = probeTouches[plan.touches.indexOf(touch)]?.line ?? 0;
      if (!pauses.some((p) => p > touchLine && p < update.line)) {
        problems.push(
          `${touch.datum} offset update at line ${update.line} is not gated by an M0 confirm after the touch at line ${touchLine}`,
        );
      }
    });
  } else if (offsetUpdates.length > 0) {
    problems.push("operator_dro program emits G10 offset updates — it must prompt only");
  }
  return { ok: problems.length === 0, problems };
}
