// gpudefect_diag6.ts — scratch: per slice, count the CPU log
// entries whose old == new (phantom entries — a lowering that
// does not change the stored f32 height). The GPU (all f32)
// correctly records none of these.
//
// Usage: bun docs-v4/bench/gpudefect_diag6.ts [slices]
import { readFileSync } from "node:fs";
import { prepareSim } from "../../lib/execution/sim.ts";
import { runPrepass } from "../../lib/execution/sim_prepass.ts";
import {
  createCpuSliceEngine,
  createSliceManager,
  stepSlice,
} from "../../lib/execution/sim_slices.ts";

const N = Number(process.argv[2] ?? "12");
const JOB = "docs-v4/bench/runs/jobs/kookabus/job.json";
const job = JSON.parse(readFileSync(JOB, "utf8")) as Record<string, unknown>;
const prep = prepareSim(job);
const pp = runPrepass(prep);
const man = createSliceManager(prep, pp, createCpuSliceEngine());
for (let s = 0; s < N; s++) {
  if (!stepSlice(man)) break;
  const e = man.deltaEntries[s];
  let phantom = 0;
  let real = 0;
  for (let k = 0; k < e.cols.length; k++) {
    if (e.olds[k] === e.news[k]) phantom++;
    else real++;
  }
  console.log(`slice ${s}: entries ${e.cols.length} phantom(old==new) ${phantom} real ${real}`);
}
