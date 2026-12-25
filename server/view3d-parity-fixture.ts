// server/view3d-parity-fixture.ts — the view3d probe's parity
// fixture (v428view3dparity).
//
// The probe borrows a real machine + clamp inventory (T-track
// slots x@6, x@84, y@144; test-tt-clamp 20x12, count 4) because
// the init home's T-track is a placeholder and guides refuse
// there. This fixture used to be copied at probe time from
// OUTSIDE the repo (goals/.../hidden_files/parity_2026-11-23/
// home/); the Dec 21, 2026 cleanup archived that home to
// hidden_files/archive-2026-12-21/parity_2026-11-23/, and the
// probe died pre-Chrome at the cp with a bare ShellError.
//
// The documents below are the archived fixture's machine.json
// and clamps.json VERBATIM (read from the archive Dec 25, 2026;
// run-screenshots.ts inlines the same slots/clamp, labelled test
// fixture — the in-repo precedent). In-repo now: the probe is
// self-contained on any checkout, no goals-tree reach, and the
// values are provenance-labelled test-fixture numbers, never
// Brandon's real T-track measurements (still unknown) and never
// fabricated pins — guides placement remains whatever current
// guides logic returns for the container job; the probe page
// asserts rendered clamp boxes match the job's own clamps.
import { writeFileSync } from "node:fs";
import { join } from "node:path";

export const VIEW3D_PARITY_MACHINE = {
  bed: { depth_mm: 1222.4, width_mm: 1222.4 },
  controller: "masso",
  default_material: null,
  id: "onefinity-elite-foreman",
  name: "Onefinity Elite (Masso) Foreman",
  t_track: {
    placeholder: false,
    slot_width_mm: 8.0,
    slots: [
      { at_y_mm: 6.0, axis: "x", from_x_mm: 0.0, placeholder: false, to_x_mm: 1222.4 },
      { at_y_mm: 84.0, axis: "x", from_x_mm: 0.0, placeholder: false, to_x_mm: 1222.4 },
      { at_x_mm: 144.0, axis: "y", from_y_mm: 0.0, placeholder: false, to_y_mm: 1222.4 },
    ],
  },
  version: 1,
} as const;

export const VIEW3D_PARITY_CLAMPS = {
  clamps: [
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
  ],
  version: 1,
} as const;

/** Write the parity fixture into a scratch probe home. Refuses
 * by name (never a bare cp/ShellError death) when the home is
 * not writable. */
export async function applyView3dParityFixture(home: string): Promise<void> {
  try {
    writeFileSync(
      join(home, "machine.json"),
      JSON.stringify(VIEW3D_PARITY_MACHINE, null, 2) + "\n",
    );
    writeFileSync(
      join(home, "clamps.json"),
      JSON.stringify(VIEW3D_PARITY_CLAMPS, null, 2) + "\n",
    );
  } catch (e: any) {
    throw new Error(
      `view3d_parity_fixture_write_failed: cannot write parity ` +
        `fixture into probe home ${home} (${e?.message ?? e}); ` +
        `remedy: point the probe at a writable scratch home ` +
        `(TMPDIR under ~/workspace/tmp-scratch) and re-run`,
    );
  }
}
