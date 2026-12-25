// server/view3d-parity-fixture.ts — the view3d probe's parity
// fixture application, extracted verbatim from
// run-view3d-probe.ts (v428view3dparity M1).
//
// The probe borrows the parity fixture's real machine + clamp
// inventory (T-track slots x@6, x@84, y@144; test-tt-clamp
// 20x12, count 4) because the init home's T-track is a
// placeholder and guides refuse there. The fixture lived
// OUTSIDE the repo at
// goals/.../hidden_files/parity_2026-11-23/home/ and the
// Dec 21, 2026 cleanup archived it to
// hidden_files/archive-2026-12-21/parity_2026-11-23/ — so on
// base v4 770f32af the probe dies at the cp below, pre-Chrome,
// with a bare ShellError after ~19 s of init+plan+toolpaths.
// M2 sources the fixture legitimately (never fabricated pins)
// or refuses by name with a remedy.
import { join } from "node:path";
import { $ } from "bun";

export async function applyView3dParityFixture(
  home: string,
  repo: string,
): Promise<void> {
  const parityHome = join(
    repo, "..", "goals", "onshape-to-vcarve-2-5d-automation",
    "hidden_files", "parity_2026-11-23", "home",
  );
  await $`cp ${join(parityHome, "machine.json")} ${join(home, "machine.json")}`.quiet();
  await $`cp ${join(parityHome, "clamps.json")} ${join(home, "clamps.json")}`.quiet();
}
