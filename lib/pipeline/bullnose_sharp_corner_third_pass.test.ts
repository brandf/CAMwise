// v427sharpplanthirdpass (gated-queue item 7, V4.17
// follow-up): a floor-filleted pocket with SHARP plan corners.
// The bull-nose finish (same diameter as the rough) shapes the
// floor fillet along the straight walls, but a round tool
// cannot reach a sharp inside plan corner: the corner wedge
// (R6.35 disc in a square corner, 8.65 mm2/corner) stays uncut
// full-depth. Reproduced first-hand on v4 eb68f0fc
// (~/workspace/tmp-scratch/v427sharpplanthirdpass/probe.ts):
// 60x40x5 sharp pocket, R2 floor fillet, chosen plan
// EM12.70 rough + BR12.70R2.00 finish only — even with
// finish_corners=true, because finishVariant skips pockets
// that already carry a rough+finish pair. Sim-verify stock
// validation: stock_extra 148.1 mm3, worst cluster at a pocket
// corner, oopsie 0; the plan note ("floor fillet to R2.00 mm
// (bull-nose)") never mentions the corners. The fixture
// machined_bullnose.step deliberately rounds its plan corners
// R8 so the 12.70 bull-nose can reach them
// (scripts/make_machined_bullnose.ts header: a sharp corner
// would leave ~176 mm3 — this slice).
//
// Fix shape (M2, following the bull-nose/finish patterns): a
// third pass — a SMALLER bull-nose finish with the same corner
// radius (smallest standard diameter below the rough that
// still carries the fillet, dia > 2*rc; BR4.76R2.00 here). Its
// torus shapes the fillet exactly like the first finish, so
// it clears the corner wedge down to R2.38 with no gouge. A
// flat small endmill finish contour to the floor is NOT an
// option: measured oopsie 132.2 mm3 (it cuts the fillet band
// along every wall). Hand-added BR4.76R2.00 third pass in sim:
// extra 148.1 -> 16.0 mm3, oopsie 0. The remaining R2.38
// corner radius is named in the pass note, never claimed as
// the sharp design corner.
//
// Hostile cases: rounded plan corners the rough already
// reaches (R8 >= R6.35) and corners already at the smallest
// bull-nose radius gain NO spurious pass; where no smaller
// bull-nose can carry the fillet (or finish_corners is off),
// the finish note names the corner radius left instead of
// staying silent. The third contour must not gouge walls/
// floor or cut outside the pocket (generator test below).
//
// Run: bun test lib/pipeline/bullnose_sharp_corner_third_pass.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdirSync, rmSync } from "node:fs";
import { planTools, TOOLPLAN_DEFAULTS, choosePlan, type PlanInputLayer } from "./toolplan.ts";
import { toolpathsEnvelope } from "../execution/toolpaths.ts";

const TMP = join(process.env.HOME!, "workspace/tmp-scratch/v427sharpplanthirdpass-test");
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

// 60x40x5 pocket, floor z9, R2 floor fillet — the
// machined_bullnose footprint with the plan-corner radius
// varied (0 = sharp, as pocketCornerRadius records it).
function pocket(cornerRadiusMm: number): PlanInputLayer {
  return {
    layer: "POCKET_D5.00",
    operation: "pocket",
    start_depth: 0,
    cut_depth: 5,
    floor_z: 9,
    est: {
      depth_mm: 5,
      area_mm2: 2400,
      min_width_mm: 40,
      perimeter_mm: 200,
      corner_radius_mm: cornerRadiusMm,
      floor_fillet_radius_mm: 2,
      bbox_mm: [-30, -20, 30, 20],
    },
  };
}

describe("sharp plan corners after bull-nose (v427sharpplanthirdpass)", () => {
  test("sharp corners: third pass is a smaller bull-nose, corners named to R2.38", () => {
    const tp = planTools([pocket(0)], TOOLPLAN_DEFAULTS, 80);
    expect(tp.error).toBeNull();
    // The EM12.70 candidate carries the explicit third pass.
    const big = tp.plans.find((p) =>
      p.layers.some((l) => l.kind === "rough" && l.tool_id === "EM12.70"),
    )!;
    expect(big).toBeDefined();
    const entries = big.layers.filter((l) => l.layer === "POCKET_D5.00");
    expect(entries.map((l) => `${l.kind}:${l.tool_id}`)).toEqual([
      "rough:EM12.70",
      "finish:BR12.70R2.00",
      "finish:BR4.76R2.00",
    ]);
    const third = big.tools.find((t) => t.id === "BR4.76R2.00")!;
    expect(third.kind).toBe("bull-nose");
    expect(third.corner_radius_mm).toBe(2);
    expect(entries[2]!.note).toContain("third pass");
    expect(entries[2]!.note).toContain("corners to R2.38");
    // Every candidate reaches R2.38 corners (base assignment,
    // like the fillet finish itself — a plan without it does
    // not make the part): either the third pass, or a rough
    // already at the smallest bull-nose diameter. Ranking
    // prices the extra tool change, so the chosen plan may be
    // the EM4.76 candidate — same corner radius either way,
    // and its note names the R2.38 left.
    for (const p of tp.plans) {
      const es = p.layers.filter((l) => l.layer === "POCKET_D5.00");
      const minFinishR = Math.min(
        ...es
          .filter((l) => l.kind === "finish")
          .map((l) => p.tools.find((t) => t.id === l.tool_id)!.dia_mm / 2),
      );
      expect(minFinishR).toBeCloseTo(4.7625 / 2, 9);
    }
    const chosen = choosePlan(tp.plans)!;
    const chosenEntries = chosen.layers.filter((l) => l.layer === "POCKET_D5.00");
    expect(chosenEntries.map((l) => l.note).join("\n")).toContain("R2.38");
  });

  test("hostile: rounded R8 corners the bull-nose reaches gain no third pass", () => {
    const tp = planTools([pocket(8)], TOOLPLAN_DEFAULTS, 80);
    expect(tp.error).toBeNull();
    const chosen = choosePlan(tp.plans)!;
    const entries = chosen.layers.filter((l) => l.layer === "POCKET_D5.00");
    expect(entries.map((l) => `${l.kind}:${l.tool_id}`)).toEqual([
      "rough:EM12.70",
      "finish:BR12.70R2.00",
    ]);
    expect(entries[1]!.note).not.toContain("corners left");
  });

  test("rounded R3 corners (below rough R, above third-pass R) get the third pass", () => {
    const tp = planTools([pocket(3)], TOOLPLAN_DEFAULTS, 80);
    expect(tp.error).toBeNull();
    const big = tp.plans.find((p) =>
      p.layers.some((l) => l.kind === "rough" && l.tool_id === "EM12.70"),
    )!;
    expect(big).toBeDefined();
    const entries = big.layers.filter((l) => l.layer === "POCKET_D5.00");
    expect(entries.map((l) => l.tool_id)).toEqual(["EM12.70", "BR12.70R2.00", "BR4.76R2.00"]);
  });

  test("hostile: no smaller bull-nose carries the fillet — corners named, no spurious pass", () => {
    // Only the 3/16" size on the shelf: rough EM4.76 +
    // BR4.76R2.00, and no standard diameter below it exceeds
    // 2*rc = 4 mm, so no third bull-nose exists. The finish
    // note must name the corner radius left (R2.38), not
    // claim the sharp corner.
    const tp = planTools(
      [pocket(0)],
      { ...TOOLPLAN_DEFAULTS, standard_endmills_in: [0.1875], standard_endmills_mm: [] },
      80,
    );
    expect(tp.error).toBeNull();
    const chosen = choosePlan(tp.plans)!;
    const entries = chosen.layers.filter((l) => l.layer === "POCKET_D5.00");
    expect(entries.map((l) => `${l.kind}:${l.tool_id}`)).toEqual([
      "rough:EM4.76",
      "finish:BR4.76R2.00",
    ]);
    expect(entries[1]!.note).toContain("corners left R2.38");
    expect(entries[1]!.note).toContain("no smaller bull-nose");
  });

  test("hostile: finish_corners off — no third pass, corners left named", () => {
    const tp = planTools(
      [pocket(0)],
      { ...TOOLPLAN_DEFAULTS, finish_corners: false },
      80,
    );
    expect(tp.error).toBeNull();
    const chosen = choosePlan(tp.plans)!;
    const entries = chosen.layers.filter((l) => l.layer === "POCKET_D5.00");
    expect(entries.map((l) => `${l.kind}:${l.tool_id}`)).toEqual([
      "rough:EM12.70",
      "finish:BR12.70R2.00",
    ]);
    expect(entries[1]!.note).toContain("corners left R6.35");
  });

  test("generator: third contour reaches the corner offset, never outside the pocket", () => {
    const tp = planTools([pocket(0)], TOOLPLAN_DEFAULTS, 80);
    // Fly the EM12.70 candidate explicitly: it is the one
    // carrying the third-pass contour (the chosen plan may
    // reach R2.38 via the small rough instead).
    const chosen = tp.plans.find((p) =>
      p.layers.some((l) => l.kind === "rough" && l.tool_id === "EM12.70"),
    )!;
    expect(chosen).toBeDefined();
    const dir = join(TMP, "job");
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const lwpolyline = (name: string, pts: [number, number][]): string => {
      const body = pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
      return `  0\nLWPOLYLINE\n  8\n${name}\n 90\n${pts.length}\n 70\n1\n${body}`;
    };
    writeFileSync(
      join(dir, "job.dxf"),
      `  0\nSECTION\n  2\nENTITIES\n${lwpolyline("POCKET_D5.00", [[-30, -20], [30, -20], [30, 20], [-30, 20]])}  0\nENDSEC\n  0\nEOF\n`,
    );
    writeFileSync(
      join(dir, "job.json"),
      JSON.stringify({
        job_version: 2,
        job_id: "sharp-corner-third-pass",
        z_top: 14,
        parts: null,
        material: null,
        suggested_material: { x: 140, y: 100, thickness: 14 },
        layers: [pocket(0)],
        tool_plan: { chosen: chosen.id, plans: tp.plans },
        cut_order: ["drill", "pocket", "profile"],
      }),
    );
    type Move = { t: string; x?: number; y?: number; z?: number };
    const out = toolpathsEnvelope(dir) as unknown as {
      ok: boolean;
      toolpaths?: { operations: { tool_id: string; pass: { kind: string }; moves: Move[] }[] };
    };
    expect(out.ok).toBe(true);
    const third = out.toolpaths!.operations.find((o) => o.tool_id === "BR4.76R2.00")!;
    expect(third).toBeDefined();
    expect(third.pass.kind).toBe("finish");
    const feeds = third.moves.filter((m) => m.t !== "rapid" && m.x !== undefined);
    expect(feeds.length).toBeGreaterThan(0);
    // Contour offset is the third tool's radius (2.38125) from
    // every wall — it reaches into the corner the BR12.70
    // contour (offset 6.35) cannot, and the disc (centre +/-
    // radius) never crosses a wall: no cut outside the pocket,
    // no wall gouge. Bottom of the contour is the floor z9;
    // the torus (rc = fillet R2) shapes the fillet, as the
    // first finish does.
    const r = 4.7625 / 2;
    expect(Math.min(...feeds.map((m) => m.x!))).toBeCloseTo(-30 + r, 3);
    expect(Math.max(...feeds.map((m) => m.x!))).toBeCloseTo(30 - r, 3);
    expect(Math.min(...feeds.map((m) => m.y!))).toBeCloseTo(-20 + r, 3);
    expect(Math.max(...feeds.map((m) => m.y!))).toBeCloseTo(20 - r, 3);
    expect(Math.min(...feeds.map((m) => m.z!))).toBeCloseTo(9, 3);
  });
});
