// execution/sim_seek_cli.test.ts — CLI seek peak RSS on the Kookabus log (v424cliseek).
//
// The CLI seek (sim_seek_cli.ts) loads the job's delta log before it seeks.
// On the base tree it does that with readDeltaLog — a whole-file readFile
// into a Uint8Array — then parseSeekData, which builds a second ~1.17 GB
// copy (the parsed SoA). The raw bytes stay referenced while the log is
// then rejected as stale and the seek data is rebuilt in memory, so the
// base CLI seek on the Kookabus job peaks past ~3.8 GB and is OOM-killed
// under sibling load (base measurement, this slice: rc -9 / SIGKILL,
// ru_maxrss 3826 MB, wall 45.1 s, on the GPU-built kookabus-gpu job;
// the gpusnap round saw the same exit 137). The M2 fix streams the
// load (loadSeekDataFromFile), so the peak is the parsed data only
// (~1.2 GB + one slice's raw bytes).
//
// The Kookabus log the CLI meets here is stale by construction: the
// GPU-built v2 log is at the prepass grid (9600x3200 @ 0.05 mm) while
// prepareSim builds the stock grid (4800x1600 @ 0.1 mm) — the tier
// digest and move count match, only the dims differ — so the CLI
// parses the whole log, rejects it, and rebuilds in memory
// (delta_log "rebuilt"). The peak pinned here is the load attempt's
// peak, which is the OOM mechanism: the read + parse happen before
// the freshness check, on both the base and the branch.
//
// The test runs the real CLI entry (lib/execution/sim_seek_cli.ts) as
// a subprocess and measures its kernel-reported peak RSS
// (ru_maxrss via a python3 wrapper — Bun has no rusage API), so the
// measurement is isolated from this test process's own heap. The
// bench fixtures are gitignored (copied read-only from the v4 tree,
// never re-planned or re-exported); skip when absent, like the other
// heavy seek tests. The temp job dir only symlinks the fixtures —
// the bench job's own sim/delta.bin is the stale v1 log, so the
// temp dir swaps in the v2 staging log at sim/delta.bin.
import { describe, test, expect } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";

// Peak bar, MB: base peaks past ~3.8 GB (OOM-killed before it
// finished allocating — the true base peak is higher); the
// streaming load peaks at the parsed data (~1.2 GB) + one slice's
// raw bytes (~40 MB) + the rebuild's transient overlap, measured
// ~1.4-1.6 GB on the branch (battery log §2). 2048 MB sits between
// the two with margin on both sides.
const PEAK_BAR_MB = 2048;

// Measure a child's peak RSS: python3 runs the argv command and
// reports ru_maxrss (RUSAGE_CHILDREN) as JSON on stdout.
const MEASURE_PY = `
import json, resource, subprocess, sys, time
t0 = time.time()
p = subprocess.run(sys.argv[1:], capture_output=True, text=True)
wall = time.time() - t0
ru = resource.getrusage(resource.RUSAGE_CHILDREN)
print(json.dumps({"rc": p.returncode, "maxrss_mb": ru.ru_maxrss / 1024.0,
  "wall_s": round(wall, 1), "stdout": p.stdout, "stderr_tail": p.stderr[-2000:]}))
`;

describe("CLI seek peak RSS on the Kookabus log (v424cliseek)", () => {
  test("CLI seek on Kookabus completes under the 2 GB peak bar", () => {
    const repoRoot = join(import.meta.dir, "..", "..");
    const logPath = join(repoRoot, "docs-v4", "bench", "runs", "staging_proof_kookabus", "sim", "delta.bin");
    const benchJob = join(repoRoot, "docs-v4", "bench", "runs", "jobs", "kookabus");
    if (!existsSync(logPath) || !existsSync(join(benchJob, "job.json"))) {
      console.warn("skipping CLI seek peak test: staging log / kookabus job not present");
      return;
    }
    // Temp job dir at the repo root (NOT os.tmpdir() — /tmp is a
    // 512 MB tmpfs): symlinks to the bench job's entries, with
    // the v2 staging log swapped in at sim/delta.bin.
    const tmp = mkdtempSync(join(repoRoot, ".tmp-cliseek-m1-"));
    try {
      for (const entry of readdirSync(benchJob)) {
        if (entry === "sim") continue;
        symlinkSync(join(benchJob, entry), join(tmp, entry));
      }
      mkdirSync(join(tmp, "sim"));
      symlinkSync(logPath, join(tmp, "sim", "delta.bin"));
      const cli = join(repoRoot, "lib", "execution", "sim_seek_cli.ts");
      let res: { stdout: Buffer; stderr: Buffer; exitCode: number | null };
      try {
        res = Bun.spawnSync(["python3", "-c", MEASURE_PY, "bun", cli, tmp, "--move", "70767"], {
          stdout: "pipe",
          stderr: "pipe",
        });
      } catch {
        console.warn("skipping CLI seek peak test: python3 not available");
        return;
      }
      const measured = JSON.parse(res.stdout.toString("utf8")) as {
        rc: number; maxrss_mb: number; wall_s: number; stdout: string; stderr_tail: string;
      };
      console.log(
        `CLI seek Kookabus: rc=${measured.rc} peak=${measured.maxrss_mb.toFixed(0)} MB ` +
          `(bar ${PEAK_BAR_MB} MB) wall=${measured.wall_s} s`,
      );
      // The peak is asserted first: on the base tree the child is
      // OOM-killed (rc -9) with no envelope on stdout, so the peak
      // violation is the RED reason, not a JSON parse error.
      expect(measured.maxrss_mb).toBeLessThan(PEAK_BAR_MB);
      expect(measured.rc).toBe(0);
      const body = JSON.parse(measured.stdout) as Record<string, unknown>;
      expect(body.ok).toBe(true);
      expect(body.move).toBe(70767);
      expect(body.total_moves).toBe(70767);
      // The staging log is stale on dims (see header comment), so
      // the CLI rejects it and rebuilds in memory; the rebuild
      // carries in-memory snapshots, so the final-move seek
      // restores the last one and applies nothing.
      expect(body.delta_log).toBe("rebuilt");
      const seek = body.seek as Record<string, unknown>;
      expect(seek.snapshot_slice).toBe(468);
      expect(seek.applied_chunks).toBe(0);
      expect(seek.resimulated_moves).toBe(0);
      console.log(`CLI seek Kookabus envelope seek_ms=${seek.seek_ms}`);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 300000);
});
