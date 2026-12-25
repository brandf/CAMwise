// server/view3d_parity_fixture.test.ts — view3d probe parity
// fixture (v428view3dparity, Round 10 residual of
// v428runlaunchers).
//
// Measured on base v4 770f32af (deep TMPDIR): `bun
// server/run-view3d-probe.ts` plans + toolpaths the container
// job (~19 s), then dies pre-Chrome at the parity-fixture cp
// (run-view3d-probe.ts:118) with a bare ShellError — the fixture
// home it copies machine.json/clamps.json from,
// goals/.../hidden_files/parity_2026-11-23/home/, was archived
// by the Dec 21, 2026 cleanup to
// hidden_files/archive-2026-12-21/parity_2026-11-23/ (fixture
// intact there: machine slots x@6/x@84/y@144 placeholder:false,
// clamps test-tt-clamp 20x12 count 4). The agent cannot probe
// 3D view parity at all, and the failure names neither cause
// nor remedy. run-screenshots.ts already inlines the same
// fixture values (labelled test fixture, copied from the parity
// home) — the sanctioned in-repo precedent.
//
// What parity compares: the probe page reads the job's own
// guides-placed clamps and asserts the rendered boxes match
// them — rendering fidelity, not placement policy. The fixture
// only needs to let guides place clamps on the container job.
//
// M2 shape this leg pins:
//   - applyView3dParityFixture(home) succeeds with NO external
//     fixture path (in-repo sourced, provenance labelled) and
//     writes machine.json/clamps.json carrying the archived
//     fixture's exact slots + clamp (never fabricated pins).
//   - Hostile: an unwritable home refuses by name
//     (view3d_parity_fixture_write_failed) with a remedy,
//     never a bare ShellError/cp death.
//   - Census: neither the probe nor the fixture module reaches
//     outside the repo (no parity_2026-11-23 / goals path).
//
// Run: TMPDIR=~/workspace/tmp-scratch bun test server/view3d_parity_fixture.test.ts
import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { applyView3dParityFixture } from "./view3d-parity-fixture";

const REPO = join(import.meta.dir, "..");
const SCRATCH_ROOT =
  process.env.TMPDIR ?? join(REPO, "..", "tmp-scratch");
const SCRATCH = join(SCRATCH_ROOT, `v428view3dparity-${process.pid}`);

describe("view3d parity fixture (v428view3dparity)", () => {
  test("apply writes the archived fixture's exact machine + clamps, no external path", async () => {
    const home = join(SCRATCH, "home");
    mkdirSync(home, { recursive: true });
    try {
      await applyView3dParityFixture(home, REPO);
      const machine = JSON.parse(readFileSync(join(home, "machine.json"), "utf8"));
      expect(machine.t_track.placeholder).toBe(false);
      expect(machine.t_track.slot_width_mm).toBe(8.0);
      expect(machine.t_track.slots).toEqual([
        { at_y_mm: 6.0, axis: "x", from_x_mm: 0.0, placeholder: false, to_x_mm: 1222.4 },
        { at_y_mm: 84.0, axis: "x", from_x_mm: 0.0, placeholder: false, to_x_mm: 1222.4 },
        { at_x_mm: 144.0, axis: "y", from_y_mm: 0.0, placeholder: false, to_y_mm: 1222.4 },
      ]);
      const clamps = JSON.parse(readFileSync(join(home, "clamps.json"), "utf8"));
      expect(clamps.clamps).toEqual([
        {
          count: 4,
          footprint_mm: [20, 12],
          id: "test-tt-clamp",
          keep_out_mm: 5,
          method: "t_track_clamp",
          notes: "SCRATCH TEST FIXTURE ONLY — not a real clamp measurement.",
          t_track: true,
          type: "top_down",
        },
      ]);
    } finally {
      rmSync(SCRATCH, { recursive: true, force: true });
    }
  });

  test("hostile: unwritable home refuses by name with remedy", async () => {
    const blocker = join(SCRATCH, "blocker");
    mkdirSync(SCRATCH, { recursive: true });
    writeFileSync(blocker, "not a directory");
    try {
      let err: Error | null = null;
      try {
        await applyView3dParityFixture(join(blocker, "home"), REPO);
      } catch (e: any) {
        err = e;
      }
      expect(err).not.toBeNull();
      expect(String(err!.message)).toContain("view3d_parity_fixture_write_failed");
      expect(String(err!.message)).toMatch(/remedy|writable|scratch/i);
    } finally {
      rmSync(SCRATCH, { recursive: true, force: true });
    }
  });

  test("census: probe + fixture module reach nowhere outside the repo", () => {
    for (const f of ["run-view3d-probe.ts", "view3d-parity-fixture.ts"]) {
      const src = readFileSync(join(import.meta.dir, f), "utf8");
      // Strip comments: provenance may name the archive; code may not reach it.
      const code = src.replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
      expect(code).not.toContain("parity_2026-11-23");
      expect(code).not.toContain("onshape-to-vcarve");
    }
    const probe = readFileSync(join(import.meta.dir, "run-view3d-probe.ts"), "utf8");
    expect(probe).toContain("applyView3dParityFixture");
  });
});
