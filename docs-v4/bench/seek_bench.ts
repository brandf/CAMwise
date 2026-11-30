// V4.1 worst-seek probe — `bun docs-v4/bench/seek_bench.ts <job-dir>`
//
// Loads a sim-verified job once (geometry + delta log when fresh),
// then seeks to every checkpoint move plus a seeded random sample of
// moves, in shuffled order (so forward and backward seeks are both
// exercised), and reports the pure seekTo() time per target. This is
// the headless equivalent of the V3.5 worst-seek measurement
// (docs-v3/sim_seek.md): the number that matters is seekTo, not
// process startup or delta-log load, so those are outside the
// timed region. Prints exactly one JSON object on stdout.
import { readFileSync } from "node:fs";
import { loadJobGeometry } from "../../ts/geometry.ts";
import { prepareSim, createGrid } from "../../ts/sim.ts";
import {
  buildSeekData,
  seekTo,
  createSeekState,
  loadSeekDataIfFresh,
  readDeltaLog,
} from "../../ts/sim_seek.ts";

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function main(): Promise<void> {
  const jobDir = process.argv[2];
  if (!jobDir) {
    console.log(JSON.stringify({ ok: false, error: "usage_error" }));
    process.exit(2);
  }
  const job = JSON.parse(readFileSync(`${jobDir}/job.json`, "utf8"));
  const loaded = loadJobGeometry(jobDir);
  const prep = prepareSim(job, loaded.bounds);
  const grid = createGrid(prep.stock, prep.pitch);
  const state = createSeekState();
  const bytes = await readDeltaLog(jobDir);
  let data = loadSeekDataIfFresh(prep, bytes);
  const deltaLog = data ? "loaded" : "rebuilt";
  if (!data) data = buildSeekData(prep).data;
  const moves = data.moves;

  // Targets: every checkpoint move + 48 seeded random moves + ends.
  const targets = new Set<number>([0, moves - 1]);
  const cps = job?.sim?.checkpoints?.checkpoints as
    | { move: number }[]
    | undefined;
  for (const c of cps ?? []) targets.add(c.move);
  const rand = mulberry32(20261126);
  for (let i = 0; i < 48; i++) {
    targets.add(Math.floor(rand() * moves));
  }
  const order = [...targets];
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const perTarget: { move: number; seek_ms: number }[] = [];
  for (const target of order) {
    const rep = seekTo(data, prep, grid, state, target);
    perTarget.push({ move: target, seek_ms: Math.round(rep.seekMs * 1000) / 1000 });
  }
  const ms = perTarget.map((t) => t.seek_ms).sort((a, b) => a - b);
  const worst = perTarget.reduce((a, b) => (b.seek_ms > a.seek_ms ? b : a));
  console.log(
    JSON.stringify({
      ok: true,
      job_id: loaded.job_id,
      moves,
      delta_log: deltaLog,
      targets: perTarget.length,
      worst_seek_ms: worst.seek_ms,
      worst_move: worst.move,
      mean_seek_ms: Math.round((ms.reduce((a, b) => a + b, 0) / ms.length) * 1000) / 1000,
      p95_seek_ms: ms[Math.min(ms.length - 1, Math.floor(ms.length * 0.95))],
      per_target: perTarget,
    })
  );
}

if (import.meta.main) void main();
