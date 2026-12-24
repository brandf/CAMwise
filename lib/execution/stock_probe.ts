#!/usr/bin/env bun
// execution/stock_probe.ts — stock-zero probe cycle post
// (v428stockprobe, PRa).
//
// A separate, inspectable probe program beside each sheet's
// cutting .nc: the agent posts the cycle from the job's own
// stock/zero frame, the human places the probe/plate, tests
// the trigger, and confirms every touch at an M0 gate before
// any work-offset update. Manual zeroing ritual and
// controller-menu setup are the legacy baggage dropped; the
// probe hardware dimensions are never invented — every one
// is named in config stock_probe (lib/model/config.ts) or
// validation refuses by name.
//
// Masso syntax, sourced not fabricated:
// - G38.2 probing move: MASSO docs (docs.masso.com.au,
//   measure-touch-probe) "G38.2 Z-175 F100 — Z is the maximum
//   downward travel and F the probing feed rate. The axis
//   descends until contact, then stops." masso.com.au
//   tool-height calibration: G38.2 Z-50 F150, then M0 (feed
//   hold on touch), G0 G53 Z0, M30.
// - G10 set work offset values is in MASSO's supported-code
//   list, but the L20.1 form (write the Working DRO value for
//   the current position) is reported buggy on MASSO v5.13
//   (forums.masso.com.au, "Set Work Offset Values broken for
//   extended WCS": L20.1 duplicating L20). So offset_update
//   is an explicit config choice: "g10_l20_1" programs are
//   labelled UNPROVEN in the header and must be dry-run /
//   verified on the machine before trusting an offset;
//   "operator_dro" emits no G10 and prompts the operator to
//   set the DRO by hand at the M0 gate. No live-machine claim
//   is made for either path.
// - Whether G38.2 auto-alarms on a missed probe (target
//   reached, no contact) is NOT documented in the sources
//   above, so the cycle does not rely on it: search_mm bounds
//   the overtravel past the expected surface, and the M0
//   confirm gate after every touch is where a missed probe
//   aborts — the offset update sits after the gate, so no
//   cycle-start past a missed touch means no offset update
//   for that axis. Per-axis update at the trip position (the
//   MASSO side-probing cycles likewise set the DRO on
//   contact) keeps later approach coordinates in the
//   corrected frame; recovery from a partial update is
//   named in the program and the setup packet (record the
//   old G54 before running; restore it or re-run the whole
//   cycle).
//
// Frames: sheet coordinates, origin at the sheet's lower-left
// corner, stock spans [0, x] x [0, y], job Z=0 at the stock
// bottom, stock top at stockTopMm (the board top, B16 — the
// same top the cutting post zeroes on). Machine Z converts
// through displayZ (top: zero on stock top; bottom: zero on
// bed), exactly as posts/common.ts. Compensation: at an x/y
// trip the stylus centre sits stylus_radius_mm outside the
// edge, so the DRO value written is edge -/+ radius; at a z
// trip the tip sits plate_thickness_mm above the stock top,
// so the DRO value is displayZ(stockTop + plate).
//
// No I/O: pure plan + program text + verifier, like the posts.

import {
  displayZ, validateStockProbeConfig,
  type StockProbeConfig, type ZZero,
} from "../model/index.ts";
import { parseGcode } from "./gcode_parse.ts";

export class StockProbeError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export interface StockProbeStock {
  x_mm: number;
  y_mm: number;
  thickness_mm: number;
  source: "material" | "suggested_material" | "sheet_material";
}

export interface StockProbeClamp {
  clamp_id: string;
  x_mm: number;
  y_mm: number;
  footprint_mm: [number, number];
}

export interface StockProbeInput {
  jobId: string;
  /** Sheet index on a multi-sheet job; null single-sheet. */
  sheetIndex: number | null;
  postId: string;
  config: StockProbeConfig;
  stock: StockProbeStock | null;
  /** Board top in job coords (B7/B16 stock_top rule). */
  stockTopMm: number;
  zZero: ZZero;
  /** Placed clamps for this sheet, or null when guides have
   * not run (clamp geometry unknown — named warning, touch
   * points are then the operator's to keep clear). */
  clamps: StockProbeClamp[] | null;
  /** Two-sided job (side-B operations present): the flipped
   * sheet's datum is the registration frame, not this
   * corner — refused by name rather than probed wrong. */
  twoSided?: boolean;
}

export interface StockProbeTouch {
  axis: "x" | "y" | "z";
  /** Edge coordinate (x/y) or stock top job Z (z), mm. */
  surface_mm: number;
  /** Compensated DRO value written at the trip position. */
  dro_value_mm: number;
  /** Stylus radius (x/y) or plate thickness (z), mm. */
  compensation_mm: number;
  approach_centre_mm: [number, number];
  target_centre_mm: [number, number];
  trip_centre_mm: [number, number];
  /** Machine Z of the touch (edge height / plate top). */
  z_machine_mm: number;
  approach_z_machine_mm: number;
  target_z_machine_mm: number;
  feed_mm_min: number;
}

export interface StockProbePlan {
  text: string;
  touches: StockProbeTouch[];
  stock: StockProbeStock;
  stock_top_mm: number;
  z_zero: ZZero;
  corner: StockProbeConfig["corner"];
  offset_update: StockProbeConfig["offset_update"];
  safe_z_machine_mm: number;
  warnings: string[];
  recovery: string;
}

const MASSO_BED_MM = 1222.4;
const MASSO_Z_TRAVEL_MM = 165;
const MM_PER_INCH = 25.4;

function fail(code: string, message: string): never {
  throw new StockProbeError(code, message);
}

function segmentHitsRect(
  a: [number, number], b: [number, number],
  rect: { minX: number; minY: number; maxX: number; maxY: number },
): boolean {
  // Slab test: segment a->b against the (expanded) rect.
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

/** Plan + post the stock-zero probe program for one sheet.
 * Throws StockProbeError with a named code — every refusal
 * happens before any file is written (gcode.ts plans every
 * sheet first). Deterministic text, like the cutting post. */
export function buildStockProbeProgram(input: StockProbeInput): StockProbePlan {
  // Stored config is re-validated with the config rules: a
  // hand-edited job.json must refuse by the same names.
  let cfg: StockProbeConfig;
  try {
    const validated = validateStockProbeConfig(input.config, "job stock_probe");
    if (validated === false) {
      fail("stock_probe_invalid", "stock_probe is false — no probe program to post");
    }
    cfg = validated as StockProbeConfig;
  } catch (e) {
    if (e instanceof StockProbeError) throw e;
    const message = e instanceof Error ? e.message : String(e);
    const code = /stock_probe_[a-z_]+/.exec(message)?.[0] ?? "stock_probe_invalid";
    fail(code, message);
  }
  if (input.postId !== "masso-mm" && input.postId !== "masso-inch") {
    fail(
      "stock_probe_post_unsupported",
      `stock probe is configured but post ${input.postId} is not a Masso post — the G38.2 cycle is Masso-sourced; refusing to post it through ${input.postId} (post masso-mm/masso-inch, or remove stock_probe)`,
    );
  }
  if (input.twoSided) {
    fail(
      "stock_probe_two_sided_unsupported",
      "stock probe is configured on a two-sided job — side B zeroes on the flip-registration datum, not the sheet corner; refusing to post a corner cycle that would be wrong after the flip (probe side A by hand, or split the job)",
    );
  }
  if (cfg.z_zero !== input.zZero) {
    fail(
      "stock_probe_z_zero_mismatch",
      `stock_probe.z_zero is "${cfg.z_zero}" but the job's z_zero frame is "${input.zZero}" — the probe cycle would zero Z in the wrong frame; refusing before posting (align stock_probe.z_zero with the job, or re-plan)`,
    );
  }
  const stock = input.stock;
  if (!stock || !(stock.x_mm > 0) || !(stock.y_mm > 0) || !(stock.thickness_mm > 0)) {
    fail(
      "stock_probe_stock_unplanned",
      "stock probe is configured but the job records no stock size (no material, no suggested material, no sheet material) — touch points cannot be placed; refusing before posting",
    );
  }
  if (Math.abs(stock.thickness_mm - input.stockTopMm) > 0.001) {
    fail(
      "stock_probe_stock_top_mismatch",
      `stock thickness ${stock.thickness_mm} mm (${stock.source}) does not match the job stock top ${input.stockTopMm} mm the cutting post zeroes on — probing the sheet top would zero Z ${Math.abs(stock.thickness_mm - input.stockTopMm).toFixed(3)} mm away from the cut frame; refusing before posting`,
    );
  }
  if (stock.x_mm > MASSO_BED_MM || stock.y_mm > MASSO_BED_MM) {
    fail(
      "stock_probe_touch_outside_bed",
      `stock ${stock.x_mm} x ${stock.y_mm} mm exceeds the Masso bed ${MASSO_BED_MM} mm — touch travel cannot fit; refusing before posting`,
    );
  }
  if (cfg.safe_z_mm + stock.thickness_mm > MASSO_Z_TRAVEL_MM) {
    fail(
      "stock_probe_z_travel_exceeded",
      `safe retract ${cfg.safe_z_mm} mm above a ${stock.thickness_mm} mm stock exceeds the Masso Z travel ${MASSO_Z_TRAVEL_MM} mm; refusing before posting`,
    );
  }

  const warnings: string[] = [];
  if (input.clamps === null) {
    warnings.push(
      "clamp geometry unknown (guides not run) — touch points were not checked against clamps; keep the probe path clear of clamps by eye",
    );
  }
  if (stock.source === "suggested_material") {
    warnings.push(
      `stock size is the suggested material (${stock.x_mm} x ${stock.y_mm} x ${stock.thickness_mm} mm), not a recorded sheet — verify the actual sheet matches before running; if it differs, abort and re-plan with --material`,
    );
  }
  if (cfg.offset_update === "g10_l20_1") {
    warnings.push(
      "offset_update g10_l20_1 is UNPROVEN on this machine (MASSO L20.1 reported buggy on v5.13) — dry-run and verify the DRO after the first touch before trusting the offset",
    );
  }

  const top = input.stockTopMm;
  const safeZMachine = displayZ(top + cfg.safe_z_mm, top, input.zZero);
  const cornerX = cfg.corner.endsWith("right") ? stock.x_mm : 0;
  const cornerY = cfg.corner.startsWith("upper") ? stock.y_mm : 0;
  const signX = cfg.corner.endsWith("right") ? 1 : -1;
  const signY = cfg.corner.startsWith("upper") ? 1 : -1;
  const axes = (["x", "y", "z"] as const).filter((a) => cfg.axes.includes(a));
  const touches: StockProbeTouch[] = [];

  for (const axis of axes) {
    if (axis === "z") {
      const plate = cfg.plate_thickness_mm!;
      const [zx, zy] = cfg.z_touch_mm!;
      const margin = cfg.kind === "stylus" ? (cfg.stylus_radius_mm ?? 0) : 0;
      if (
        zx < margin || zx > stock.x_mm - margin ||
        zy < margin || zy > stock.y_mm - margin
      ) {
        fail(
          "stock_probe_touch_outside_stock",
          `z touch point (${zx}, ${zy}) mm is outside the ${stock.x_mm} x ${stock.y_mm} mm stock${margin ? ` (stylus radius ${margin} mm margin)` : ""} — refusing before posting`,
        );
      }
      if (plate > 0 && cfg.search_mm >= plate) {
        warnings.push(
          `search_mm ${cfg.search_mm} reaches through the ${plate} mm plate if the trigger fails — the tip would strike the stock top at probe feed; confirm the plate circuit before running`,
        );
      }
      touches.push({
        axis,
        surface_mm: top,
        dro_value_mm: displayZ(top + plate, top, input.zZero),
        compensation_mm: plate,
        approach_centre_mm: [zx, zy],
        target_centre_mm: [zx, zy],
        trip_centre_mm: [zx, zy],
        z_machine_mm: displayZ(top + plate, top, input.zZero),
        approach_z_machine_mm: displayZ(top + plate + cfg.approach_mm, top, input.zZero),
        target_z_machine_mm: displayZ(top + plate - cfg.search_mm, top, input.zZero),
        feed_mm_min: cfg.feed_mm_min,
      });
      continue;
    }
    const radius = cfg.stylus_radius_mm!;
    const inset = cfg.touch_inset_mm!;
    const belowTop = cfg.edge_touch_below_top_mm!;
    if (belowTop >= stock.thickness_mm) {
      fail(
        "stock_probe_edge_touch_below_bed",
        `edge_touch_below_top_mm ${belowTop} reaches the bed through the ${stock.thickness_mm} mm stock — the stylus would probe below the sheet edge; refusing before posting`,
      );
    }
    const edgeLength = axis === "x" ? stock.y_mm : stock.x_mm;
    if (inset <= radius || inset >= edgeLength - radius) {
      fail(
        "stock_probe_touch_outside_stock",
        `touch_inset_mm ${inset} puts the ${axis} touch within a stylus radius (${radius} mm) of a corner on the ${edgeLength} mm edge — the stylus would trip on the corner, not the edge; refusing before posting`,
      );
    }
    const zMachine = displayZ(top - belowTop, top, input.zZero);
    if (axis === "x") {
      const y = cornerY - signY * inset;
      touches.push({
        axis,
        surface_mm: cornerX,
        dro_value_mm: cornerX + signX * radius,
        compensation_mm: radius,
        approach_centre_mm: [cornerX + signX * (radius + cfg.approach_mm), y],
        target_centre_mm: [cornerX + signX * (radius - cfg.search_mm), y],
        trip_centre_mm: [cornerX + signX * radius, y],
        z_machine_mm: zMachine,
        approach_z_machine_mm: zMachine,
        target_z_machine_mm: zMachine,
        feed_mm_min: cfg.feed_mm_min,
      });
    } else {
      const x = cornerX - signX * inset;
      touches.push({
        axis,
        surface_mm: cornerY,
        dro_value_mm: cornerY + signY * radius,
        compensation_mm: radius,
        approach_centre_mm: [x, cornerY + signY * (radius + cfg.approach_mm)],
        target_centre_mm: [x, cornerY + signY * (radius - cfg.search_mm)],
        trip_centre_mm: [x, cornerY + signY * radius],
        z_machine_mm: zMachine,
        approach_z_machine_mm: zMachine,
        target_z_machine_mm: zMachine,
        feed_mm_min: cfg.feed_mm_min,
      });
    }
  }

  // Clamp collision where geometry is known: probe path
  // (approach -> target, expanded by the stylus radius) and
  // the Z descent column against each clamp footprint.
  if (input.clamps !== null) {
    for (const touch of touches) {
      const expand = touch.axis === "z"
        ? (cfg.kind === "stylus" ? (cfg.stylus_radius_mm ?? 0) : 0)
        : cfg.stylus_radius_mm!;
      for (const clamp of input.clamps) {
        const rect = {
          minX: clamp.x_mm - clamp.footprint_mm[0] / 2 - expand,
          maxX: clamp.x_mm + clamp.footprint_mm[0] / 2 + expand,
          minY: clamp.y_mm - clamp.footprint_mm[1] / 2 - expand,
          maxY: clamp.y_mm + clamp.footprint_mm[1] / 2 + expand,
        };
        if (segmentHitsRect(touch.approach_centre_mm, touch.target_centre_mm, rect)) {
          fail(
            "stock_probe_clamp_collision",
            `${touch.axis} touch path (${touch.approach_centre_mm.join(", ")}) -> (${touch.target_centre_mm.join(", ")}) mm collides with clamp ${clamp.clamp_id} at (${clamp.x_mm}, ${clamp.y_mm}) mm footprint ${clamp.footprint_mm.join("x")} — move touch_inset_mm/z_touch_mm or re-run guides; refusing before posting`,
          );
        }
      }
    }
  }

  const recovery =
    "Record the old G54 offsets before running. If a touch misses or a later " +
    "touch fails after an earlier axis updated, do not cut: restore the " +
    "recorded G54 values (F4 offset table) or fix the cause and re-run the " +
    "whole probe cycle from the start.";

  // ---- program text ----
  const inch = input.postId === "masso-inch";
  const fmt = (mm: number) =>
    inch ? (mm / MM_PER_INCH).toFixed(4) : mm.toFixed(3);
  const fmtFeed = (mmMin: number) =>
    inch ? (mmMin / MM_PER_INCH).toFixed(2) : mmMin.toFixed(1);
  const unit = inch ? "inch" : "mm";
  const sheetLabel = input.sheetIndex === null ? "" : ` sheet ${input.sheetIndex + 1}`;
  const lines: string[] = [
    `(Generated by camwise V4 — stock-zero probe, post ${input.postId})`,
    `(Job: ${input.jobId}${sheetLabel} — probe ${cfg.kind}, axes ${axes.join("/")}, corner ${cfg.corner})`,
    `(Stock ${stock.x_mm} x ${stock.y_mm} x ${stock.thickness_mm} mm (${stock.source}); corner at sheet (${cornerX}, ${cornerY}), stock top job Z ${top} mm)`,
    `(Z-zero: ${input.zZero === "top" ? "TOP of material" : "BOTTOM of material (bed)"}; work offset G54; spindle stays OFF)`,
    `(UNPROVEN ON THIS MACHINE — dry-run first. G38.2 probing per MASSO docs:)`,
    `(docs.masso.com.au measure-touch-probe, descends until contact, then stops)`,
    cfg.offset_update === "g10_l20_1"
      ? `(Offset update G10 L20.1 write-Working-DRO is reported buggy on MASSO v5.13)`
      : `(Offset update is operator DRO entry at each M0 gate, no G10 is emitted)`,
    cfg.offset_update === "g10_l20_1"
      ? `(verify the DRO reads the compensated value after the first touch, or abort)`
      : `(do not jog while paused at a gate; set the DRO, then cycle start)`,
    `(A missed probe does NOT update its axis: the update sits after the M0 confirm)`,
    `(gate. If a touch did not trip, press Feed Hold/ESC — do NOT cycle start.)`,
    `(Recovery: ${recovery})`,
    ...warnings.map((w) => `(WARNING: ${w})`),
    "M5",
    "G90",
    "G17",
    inch ? "G20" : "G21",
    "G94",
    "G40",
    "G54",
    `(Place the ${cfg.kind === "touch_plate" ? "touch plate on the stock top at the Z touch point" : "stylus in the spindle"}, spindle OFF,)`,
    `(test the probe trigger indicator, jog clear above the stock, record old G54,)`,
    `(then cycle start. Sheet ${cfg.corner.replace("_", "-")} corner near the current zero.)`,
    "M0",
    `G0 Z${fmt(safeZMachine)}`,
  ];
  for (const touch of touches) {
    const axisWord = touch.axis.toUpperCase();
    const [ax, ay] = touch.approach_centre_mm;
    lines.push(
      `(${axisWord} touch: surface ${touch.surface_mm} mm, compensation ${touch.compensation_mm} mm, DRO at trip ${touch.dro_value_mm} mm)`,
      `G0 X${fmt(ax)} Y${fmt(ay)}`,
    );
    if (touch.axis === "z") {
      lines.push(
        `G1 Z${fmt(touch.approach_z_machine_mm)} F${fmtFeed(cfg.feed_mm_min)}`,
        `G38.2 Z${fmt(touch.target_z_machine_mm)} F${fmtFeed(cfg.feed_mm_min)}`,
      );
    } else {
      lines.push(`G1 Z${fmt(touch.z_machine_mm)} F${fmtFeed(cfg.feed_mm_min)}`);
      const target = touch.axis === "x"
        ? touch.target_centre_mm[0]
        : touch.target_centre_mm[1];
      lines.push(`G38.2 ${axisWord}${fmt(target)} F${fmtFeed(cfg.feed_mm_min)}`);
    }
    if (cfg.offset_update === "g10_l20_1") {
      lines.push(
        `(CONFIRM ${axisWord} touch tripped and position is plausible — if it missed, abort now;)`,
        `(do not jog. Cycle start writes DRO ${axisWord} = ${fmt(touch.dro_value_mm)} ${unit} via G10 L20.1.)`,
        "M0",
        `G10 L20.1 P1 ${axisWord}${fmt(touch.dro_value_mm)}`,
      );
    } else {
      lines.push(
        `(CONFIRM ${axisWord} touch tripped — if it missed, abort now; do not jog.)`,
        `(Set DRO ${axisWord} to ${fmt(touch.dro_value_mm)} ${unit} (${touch.dro_value_mm} mm compensated), then cycle start.)`,
        "M0",
      );
    }
    if (touch.axis === "z") {
      lines.push(`G0 Z${fmt(safeZMachine)}`);
    } else {
      const sign = touch.axis === "x" ? signX : signY;
      const retractCentre: [number, number] = touch.axis === "x"
        ? [touch.trip_centre_mm[0] + sign * cfg.retract_mm, touch.trip_centre_mm[1]]
        : [touch.trip_centre_mm[0], touch.trip_centre_mm[1] + sign * cfg.retract_mm];
      lines.push(
        `G1 X${fmt(retractCentre[0])} Y${fmt(retractCentre[1])} F${fmtFeed(cfg.feed_mm_min)}`,
        `G0 Z${fmt(safeZMachine)}`,
      );
    }
  }
  lines.push(
    "M5",
    `(Probe cycle done. Remove the ${cfg.kind === "touch_plate" ? "plate" : "stylus"}, verify DRO at the sheet corner/top,)`,
    `(then cycle start to end. Zero is only as good as the touches you confirmed.)`,
    "M0",
    "M30",
  );

  return {
    text: lines.join("\n") + "\n",
    touches,
    stock,
    stock_top_mm: top,
    z_zero: input.zZero,
    corner: cfg.corner,
    offset_update: cfg.offset_update,
    safe_z_machine_mm: safeZMachine,
    warnings,
    recovery,
  };
}

/** Verify a probe program against its plan: parses through
 * the extended G-code parser (probeProgram mode) and
 * cross-checks touch targets/feeds, compensated offset
 * updates gated by M0 pauses, spindle-off interlock, and the
 * unproven/recovery labelling. Problems are named; empty =
 * the program is the plan. This verifies the posted bytes,
 * never the machine. */
export function verifyStockProbeProgram(
  text: string,
  plan: StockProbePlan,
): { ok: boolean; problems: string[] } {
  const problems: string[] = [];
  const inch = text.includes("\nG20\n") || text.startsWith("G20");
  const tolMm = inch ? 0.03 : 0.001;
  if (!text.includes("UNPROVEN")) {
    problems.push("program header does not label the cycle UNPROVEN on this machine");
  }
  if (!/restore|re-run/i.test(text)) {
    problems.push("program carries no recovery instruction (restore old G54 / re-run)");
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
    problems.push(`probe program does not parse: ${e instanceof Error ? e.message : String(e)}`);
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
  plan.touches.forEach((touch, i) => {
    const got = probeTouches[i];
    if (!got) return;
    const wantTarget = touch.axis === "z"
      ? touch.target_z_machine_mm
      : touch.axis === "x"
        ? touch.target_centre_mm[0]
        : touch.target_centre_mm[1];
    if (got.axis !== touch.axis || Math.abs(got.target_mm - wantTarget) > tolMm) {
      problems.push(
        `${touch.axis} touch target is ${got.axis}${got.target_mm} mm, plan is ${touch.axis}${wantTarget} mm`,
      );
    }
    if (got.feed_mm_min === null || Math.abs(got.feed_mm_min - touch.feed_mm_min) > 0.5) {
      problems.push(
        `${touch.axis} touch feed is ${got.feed_mm_min} mm/min, plan is ${touch.feed_mm_min} mm/min`,
      );
    }
    // The M0 confirm gate sits between the touch and its
    // offset update (or, operator_dro, is the update prompt).
    const nextTouchLine = probeTouches[i + 1]?.line ?? Infinity;
    if (!pauses.some((p) => p > got.line && p < nextTouchLine)) {
      problems.push(`${touch.axis} touch has no M0 confirm gate after it`);
    }
    if (plan.offset_update === "g10_l20_1") {
      const update = offsetUpdates[i];
      if (!update) {
        problems.push(`${touch.axis} offset update missing (G10 L20.1)`);
        return;
      }
      if (update.axis !== touch.axis || Math.abs(update.value_mm - touch.dro_value_mm) > tolMm) {
        problems.push(
          `${touch.axis} offset update writes DRO ${update.axis}=${update.value_mm} mm, plan compensated value is ${touch.dro_value_mm} mm`,
        );
      }
      if (!pauses.some((p) => p > got.line && p < update.line)) {
        problems.push(
          `${touch.axis} offset update at line ${update.line} is not gated by an M0 confirm after the touch at line ${got.line}`,
        );
      }
    }
  });
  if (plan.offset_update === "operator_dro" && offsetUpdates.length > 0) {
    problems.push("operator_dro program emits G10 offset updates — it must prompt only");
  }
  return { ok: problems.length === 0, problems };
}
