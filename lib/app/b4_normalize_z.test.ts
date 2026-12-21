// B4 (V4.25): the single-part path never normalizes Z — the plan
// carries the STEP's raw Z frame (ring z -7..1, case -12.5..9.5,
// collet -12..18) while every downstream consumer assumes the B16
// bottom-aligned frame (part bottom = 0). The ring sim fails with
// 156036 columns below the intended floor (worst 7 mm) and the post
// refuses with `post_limit_exceeded` (job Z -2 < 0); the case grows
// a phantom FACING layer (excess 22 - 9.5 = 12.5 instead of 0) with
// no DXF entities, so toolpaths fails `layer_missing_in_dxf`.
//
// These tests pin the acceptance at the CLI level: a single-part
// `plan` must publish a job with z_min = 0 (z_top = part height,
// stock 0..height, every floor_z >= 0). RED on the base: the plan
// publishes the raw frame. The collet test pins normalization only
// (its plan still fails on the branch — the B3 all-or-nothing shape,
// a parallel slice's fix, not B4; see the battery log §4 (a)).
//
// Run: bun test lib/app/b4_normalize_z.test.ts (~30 s, kernel init
// dominates; same in-process main() pattern as lib/app/cli.test.ts).
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initHome } from "../model/config-validate.ts";
import { main } from "./cli.ts";

const REPO_ROOT = join(import.meta.dir, "..", "..");

async function runCli(argv: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const origLog = console.log;
  const origErr = console.error;
  console.log = (...args: unknown[]): void => {
    out += `${args.map((a) => String(a)).join(" ")}\n`;
  };
  console.error = (...args: unknown[]): void => {
    err += `${args.map((a) => String(a)).join(" ")}\n`;
  };
  let code: number;
  try {
    code = await main(argv);
  } finally {
    console.log = origLog;
    console.error = origErr;
  }
  return { code, out, err };
}

function freshHome(): string {
  const home = mkdtempSync(join(tmpdir(), "camwise-b4-test-home-"));
  rmSync(home, { recursive: true, force: true });
  initHome(home, REPO_ROOT);
  return home;
}

interface FlatJob {
  z_top: number;
  stock: { z_min: number; z_max: number; thickness: number };
  layers: { layer: string; operation: string; cut_depth: number; floor_z?: number }[];
  tool_plan: { error: string | null; plans: { id: string }[] };
}

async function planSingle(step: string): Promise<FlatJob> {
  const home = freshHome();
  const outdir = join(mkdtempSync(join(tmpdir(), "camwise-b4-test-out-")), "job");
  const prevHome = process.env["MLDXF_HOME"];
  process.env["MLDXF_HOME"] = home;
  try {
    // Progress goes to stderr ("1 solid(s) in STEP ..."), so err is
    // never empty; only the exit code is asserted.
    const { code } = await runCli(["--json", "plan", step, "--out", outdir]);
    expect(code).toBe(0);
    return JSON.parse(readFileSync(join(outdir, "job.json"), "utf-8")) as FlatJob;
  } finally {
    if (prevHome === undefined) delete process.env["MLDXF_HOME"];
    else process.env["MLDXF_HOME"] = prevHome;
  }
}

describe("corpus-b4: single-part plan normalizes Z (z_min = 0)", () => {
  test("ring: z_top is the height, stock is 0..8, facing zero-depth (B7 stockTop)", async () => {
    const job = await planSingle(join(REPO_ROOT, "test/external/6inRing.step"));
    // The part is 8 mm tall (raw z -7..1); the plan must carry it
    // bottom-aligned: top at 8, stock bottom at 0.
    expect(job.z_top).toBe(8);
    expect(job.stock.z_min).toBe(0);
    expect(job.stock.z_max).toBe(8);
    expect(job.stock.thickness).toBe(8);
    for (const L of job.layers) {
      expect(L.floor_z === undefined || L.floor_z >= 0).toBe(true);
    }
    // B7 stockTop doctrine (suite-debt adjudication): with
    // no explicit material the stock top is the tallest
    // part, never the suggested 9 mm, so the classifier's
    // facing layer stands zero-depth (generator skip),
    // floor at the part top. Normalization is B4's pin.
    const facing = job.layers.find((L) => L.operation === "facing");
    expect(facing).toBeDefined();
    expect(facing!.cut_depth).toBe(0);
    expect(facing!.floor_z).toBe(8);
    expect(job.tool_plan.error).toBeNull();
  }, 120000);

  test("case: z_top is the height, stock is 0..22, no phantom facing", async () => {
    const job = await planSingle(join(REPO_ROOT, "test/external/18650case.step"));
    // The part is 22 mm tall (raw z -12.5..9.5) and fills its
    // suggested 22 mm board: no facing layer at all. On the base
    // the raw z_top 9.5 invents a 12.5 mm facing with no DXF
    // entities, and toolpaths fails layer_missing_in_dxf.
    expect(job.z_top).toBe(22);
    expect(job.stock.z_min).toBe(0);
    expect(job.stock.z_max).toBe(22);
    expect(job.stock.thickness).toBe(22);
    for (const L of job.layers) {
      expect(L.floor_z === undefined || L.floor_z >= 0).toBe(true);
    }
    expect(job.layers.some((L) => L.operation === "facing")).toBe(false);
    expect(job.tool_plan.error).toBeNull();
  }, 120000);

  test("collet: z_top is the height, stock is 0..30 (plan still fails — B3, not B4)", async () => {
    const job = await planSingle(join(REPO_ROOT, "test/external/ColletWrench.step"));
    // The part is 30 mm tall (raw z -12..18). Normalization holds
    // even though the plan itself fails: the 0.28 mm sliver pocket
    // + tool cap refuse the whole job (the B3 all-or-nothing
    // shape, fixed by the parallel corpus-b3 slice, not here).
    expect(job.z_top).toBe(30);
    expect(job.stock.z_min).toBe(0);
    expect(job.stock.z_max).toBe(30);
    expect(job.stock.thickness).toBe(30);
    for (const L of job.layers) {
      expect(L.floor_z === undefined || L.floor_z >= 0).toBe(true);
    }
    const facing = job.layers.find((L) => L.operation === "facing");
    expect(facing).toBeDefined();
    expect(facing!.cut_depth).toBe(0); // B7 stockTop, as ring
    expect(facing!.floor_z).toBe(30);
  }, 120000);
});
