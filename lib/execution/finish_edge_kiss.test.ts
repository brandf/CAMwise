// v427ballnoseedgekiss (gated-queue item 5, V4.15 follow-up):
// the finish raster's edge passes run ON the patch boundary, so
// where the sculpted surface meets a neighbour wall ABOVE the
// patch edge the ball (centre = surface + R*normal) overhangs
// the footprint and kisses the wall's base. Today that only
// surfaces downstream as a sim-verify gouge FAIL, after posting
// geometry exists. Reproduced first-hand on v4 befae01e
// (~/workspace/tmp-scratch/v427ballnoseedgekiss/probe.ts):
// planar patch z=5 in stock top 10 generated 295 moves ok, then
// simVerifyEnvelope = sim_mismatch, 131211 gouge columns, worst
// 5 mm. No corpus case reaches it (stored bench jobs carry 0
// finish layers; the dome fixture's edge is the plate side
// BELOW the rim), so these are hand-built synth jobs, plainly.
//
// Expected movement (refuse-named variant; an edge inset/clip
// loses required edge coverage and that sub-choice is Brandon's,
// not picked silently here): generation refuses pre-posting with
// finish_edge_kiss naming the finish layer, the edge location,
// the intended neighbour floor and the ball envelope there —
// exactly when the ball would cut below the intended floor
// outside the footprint (the sim verifier's F semantics:
// stock top default, pocket/facing floors, profile kerf).
// Edges meeting air / a deeper neighbour / the profile kerf
// fly byte-identical to before.
//
// Run: bun test lib/execution/finish_edge_kiss.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import { join } from "node:path";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { toolpathsEnvelope } from "./toolpaths.ts";

const SYNTH_DIRS: string[] = [];
afterAll(() => {
  for (const d of SYNTH_DIRS) rmSync(d, { recursive: true, force: true });
});

// Sculpted patch footprint (10,10)-(30,22), z 5 at x=10 rising
// to 7 at x=30 (bilinear), part/stock top 10: a neighbour top
// face stands 3-5 mm above every patch edge.
const SURFACE = {
  kind: "bspline",
  nurbs: {
    degreeU: 1, degreeV: 1,
    poles: [
      [{ x: 10, y: 10, z: 5 }, { x: 10, y: 22, z: 5 }],
      [{ x: 30, y: 10, z: 7 }, { x: 30, y: 22, z: 7 }],
    ],
    knotsU: [0, 1], knotsV: [0, 1],
    multiplicitiesU: [2, 2], multiplicitiesV: [2, 2],
    periodicU: false, periodicV: false,
  },
  uv: [0, 1, 0, 1], bbox: [10, 10, 30, 22],
  normal: { x: 0, y: 0, z: 1 }, centerUv: [0.5, 0.5],
};

function lwpolyline(layer: string, pts: [number, number][]): string {
  const body = pts.map(([x, y]) => ` 10\n${x}\n 20\n${y}\n`).join("");
  return `  0\nLWPOLYLINE\n  8\n${layer}\n 90\n${pts.length}\n 70\n1\n${body}`;
}
const SURROUND: [number, number][] = [[0, 0], [40, 0], [40, 32], [0, 32]];
const OUTLINE: [number, number][] = [[10, 10], [30, 10], [30, 22], [10, 22]];

const BALL = {
  id: "T1", kind: "ball-nose", dia_mm: 6.35, feed_mm_s: 30,
  plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 1, stepover_mm: 2,
};
const EM = {
  id: "T2", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30,
  plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.54,
};

type Out = {
  ok: boolean; error?: string; message?: string;
  toolpaths?: { operations: { layer: string; moves: unknown[] }[] };
};

function run(extra: {
  layers?: Record<string, unknown>[];
  planLayers?: Record<string, unknown>[];
  tools?: Record<string, unknown>[];
  dxf?: string;
  surface?: unknown;
  startDepth?: number;
  cutDepth?: number;
} = {}): Out {
  const dir = mkdtempSync(join(process.cwd(), ".finish-edgekiss-synth-"));
  SYNTH_DIRS.push(dir);
  writeFileSync(join(dir, "job.dxf"),
    `  0\nSECTION\n  2\nENTITIES\n${extra.dxf ?? ""}  0\nENDSEC\n  0\nEOF\n`);
  writeFileSync(join(dir, "job.json"), JSON.stringify({
    job_version: 3, job_id: "edgekiss-synth", z_top: 10, parts: null,
    material: { thickness: 10 },
    suggested_material: { x: 40, y: 32, thickness: 10 },
    layers: [{
      layer: "FINISH_SCULPTED_1", operation: "finish",
      start_depth: extra.startDepth ?? 3, cut_depth: extra.cutDepth ?? 2,
      surface: extra.surface ?? SURFACE,
    }, ...(extra.layers ?? [])],
    tool_plan: {
      chosen: "A",
      plans: [{
        id: "A", tools: [BALL, ...(extra.tools ?? [])],
        layers: [{
          operation: "finish", kind: "ball-nose", layer: "FINISH_SCULPTED_1",
          tool_id: "T1", allowance_mm: 0, tabs: null,
        }, ...(extra.planLayers ?? [])],
      }],
    },
    cut_order: ["pocket", "finish", "profile"],
  }));
  return toolpathsEnvelope(dir) as unknown as Out;
}

function pocket(cutDepth: number) {
  return {
    layers: [{ layer: "POCKET", operation: "pocket", start_depth: 0, cut_depth: cutDepth }],
    planLayers: [{
      operation: "pocket", kind: "endmill", layer: "POCKET",
      tool_id: "T2", allowance_mm: 0, tabs: null,
    }],
    tools: [EM],
    dxf: lwpolyline("POCKET", SURROUND),
  };
}

describe("ball-nose finish edge-kiss vs neighbour wall (v427ballnoseedgekiss)", () => {
  test("wall above edge (uncut top face) refuses finish_edge_kiss pre-posting", () => {
    const out = run();
    expect(out.ok).toBe(false);
    expect(out.error).toBe("finish_edge_kiss");
    expect(out.message).toContain("FINISH_SCULPTED_1");
  });

  test("neighbour pocket floor above the edge refuses, naming that layer", () => {
    // Pocket floor z=8 surrounds the patch (edge z 5-7): the ball
    // envelope outside the footprint dips to the edge z, below 8.
    const out = run(pocket(2));
    expect(out.ok).toBe(false);
    expect(out.error).toBe("finish_edge_kiss");
    expect(out.message).toContain("POCKET");
  });

  test("neighbour pocket deeper than the envelope flies", () => {
    // Pocket floor z=2: intended floor outside the footprint is
    // below the ball envelope everywhere — no kiss, no refusal.
    const out = run(pocket(8));
    expect(out.ok).toBe(true);
    const fin = out.toolpaths!.operations.find((o) => o.layer === "FINISH_SCULPTED_1")!;
    expect(fin.moves.length).toBeGreaterThan(0);
  });

  test("pocket floor below every edge, footprint as island, flies", () => {
    // Pocket floor z=4 surrounds the patch but does not cover the
    // footprint (even-odd island): F outside = 4, below the ball
    // envelope (edge z 5-7) — no kiss. Interior samples must not
    // be judged against the stock top.
    const out = run({
      layers: [{ layer: "POCKET", operation: "pocket", start_depth: 0, cut_depth: 6 }],
      planLayers: [{
        operation: "pocket", kind: "endmill", layer: "POCKET",
        tool_id: "T2", allowance_mm: 0, tabs: null,
      }],
      tools: [EM],
      dxf: lwpolyline("POCKET", SURROUND) + lwpolyline("POCKET", OUTLINE),
    });
    expect(out.ok).toBe(true);
  });

  test("patch crowning the part top flies (envelope never below stock top)", () => {
    const crown = {
      ...SURFACE,
      nurbs: {
        ...SURFACE.nurbs,
        poles: [
          [{ x: 10, y: 10, z: 10 }, { x: 10, y: 22, z: 10 }],
          [{ x: 30, y: 10, z: 10 }, { x: 30, y: 22, z: 10 }],
        ],
      },
    };
    const out = run({ surface: crown, startDepth: 0, cutDepth: 0.001 });
    expect(out.ok).toBe(true);
  });

  test("edge on the profile outline flies: overhang lands in the kerf", () => {
    const out = run({
      layers: [{ layer: "PROFILE", operation: "profile", start_depth: 0, cut_depth: 10 }],
      planLayers: [{
        operation: "profile", kind: "endmill", layer: "PROFILE",
        tool_id: "T2", allowance_mm: 0, tabs: null,
      }],
      tools: [EM],
      dxf: lwpolyline("PROFILE", OUTLINE),
    });
    expect(out.ok).toBe(true);
  });

  test("hostile: kerf narrower than the ball reach still refuses", () => {
    // Profile tool dia 3 (kerf reach 1.5) vs ball R 3.175: beyond
    // the kerf the envelope (<= 8.175 at the low edge) cuts below
    // the stock top — sim-verify gouge today, named refusal now.
    const out = run({
      layers: [{ layer: "PROFILE", operation: "profile", start_depth: 0, cut_depth: 10 }],
      planLayers: [{
        operation: "profile", kind: "endmill", layer: "PROFILE",
        tool_id: "T3", allowance_mm: 0, tabs: null,
      }],
      tools: [{ ...EM, id: "T3", dia_mm: 3 }],
      dxf: lwpolyline("PROFILE", OUTLINE),
    });
    expect(out.ok).toBe(false);
    expect(out.error).toBe("finish_edge_kiss");
  });
});
