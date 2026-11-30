// execution/sim_tiling.ts — benchmark/test scaffolding (Slice 8).
//
// Tile a job's toolpath across a sheet: clone its operations on a
// grid, translated. The clone is a SIM input only — it is not a
// real planned job (no layout, no per-copy part records beyond the
// duplicated parts array, no inter-copy plan). The stock grows to
// the tiled extent, the parts array is duplicated, and the
// toolpaths' stats are scaled. Used by the dense-pack /
// full-sheet measurements (Slice 8) and the Slice 10 benchmarks.
//
// The translation is exact: every move (rapids included) shifts
// by (copyX * stepX, copyY * stepY), so the flat toolpaths' cut
// time includes the inter-copy rapids, and the pre-pass sees the
// tiled job as one job.

/** Tile a job's toolpaths copiesX × copiesY across the sheet.
 * stepX/stepY are the tile size (default: the job's suggested
 * material x/y). The returned job is a deep clone. */
export function tileJob(
  job: Record<string, unknown>,
  copiesX: number,
  copiesY: number,
): Record<string, unknown> {
  const sug = job.suggested_material as { x: number; y: number; thickness: number };
  const stepX = sug.x;
  const stepY = sug.y;
  const out = JSON.parse(JSON.stringify(job)) as Record<string, unknown>;
  (out.suggested_material as { x: number; y: number }).x = stepX * copiesX;
  (out.suggested_material as { x: number; y: number }).y = stepY * copiesY;
  const parts = out.parts as unknown[];
  if (Array.isArray(parts)) {
    const copies: unknown[] = [];
    for (let k = 0; k < copiesX * copiesY; k++) copies.push(...parts);
    out.parts = copies;
  }
  const tp = out.toolpaths as {
    operations: { moves: { x: number; y: number }[] }[];
    stats?: { operations: number; moves: number; rapid: number; feed: number; arc: number };
  };
  const baseOps = JSON.parse(JSON.stringify(tp.operations)) as typeof tp.operations;
  const ops: typeof tp.operations = [];
  for (let cy = 0; cy < copiesY; cy++) {
    for (let cx = 0; cx < copiesX; cx++) {
      for (const op of baseOps) {
        const clone = JSON.parse(JSON.stringify(op)) as typeof op;
        for (const m of clone.moves) {
          m.x += cx * stepX;
          m.y += cy * stepY;
        }
        ops.push(clone);
      }
    }
  }
  tp.operations = ops;
  if (tp.stats) {
    const n = copiesX * copiesY;
    tp.stats = {
      operations: tp.stats.operations * n,
      moves: tp.stats.moves * n,
      rapid: tp.stats.rapid * n,
      feed: tp.stats.feed * n,
      arc: tp.stats.arc * n,
    };
  }
  return out;
}
