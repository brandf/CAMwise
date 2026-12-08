// Tests for the in-process view-bundle build (V4.10 slice E:
// ensureView3dBundle in lib/app/view_build.ts).
//
// Exercised against a fixture tree under a temp dir, so the real
// bundle (server/public/vendor/view3d.js) is never touched.

import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, mkdtempSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureView3dBundle } from "./view_build.ts";

const INPUTS = [
  "lib/view/entry.ts",
  "lib/execution/moves.ts",
  "lib/execution/sim.ts",
  "lib/model/tools.ts",
  "lib/execution/sim_seek.ts",
  "lib/execution/sim_playback.ts",
  "lib/execution/sim_playback_gpu.ts",
  "lib/view/progplay.ts",
  "lib/execution/sim_gpu.ts",
  "lib/execution/sim_gpu_v2.ts",
  "lib/execution/sim_grid.ts",
  "lib/execution/clamp_check.ts",
  "lib/execution/compute.ts",
  "lib/execution/dawn.ts",
  "lib/model/index.ts",
  "lib/model/errors.ts",
  "lib/model/progress.ts",
  "lib/model/config.ts",
  "lib/model/config-validate.ts",
  "lib/model/z_zero.ts",
  "lib/model/job.ts",
  "lib/model/job-store.ts",
  "node_modules/three/package.json",
];

/** A fixture repo root: the eight bundle inputs plus the vendor dir. */
function makeFixtureRoot(withThree = true): string {
  const root = mkdtempSync(join(tmpdir(), "camwise-view-build-"));
  for (const rel of INPUTS) {
    if (!withThree && rel.startsWith("node_modules")) continue;
    const p = join(root, rel);
    mkdirSync(join(p, ".."), { recursive: true });
    writeFileSync(p, rel.endsWith("entry.ts") ? "window.MldxfView3d = { mount() {}, version: \"test\" };\n" : "// fixture\n");
  }
  mkdirSync(join(root, "server", "public", "vendor"), { recursive: true });
  return root;
}

describe("ensureView3dBundle", () => {
  test("builds when missing, no-ops when up to date, rebuilds on newer inputs and --force", async () => {
    const root = makeFixtureRoot();
    try {
      const bundle = join(root, "server", "public", "vendor", "view3d.js");
      const first = await ensureView3dBundle({ root });
      expect(first.ok).toBe(true);
      expect(first.built).toBe(true);
      expect(first.reason).toBe("bundle missing");
      expect(existsSync(bundle)).toBe(true);
      expect(readFileSync(bundle, "utf8")).toContain("MldxfView3d");

      const second = await ensureView3dBundle({ root });
      expect(second.ok).toBe(true);
      expect(second.built).toBe(false);
      expect(second.reason).toBe("up to date");

      // Touch one input newer than the bundle: rebuild.
      const bundleMtime = statSync(bundle).mtimeMs;
      utimesSync(join(root, "lib/execution/sim.ts"), new Date(bundleMtime + 1000), new Date(bundleMtime + 1000));
      const third = await ensureView3dBundle({ root });
      expect(third.ok).toBe(true);
      expect(third.built).toBe(true);
      expect(third.reason).toBe("inputs newer than bundle");

      const forced = await ensureView3dBundle({ root, force: true });
      expect(forced.ok).toBe(true);
      expect(forced.built).toBe(true);
      expect(forced.reason).toBe("forced rebuild");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("reports three_missing when three is not installed", async () => {
    const root = makeFixtureRoot(false);
    try {
      const res = await ensureView3dBundle({ root });
      expect(res.ok).toBe(false);
      expect(res.built).toBe(false);
      expect(res.error).toBe("three_missing");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
