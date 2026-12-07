#!/usr/bin/env bun
// execution/gcode_verify.test.ts — round-trip fallback-stock tests
// (V4.14 follow-up: gcode_verify.ts:253 prepareSim without bounds).
//
// The gap: roundTripVerify falls back to prepareSim's fresh
// derivation when the job has no `sim` section yet, and without
// geometry bounds that derivation anchors the stock at (0,0) —
// for an off-origin job the stock does not even cover the cuts,
// so the round-trip re-simulates against the wrong stock and
// passes vacuously (both grids cut nothing: 0 mismatches).
// The verdict alone cannot see the defect, so these tests pin
// the STOCK the round-trip ran against (RoundTripResult.stock):
// it must cover the bounds the cuts actually span.

import { describe, test, expect } from "bun:test";
import { prepareSim } from "./sim.ts";
import { roundTripVerify, toolpathCutBounds } from "./gcode_verify.ts";
import { flattenToolpaths } from "./moves.ts";
import type { ToolpathsIn, MoveIn } from "./moves.ts";
import { postJob } from "./posts/common.ts";
import type { JobIn } from "./posts/common.ts";
import { getPost } from "./posts/registry.ts";
import { parseGcode } from "./gcode_parse.ts";

function toolpathsWith(moves: MoveIn[], toolId = "EM3.17"): ToolpathsIn {
  return {
    version: 1,
    plan: "A",
    clearance_z_mm: 15,
    operations: [{
      operation: "pocket",
      layer: "L",
      tool_id: toolId,
      feed_mm_s: 10,
      plunge_mm_s: 5,
      spindle_rpm: 10000,
      pass: { kind: "rough", stepdown_index: null },
      moves,
    }],
    skipped: [],
    stats: { operations: 1, moves: moves.length, rapid: 0, feed: 0, arc: 0 },
  };
}

describe("toolpathCutBounds", () => {
  test("linear pocket: endpoints of below-top feeds only (rapids and above-top feeds excluded)", () => {
    const b = toolpathCutBounds(flattenToolpaths(toolpathsWith([
      { t: "rapid", x: 90, y: 90, z: 15 },
      { t: "feed", x: 10, y: 10, z: 15 },
      { t: "feed", x: 10, y: 10, z: 5 },
      { t: "feed", x: 20, y: 10, z: 5 },
      { t: "feed", x: 20, y: 20, z: 5 },
    ])), 10);
    expect(b).toEqual({ x_min: 10, x_max: 20, y_min: 10, y_max: 20 });
  });

  test("diagonal descent: contributes the top-plane crossing, not the above-stock start", () => {
    // Feed from (0,0,15) to (-50,-35,8) crosses z=10 at t=5/7:
    // (-35.714,-25). The start (0,0) is air and must not drag the bounds.
    const b = toolpathCutBounds(flattenToolpaths(toolpathsWith([
      { t: "rapid", x: 0, y: 0, z: 15 },
      { t: "feed", x: -50, y: -35, z: 8 },
    ])), 10);
    expect(b!.x_min).toBe(-50);
    expect(b!.x_max).toBeCloseTo(-250 / 7, 9);
    expect(b!.y_min).toBe(-35);
    expect(b!.y_max).toBeCloseTo(-25, 9);
  });

  test("ascending feed: contributes the start and the crossing, not the above-stock end", () => {
    // Feed from (10,10,5) to (20,10,15) crosses z=10 at (15,10).
    const b = toolpathCutBounds(flattenToolpaths(toolpathsWith([
      { t: "rapid", x: 10, y: 10, z: 15 },
      { t: "feed", x: 10, y: 10, z: 5 },
      { t: "feed", x: 20, y: 10, z: 15 },
    ])), 10);
    expect(b).toEqual({ x_min: 10, x_max: 15, y_min: 10, y_max: 10 });
  });

  test("180-degree arc: the bulge (a full radius past the chord) is inside the bounds", () => {
    // Arc from (-40,-35) to (-40,-25), centre (-40,-30), r=5,
    // CCW through angle 0: bulges to (-35,-30).
    const b = toolpathCutBounds(flattenToolpaths(toolpathsWith([
      { t: "rapid", x: -40, y: -35, z: 15 },
      { t: "feed", x: -40, y: -35, z: 8 },
      { t: "arc", x: -40, y: -25, z: 8, i: 0, j: 5, cw: false },
    ])), 10);
    expect(b).toEqual({ x_min: -40, x_max: -35, y_min: -35, y_max: -25 });
  });

  test("helical arc starting at the stock top: the full swept arc is the cut", () => {
    // Container's ramp entry, in miniature: start (36.613,77.7,12),
    // end (34.788,77.7,11.25), centre (35.7,77.7), r=0.913, sweep pi:
    // the arc bulges to y=78.613, past both endpoints' y=77.7.
    // (The recorded end x=34.788 sits 0.001 off the circle, so the
    // cardinal extreme 35.7-0.913=34.787 wins over the endpoint.)
    const b = toolpathCutBounds(flattenToolpaths(toolpathsWith([
      { t: "rapid", x: 36.613, y: 77.7, z: 15 },
      { t: "feed", x: 36.613, y: 77.7, z: 12 },
      { t: "arc", x: 34.788, y: 77.7, z: 11.25, i: -0.913, j: 0, cw: false },
    ])), 12);
    expect(b!.x_min).toBeCloseTo(34.787, 9);
    expect(b!.x_max).toBeCloseTo(36.613, 9);
    expect(b!.y_min).toBe(77.7);
    expect(b!.y_max).toBeCloseTo(78.613, 9);
  });

  test("nothing below the stock top: null (caller keeps prepareSim's derivation)", () => {
    expect(toolpathCutBounds(flattenToolpaths(toolpathsWith([
      { t: "rapid", x: 90, y: 90, z: 15 },
      { t: "feed", x: 10, y: 10, z: 15 },
    ])), 10)).toBeNull();
  });
});

// A job whose cuts sit off-origin: a 10x10 pocket (with a 180-degree
// arc on one side, bulging 5 mm past the chord) plus one drill peck.
// `x0, y0` is the pocket's min corner; the arc bulge extends the cut
// bounds to x0+15. No `sim` section unless `withSim` is set.
function offOriginJob(x0: number, y0: number, withSim: boolean): Record<string, unknown> {
  const job: Record<string, unknown> = {
    job_id: "off-origin-test",
    toolpaths: {
      version: 1,
      plan: "A",
      clearance_z_mm: 15,
      operations: [
        {
          operation: "drill",
          layer: "L__DRILL_D2.25",
          tool_id: "D2.25",
          feed_mm_s: 4,
          plunge_mm_s: 4,
          spindle_rpm: 20000,
          pass: { kind: "rough", stepdown_index: null },
          moves: [
            { t: "rapid", x: x0 + 5, y: y0 + 5, z: 15 },
            { t: "feed", x: x0 + 5, y: y0 + 5, z: 7.75 },
            { t: "rapid", x: x0 + 5, y: y0 + 5, z: 15 },
          ],
        },
        {
          operation: "pocket",
          layer: "L__POCKET_D1.50",
          tool_id: "EM3.17",
          feed_mm_s: 15.88,
          plunge_mm_s: 5.29,
          spindle_rpm: 20000,
          pass: { kind: "rough", stepdown_index: null },
          moves: [
            { t: "rapid", x: x0, y: y0, z: 15 },
            { t: "feed", x: x0, y: y0, z: 8 },
            { t: "feed", x: x0 + 10, y: y0, z: 8 },
            { t: "arc", x: x0 + 10, y: y0 + 10, z: 8, i: 0, j: 5, cw: false },
            { t: "feed", x: x0, y: y0 + 10, z: 8 },
            { t: "feed", x: x0, y: y0, z: 8 },
          ],
        },
      ],
      skipped: [],
      stats: { operations: 2, moves: 9, rapid: 0, feed: 0, arc: 0 },
    },
    tool_plan: {
      chosen: "A",
      plans: [{
        id: "A",
        tools: [
          { id: "D2.25", dia_mm: 2.25, kind: "drill" },
          { id: "EM3.17", dia_mm: 3.175, kind: "endmill" },
        ],
      }],
    },
    parts: [{ z_top: 10 }],
    z_top: 10,
    suggested_material: { x: 120, y: 80, thickness: 10 },
  };
  if (withSim) {
    job.sim = {
      stock: { x_min: -60, y_min: -40, x_mm: 120, y_mm: 80, top_mm: 10, suggested_thickness_mm: 10 },
      pitch_mm: 0.05,
    };
  }
  return job;
}

/** Post the job through masso-mm, parse the file back, round-trip it. */
function roundTrip(job: Record<string, unknown>) {
  const jobIn = {
    job_id: job.job_id as string,
    toolpaths: job.toolpaths,
    planTools: [
      { id: "D2.25", name: "Drill 2.25 mm", toolNumber: 2, diaMm: 2.25, kind: "drill" },
      { id: "EM3.17", name: "End Mill 1/8in", toolNumber: 1, diaMm: 3.175, kind: "endmill" },
    ],
    stockTopMm: 10,
    zZero: "top",
  } as JobIn;
  const posted = postJob(jobIn, getPost("masso-mm"));
  const parsed = parseGcode(posted.text, {
    stockTopMm: 10,
    zZero: "top",
    toolByNumber: new Map([[1, "EM3.17"], [2, "D2.25"]]),
  });
  return roundTripVerify(job, parsed);
}

describe("roundTripVerify fallback stock", () => {
  test("off-origin job, no sim section: the fallback stock covers the cuts", () => {
    const job = offOriginJob(-50, -35, false);
    const r = roundTrip(job);
    // The cuts span x -50..-35 (arc bulge), y -35..-25; the
    // (0,0)-anchored fallback stock covers none of it.
    const bounds = toolpathCutBounds(prepareSim(job).flat, 10)!;
    expect(bounds).toEqual({ x_min: -50, x_max: -35, y_min: -35, y_max: -25 });
    expect(r.stock.x_min).toBeLessThanOrEqual(bounds.x_min);
    expect(r.stock.x_min + r.stock.x_mm).toBeGreaterThanOrEqual(bounds.x_max);
    expect(r.stock.y_min).toBeLessThanOrEqual(bounds.y_min);
    expect(r.stock.y_min + r.stock.y_mm).toBeGreaterThanOrEqual(bounds.y_max);
    // Minimal shift: the stock is anchored on the cuts, not (0,0).
    expect(r.stock.x_min).toBe(-50);
    expect(r.stock.y_min).toBe(-35);
    // The posted G-code is correct, so the round-trip still verifies.
    expect(r.verified).toBe(true);
  });

  test("control: on-origin job, no sim section — (0,0) stock is already right", () => {
    const job = offOriginJob(10, 10, false);
    const r = roundTrip(job);
    expect(r.stock.x_min).toBe(0);
    expect(r.stock.y_min).toBe(0);
    expect(r.verified).toBe(true);
  });

  test("control: job WITH a sim section takes the recorded stock, untouched", () => {
    const job = offOriginJob(-50, -35, true);
    const r = roundTrip(job);
    expect(r.stock.x_min).toBe(-60);
    expect(r.stock.y_min).toBe(-40);
    expect(r.stock.x_mm).toBe(120);
    expect(r.stock.y_mm).toBe(80);
    expect(r.verified).toBe(true);
  });
});
