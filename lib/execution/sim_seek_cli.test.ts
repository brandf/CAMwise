// execution/sim_seek_cli.test.ts — CLI seek delta-log load path (v424cliseek).
//
// The CLI seek (sim_seek_cli.ts) loads the job's delta log before it seeks.
// On the base tree it did that with readDeltaLog — a whole-file readFile
// into a Uint8Array — then loadSeekDataIfFresh (parseSeekData), which builds
// a second ~1.17 GB copy (the parsed SoA). The raw bytes stayed referenced
// while the parsed copy sat uncollected and the rebuild allocated, so the
// base CLI seek on the Kookabus job peaked past ~3.8 GB and was OOM-killed
// under sibling load (base measurement, this slice: rc -9 / SIGKILL,
// ru_maxrss 3826 MB on the GPU-built kookabus-gpu job, 3726 MB on the
// staging-log job; the gpusnap round saw the same exit 137). The M2 fix
// streams the load (loadSeekDataFromFile), so the load peaks at the parsed
// data only (~1.18 GB, measured below).
//
// Why the seam pin, not a full CLI end-to-end (the brief's sanctioned
// fallback): a full CLI seek on Kookabus cannot run inside a unit test.
// The Kookabus log the CLI meets is stale by construction — the GPU-built
// v2 log is at the prepass grid (9600x3200 @ 0.05 mm) while prepareSim
// builds the stock grid (4800x1600 @ 0.1 mm); the tier digest and move
// count match, only the dims differ — so the CLI parses the whole log,
// rejects it, and rebuilds the seek data on the CPU. That rebuild takes
// ~6.5 min and peaks ~3.0 GB on its own (branch no-log run: OOM-killed
// at 348.7 s, ru_maxrss 3042 MB, under load; the orphaned branch child
// reached 2.37 GB RSS mid-rebuild), so a full end-to-end run exceeds any
// unit-test timeout and its peak is the rebuild's, not the load's. The
// first M1 version of this file WAS that end-to-end test (commit e7e1b71:
// RED on base, rc -9, peak 3726 MB vs the 2048 MB bar) and is replaced
// here by the seam pin + the battery-log end-to-end. The end-to-end
// acceptance's "~1.2 GB + slice buffer" therefore holds for the LOAD
// phase (pinned below), not for the whole run — the rebuild residual is
// filed in the battery log §4, and the freshness/dims mismatch that
// forces the rebuild is a separate finding (the CLI can never load a
// Kookabus log: no CPU- or GPU-built log matches the stock grid).
//
// The seam pin has two parts:
//   1. The CLI's load path calls the streaming loader, not the
//      whole-file one (source-level assertion on sim_seek_cli.ts —
//      the load path is not injectable, so the import IS the seam).
//      RED on base (the base file imports readDeltaLog and calls
//      loadSeekDataIfFresh), GREEN on the branch.
//   2. The streaming loader itself peaks at the parsed data on the
//      real staging log (in-process maxRSS delta, same pattern as
//      the heavy-region garbage test in sim_seek.test.ts). GREEN on
//      base and branch — it pins the level the fix's foundation holds.
//
// The bench fixtures are gitignored (copied read-only from the v4 tree,
// never re-planned or re-exported); the streaming test skips when absent,
// like the other heavy seek tests.
import { describe, test, expect } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseSeekDataFromFile } from "./sim_seek.ts";

describe("CLI seek delta-log load path (v424cliseek)", () => {
  test("the CLI loads the delta log with the streaming loader, not the whole-file loader", () => {
    // The load path is not injectable, so the import is the seam:
    // the base CLI imports readDeltaLog + loadSeekDataIfFresh and
    // the branch imports loadSeekDataFromFile instead. The snapshot
    // path (loadNearestSnapshot) is untouched by the slice.
    const src = readFileSync(join(import.meta.dir, "sim_seek_cli.ts"), "utf8");
    expect(src).toContain("loadSeekDataFromFile");
    expect(src).not.toContain("readDeltaLog");
    expect(src).not.toContain("loadSeekDataIfFresh");
    expect(src).toContain("loadNearestSnapshot");
  });

  test("the streaming loader peaks at the parsed data on the Kookabus log", async () => {
    // In-process peak of parseSeekDataFromFile on the real staging
    // log (1,173,909,862 bytes, 73,368,707 entries): the parsed
    // SoA is ~1.17 GB and the load holds no second copy of the raw
    // file, so the maxRSS delta is ~1.18 GB (probe, this slice:
    // before 23 MB, after 1201 MB, delta 1178 MB, 17.0 s). The bar
    // sits ~400 MB above that; the whole-file path would delta
    // ~2.35 GB (raw + parsed), past the bar.
    const repoRoot = join(import.meta.dir, "..", "..");
    const logPath = join(repoRoot, "docs-v4", "bench", "runs", "staging_proof_kookabus", "sim", "delta.bin");
    if (!existsSync(logPath)) {
      console.warn("skipping streaming loader peak test: staging log not present");
      return;
    }
    const peakMB = (): number => process.resourceUsage().maxRSS / 1024;
    const gc = (): void => {
      (globalThis as unknown as { Bun?: { gc: (force: boolean) => void } }).Bun?.gc(true);
    };
    gc();
    const peakBefore = peakMB();
    const t0 = performance.now();
    const data = await parseSeekDataFromFile(logPath);
    const wallMs = performance.now() - t0;
    const deltaMB = peakMB() - peakBefore;
    // Guard the fixture identity: if the staging log changes, this
    // fails loudly instead of measuring the wrong log.
    expect(data.slices[467]!.startMove).toBe(70719);
    expect(data.slices[467]!.endMove).toBe(70749);
    expect(data.slices.reduce((n, s) => n + s.entries.cols.length, 0)).toBe(73368707);
    console.log(
      `streaming load Kookabus: peakDelta=${deltaMB.toFixed(0)} MB ` +
        `(bar 1600 MB) wall=${(wallMs / 1000).toFixed(1)} s`,
    );
    expect(deltaMB).toBeLessThan(1600);
  }, 120000);
});
