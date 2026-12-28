// v428adaptiveclear (ADa adaptive clearing core) — M1 repro +
// failing e2e.
//
// Verify-first on base 114dda45 (probe, tmp-scratch, bench
// fixtures copied read-only from the v4 tree, node_modules
// copied + brepjs from a sibling slice tree, never bun
// install): pocket clearing is conventional concentric offset
// rings at stepover pitch (40% dia), traversed wall-first with
// a helical ramp on the wall ring, then ring-to-ring feed
// jumps. No adaptive flag exists anywhere: toolplan config
// rejects adaptive_clearing as an unknown key, plan layers
// carry no clearing strategy, buildPocket ignores one.
//
// Measured baseline (material-arc engagement: sampled every
// 0.5 mm along the path, fraction of 72 tool-circumference
// points inside the pocket and not yet cleared, full-depth
// samples only — the ramp turn is axial-partial):
//   bench container POCKET_D6 (round Ø60, EM12.70, stepover
//     5.08, depth 6): level 0 path 443.6 mm, max arc 145°,
//     mean 65.4°; stored plan pocket seconds 42.4.
//   square 60x40 pocket EM6.35 stepover 2.54: level paths
//     816.5/991.6 mm, max arc 130/135°, mean ~83°.
//   L-shape pocket EM6.35: max arc 195° (concave corner),
//     mean ~64-70°.
// Morph-spiral prototypes measured the same way: centre-out
// morph is engagement-WORSE (narrow core start: square max
// 195°/mean 105° at stepover pitch); outside-in morph (wall
// ring ramp, then a continuous spiral inward through
// segment-corresponding offset rings at pitch = engagement)
// bounds it: square max 105°/mean 77° at pitch 2.54, max
// 80°/mean 57° at pitch 1.27; circle Ø60 max 85°/mean 56° at
// pitch 5.08, max 60°/mean 41° at pitch 2.54 — at ~+10% path
// vs conventional rings at the same pitch (wall + innermost
// ring traversals). That is the core this slice builds.
//
// The slice: config toolplan.adaptive_clearing (bool; ADa
// landed default OFF, v428adaptivedefault ADb adjudication
// flipped the default ON at stepover engagement on bench
// evidence — lib/app/adaptive_default.test.ts — explicit
// false keeps flag-off plans/toolpaths byte-identical) +
// toolplan.adaptive_engagement_mm (named radial
// engagement parameter, default = tool stepover); planner
// stamps clearing:"adaptive" (+ engagement) on pocket
// rough/endmill plan layers only and prices the morph path
// (ring model at engagement pitch x measured 1.1 morph
// factor); generator flies the outside-in morph spiral when
// the loop is eligible (closed rings, same segment topology
// every ring, no islands/filled ledges/lobes/clips, no
// overcut, no step-overcut, no floor stock, >= 2 rings) and
// otherwise falls back to conventional rings BY NAME in the
// entry notes — never a silent substitution. Hostile
// engagement (<= 0, non-finite, > tool dia) or an unknown
// clearing value refuses by name.
//
// E2E LEG (Brandon Dec 23): bench container STEP plan with
// flag on vs off — adaptive moves present + sim-verify clean
// + time/engagement comparison; explicit false byte-identical
// to base pins (five-job replan pins + no clearing keys);
// absent key (the ADb default) flies the morph at stepover
// engagement through the full pipeline clean.
//
// Run: bun test lib/app/adaptive_clearing.test.ts
import { describe, test, expect, afterAll } from "bun:test";
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  rmSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { cmdGcode, cmdGuides, cmdPlan, cmdSim, cmdToolpaths } from "./commands.ts";
import type { CmdCtx } from "./commands.ts";
import { CamwiseError } from "../model/errors.ts";
import { simVerifyEnvelope } from "../execution/sim_verify.ts";
import { buildPocket } from "../execution/toolpaths.ts";
import { validatePreferences } from "../model/config-validate.ts";
import { replanJob } from "../pipeline/toolplan.ts";
import type { Loop } from "../geometry/index.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
const BENCH = join(REPO, "docs-v4", "bench", "runs", "jobs");
const BENCH_HOME = join(REPO, "docs-v4", "bench", "home");
const HAVE_BENCH = existsSync(join(BENCH, "container", "job.json"));
const SKIP = HAVE_BENCH ? "" : " (bench fixture absent — copy it in read-only)";

type Obj = Record<string, any>;
type Pt = { x: number; y: number };

let root = "";
function scratchRoot(): string {
  if (!root) {
    mkdirSync(SCRATCH, { recursive: true });
    root = mkdtempSync(join(SCRATCH, "adaptiveclear-"));
  }
  return root;
}
afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

// ---- engagement measurement (the probe's metric) ----
function sampleMoves(moves: Obj[], ds = 0.5): { p: Pt; z: number }[] {
  const out: { p: Pt; z: number }[] = [];
  let cur: Pt | null = null;
  let curZ = 0;
  for (const m of moves) {
    if (cur && m.t !== "rapid") {
      if (m.t === "arc") {
        const c = { x: cur.x + m.i, y: cur.y + m.j };
        const r = Math.hypot(cur.x - c.x, cur.y - c.y);
        const a0 = Math.atan2(cur.y - c.y, cur.x - c.x);
        let sweep = Math.atan2(m.y - c.y, m.x - c.x) - a0;
        if (m.cw) { while (sweep >= 0) sweep -= 2 * Math.PI; }
        else { while (sweep <= 0) sweep += 2 * Math.PI; }
        const n = Math.max(1, Math.ceil((Math.abs(sweep) * r) / ds));
        for (let k = 1; k <= n; k++) {
          const a = a0 + (sweep * k) / n;
          out.push({
            p: { x: c.x + r * Math.cos(a), y: c.y + r * Math.sin(a) },
            z: curZ + ((m.z - curZ) * k) / n,
          });
        }
      } else {
        const len = Math.hypot(m.x - cur.x, m.y - cur.y);
        const n = Math.max(1, Math.ceil(len / ds));
        for (let k = 1; k <= n; k++)
          out.push({
            p: { x: cur.x + ((m.x - cur.x) * k) / n, y: cur.y + ((m.y - cur.y) * k) / n },
            z: curZ + ((m.z - curZ) * k) / n,
          });
      }
    }
    cur = { x: m.x, y: m.y };
    curZ = m.z;
  }
  return out;
}

function engagement(
  moves: Obj[], inside: (p: Pt) => boolean, toolR: number,
  zTop: number, levelZ: number,
): { pathMm: number; maxDeg: number; meanDeg: number } {
  const samples = sampleMoves(moves).filter((s) => s.z < zTop - 1e-9);
  const cell = toolR;
  const grid = new Map<string, Pt[]>();
  const cleared = (p: Pt): boolean => {
    const gx = Math.floor(p.x / cell), gy = Math.floor(p.y / cell);
    for (let ix = gx - 1; ix <= gx + 1; ix++)
      for (let iy = gy - 1; iy <= gy + 1; iy++)
        for (const q of grid.get(`${ix},${iy}`) ?? [])
          if (Math.hypot(p.x - q.x, p.y - q.y) <= toolR - 0.2) return true;
    return false;
  };
  const degs: number[] = [];
  let pathMm = 0;
  let prev: Pt | null = null;
  for (const s of samples) {
    if (prev) pathMm += Math.hypot(s.p.x - prev.x, s.p.y - prev.y);
    prev = s.p;
    let uncut = 0;
    const M = 72;
    for (let k = 0; k < M; k++) {
      const a = (2 * Math.PI * k) / M;
      const p = { x: s.p.x + toolR * Math.cos(a), y: s.p.y + toolR * Math.sin(a) };
      if (inside(p) && !cleared(p)) uncut++;
    }
    if (Math.abs(s.z - levelZ) < 1e-6) degs.push((uncut / M) * 360);
    const key = `${Math.floor(s.p.x / cell)},${Math.floor(s.p.y / cell)}`;
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key)!.push(s.p);
  }
  return {
    pathMm,
    maxDeg: Math.max(...degs),
    meanDeg: degs.reduce((a, b) => a + b, 0) / degs.length,
  };
}

// ---- synthetic pocket fixtures ----
function loopFromPts(pts: [number, number][]): Loop {
  return {
    layer: "P", closed: true,
    segs: pts.map(([a, b], i) => {
      const [c, d] = pts[(i + 1) % pts.length]!;
      return { kind: "line" as const, p1: { x: a, y: b }, p2: { x: c, y: d } };
    }),
  };
}
const SQUARE = loopFromPts([[0, 0], [60, 0], [60, 40], [0, 40]]);
const insideSquare = (p: Pt) => p.x >= 0 && p.x <= 60 && p.y >= 0 && p.y <= 40;
const LSHAPE = loopFromPts([[0, 0], [60, 0], [60, 20], [25, 20], [25, 45], [0, 45]]);
const NARROW = loopFromPts([[0, 0], [40, 0], [40, 8], [0, 8]]);
const ISLAND_OUTER = loopFromPts([[0, 0], [60, 0], [60, 40], [0, 40]]);
const ISLAND = loopFromPts([[25, 15], [35, 15], [35, 25], [25, 25]]);

const LAYER: Obj = {
  layer: "P", operation: "pocket", start_depth: 0, cut_depth: 6, floor_z: 6,
};
const TOOL: Obj = {
  id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30,
  plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.54,
};
const PART: Obj = { name: "P", top_z: 12, z_top: 12 };
function planLayer(extra: Obj = {}): Obj {
  return {
    layer: "P", operation: "pocket", kind: "endmill", tool_id: "EM6.35",
    seconds: 0, allowance_mm: 0, overcut_mm_per_side: 0, tabs: null,
    note: "", ...extra,
  };
}
function build(loops: Loop[], extra: Obj = {}): Obj[] {
  return buildPocket(
    LAYER as never, planLayer(extra) as never, TOOL as never,
    PART as never, 17, loops,
  ) as Obj[];
}

describe("adaptive morph core (unit)", () => {
  test("square pocket: morph spiral bounds max/mean engagement vs conventional", () => {
    const conv = build([SQUARE]);
    const adap = build([SQUARE], { clearing: "adaptive" });
    expect(adap[0].notes.join(" ")).toContain("adaptive clearing");
    expect(adap[0].notes.join(" ")).not.toContain("fallback");
    expect(JSON.stringify(adap)).not.toBe(JSON.stringify(conv));
    const c0 = engagement(conv[0].moves, insideSquare, 3.175, 12, conv[0].z_mm);
    const a0 = engagement(adap[0].moves, insideSquare, 3.175, 12, adap[0].z_mm);
    // Baseline measured on base: conventional max 130 mean ~83.
    expect(c0.maxDeg).toBeGreaterThanOrEqual(125);
    expect(a0.maxDeg).toBeLessThan(c0.maxDeg - 10);
    expect(a0.meanDeg).toBeLessThan(c0.meanDeg);
    // Path cost is bounded and reported, not hidden.
    expect(a0.pathMm).toBeLessThan(c0.pathMm * 1.35);
    // Smaller engagement parameter bounds further, costs path.
    const fine = build([SQUARE], { clearing: "adaptive", adaptive_engagement_mm: 1.27 });
    const f0 = engagement(fine[0].moves, insideSquare, 3.175, 12, fine[0].z_mm);
    expect(f0.maxDeg).toBeLessThan(a0.maxDeg);
    expect(f0.pathMm).toBeGreaterThan(a0.pathMm);
  }, 120_000);

  test("square pocket: floor fully covered, no wall gouge (grid check)", () => {
    const adap = build([SQUARE], { clearing: "adaptive" });
    const bottom = adap[adap.length - 1];
    const samples = sampleMoves(bottom.moves).filter(
      (s) => Math.abs(s.z - bottom.z_mm) < 1e-6,
    );
    // Every floor grid point inset 0.5 from walls within toolR
    // of a bottom-level centre sample; every centre sample at
    // least toolR-0.02 from every wall.
    for (const s of samples) {
      expect(s.p.x).toBeGreaterThanOrEqual(3.175 - 0.02);
      expect(s.p.x).toBeLessThanOrEqual(60 - 3.175 + 0.02);
      expect(s.p.y).toBeGreaterThanOrEqual(3.175 - 0.02);
      expect(s.p.y).toBeLessThanOrEqual(40 - 3.175 + 0.02);
    }
    // Grid inset a tool radius from the walls (the sim probe
    // form): corner crescents inside that inset are round-tool
    // geometry, conventional and adaptive alike.
    for (let x = 3.5; x < 57; x += 1)
      for (let y = 3.5; y < 37; y += 1) {
        const d = Math.min(...samples.map((s) => Math.hypot(s.p.x - x, s.p.y - y)));
        expect(d, `floor point ${x},${y}`).toBeLessThanOrEqual(3.175);
      }
  }, 120_000);

  test("hostile forms fall back BY NAME, moves = conventional", () => {
    const cases: [string, Loop[]][] = [
      ["narrow single-ring", [NARROW]],
      ["island", [ISLAND_OUTER, ISLAND]],
      ["L-shape topology change", [LSHAPE]],
    ];
    for (const [name, loops] of cases) {
      const conv = build(loops);
      const adap = build(loops, { clearing: "adaptive" });
      expect(adap[0].notes.join(" "), name).toContain("adaptive clearing fallback");
      expect(
        JSON.stringify(adap.map((e) => e.moves)),
        name,
      ).toBe(JSON.stringify(conv.map((e) => e.moves)));
    }
  }, 120_000);

  test("hostile engagement / unknown clearing refuse by name", () => {
    for (const bad of [0, -1, Number.NaN, 99]) {
      expect(
        () => build([SQUARE], { clearing: "adaptive", adaptive_engagement_mm: bad }),
        String(bad),
      ).toThrow(/adaptive_engagement/);
    }
    expect(() => build([SQUARE], { clearing: "trochoidal" })).toThrow(/clearing/);
  }, 60_000);

  test("flag off: no clearing key = conventional byte-identical", () => {
    const a = build([SQUARE]);
    const b = build([SQUARE], {});
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(a[0].notes.join(" ")).not.toContain("adaptive");
  }, 60_000);
});

describe("adaptive config + planner stamp", () => {
  test("config validation: bool + positive engagement, hostile refuses", () => {
    const ok = validatePreferences(
      { toolplan: { adaptive_clearing: true, adaptive_engagement_mm: 1.5 } },
      "test",
    ) as Obj;
    expect(ok.toolplan.adaptive_clearing).toBe(true);
    expect(ok.toolplan.adaptive_engagement_mm).toBe(1.5);
    expect(() => validatePreferences(
      { toolplan: { adaptive_clearing: "yes" } }, "test",
    )).toThrow(/adaptive_clearing/);
    expect(() => validatePreferences(
      { toolplan: { adaptive_engagement_mm: -1 } }, "test",
    )).toThrow(/adaptive_engagement/);
  });

  test.skipIf(!HAVE_BENCH)("replan container flag on stamps pocket layers; explicit false pins exact, no keys; absent key defaults on", () => {
    const job = JSON.parse(
      readFileSync(join(BENCH, "container", "job.json"), "utf-8"),
    ) as Obj;
    const cfg = job.config_snapshot.libraries.preferences.contents.toolplan;
    const off = replanJob(job as never, {
      ...cfg, adaptive_clearing: false,
    } as never) as Obj;
    expect(off.error).toBeNull();
    expect([off.plans[0].cutting_seconds, off.plans[0].change_seconds])
      .toEqual([240.6, 120]);
    for (const p of off.plans)
      for (const l of p.layers) expect("clearing" in l).toBe(false);
    const on = replanJob(job as never, {
      ...cfg, adaptive_clearing: true, adaptive_engagement_mm: 2.54,
    } as never) as Obj;
    expect(on.error).toBeNull();
    const pocketLayers = on.plans[0].layers.filter(
      (l: Obj) => l.operation === "pocket",
    );
    expect(pocketLayers.length).toBeGreaterThan(0);
    for (const l of pocketLayers) {
      expect(l.clearing).toBe("adaptive");
      expect(l.adaptive_engagement_mm).toBe(2.54);
    }
    for (const l of on.plans[0].layers.filter((x: Obj) => x.operation !== "pocket"))
      expect("clearing" in l).toBe(false);
    // Engagement 2.54 on EM12.70 (stepover 5.08) prices slower.
    expect(on.plans[0].cutting_seconds).toBeGreaterThan(off.plans[0].cutting_seconds);
    // ADb default: snapshot cfg carries no adaptive key and
    // replans adaptive at stepover engagement, pin 247.9/120
    // (240.6 + 7.3 morph pricing, adaptive_default table).
    const dflt = replanJob(job as never, cfg as never) as Obj;
    expect([dflt.plans[0].cutting_seconds, dflt.plans[0].change_seconds])
      .toEqual([246.2, 120]); // ADc feed-up pin (ADb 247.9)
    for (const l of dflt.plans[0].layers.filter(
      (x: Obj) => x.operation === "pocket",
    )) {
      expect(l.clearing).toBe("adaptive");
      expect("adaptive_engagement_mm" in l).toBe(false);
    }
  }, 120_000);
});

describe(`adaptive e2e pipeline (bench container)${SKIP}`, () => {
  test.skipIf(!HAVE_BENCH || !existsSync(join(BENCH_HOME, "machine.json")))(
    "plan flag on -> toolpaths adaptive moves -> guides -> gcode -> sim verify clean; engagement/time vs flag off",
    async () => {
      const home = join(scratchRoot(), "pipe-home");
      mkdirSync(home, { recursive: true });
      for (const f of ["machine.json", "clamps.json", "tools.json", "preferences.json"])
        cpSync(join(BENCH_HOME, f), join(home, f));
      const step = join(scratchRoot(), "container.step");
      cpSync(join(BENCH, "container", "inputs", "input.step"), step);

      const runPipeline = async (name: string, toolplan: Obj) => {
        const cfgPath = join(scratchRoot(), `${name}-config.json`);
        writeFileSync(cfgPath, JSON.stringify({ toolplan }));
        const out = join(scratchRoot(), name);
        const ctx: CmdCtx = { json: true, configPath: cfgPath, home, signal: null };
        await cmdPlan(ctx, { step, out, mode: "full" });
        await cmdToolpaths(ctx, { job_dir: out });
        await cmdGuides(ctx, { job_dir: out });
        await cmdGcode(ctx, { job_dir: out, post: "masso-mm" });
        let thrown: unknown = null;
        try {
          await cmdSim(ctx, { job_dir: out, verify: true });
        } catch (e) {
          thrown = e;
        }
        if (thrown !== null)
          expect(String((thrown as CamwiseError).errorName))
            .not.toMatch(/clamp_collision|holder_collision/);
        const job = JSON.parse(readFileSync(join(out, "job.json"), "utf-8")) as Obj;
        return { out, job };
      };

      const off = await runPipeline("pipe-off", {
        adaptive_clearing: false,
      });
      const on = await runPipeline("pipe-on", {
        adaptive_clearing: true, adaptive_engagement_mm: 2.54,
      });
      // ADb chosen default through the full pipeline: absent
      // key flies the morph at stepover engagement.
      const dflt = await runPipeline("pipe-default", {});

      const pocketOps = (job: Obj) =>
        job.toolpaths.operations.filter((o: Obj) => o.operation === "pocket");
      // Flag off: no adaptive anywhere.
      for (const o of pocketOps(off.job))
        expect(o.notes.join(" ")).not.toContain("adaptive");
      const offPlan = off.job.tool_plan.plans.find(
        (p: Obj) => p.id === off.job.tool_plan.chosen,
      );
      for (const l of offPlan.layers) expect("clearing" in l).toBe(false);
      // Flag on: adaptive moves present, named in notes, differ.
      const onOps = pocketOps(on.job);
      expect(onOps.length).toBeGreaterThan(0);
      expect(onOps[0].notes.join(" ")).toContain("adaptive clearing");
      expect(onOps[0].notes.join(" ")).not.toContain("fallback");
      expect(JSON.stringify(onOps.map((o: Obj) => o.moves)))
        .not.toBe(JSON.stringify(pocketOps(off.job).map((o: Obj) => o.moves)));
      // Sim verify clean on adaptive toolpaths.
      const body = simVerifyEnvelope(on.out) as Obj;
      expect(body.counts.failed_probes).toBe(0);
      expect(body.global.gouge_columns).toBe(0);
      // Engagement/time comparison on the Ø60 pocket (centre
      // 77.7,77.7 r30, EM12.70): adaptive bounds max arc.
      const inside = (p: Pt) => Math.hypot(p.x - 77.7, p.y - 77.7) <= 30;
      const first = (job: Obj) => pocketOps(job).find(
        (o: Obj) => o.layer.includes("POCKET_D6") && o.pass.stepdown_index === 0,
      );
      const eo = engagement(first(off.job).moves, inside, 6.35, 12, first(off.job).z_mm);
      const ea = engagement(first(on.job).moves, inside, 6.35, 12, first(on.job).z_mm);
      console.log(
        `container pocket engagement off max ${eo.maxDeg} mean ${eo.meanDeg.toFixed(1)} path ${eo.pathMm.toFixed(0)}mm; ` +
        `adaptive(2.54) max ${ea.maxDeg} mean ${ea.meanDeg.toFixed(1)} path ${ea.pathMm.toFixed(0)}mm; ` +
        `motion off ${off.job.toolpaths.motion_time_s}s on ${on.job.toolpaths.motion_time_s}s`,
      );
      expect(ea.maxDeg).toBeLessThan(eo.maxDeg);
      expect(ea.meanDeg).toBeLessThan(eo.meanDeg);
      // Default leg: morph flown, sim clean, motion and
      // engagement at the measured pins (off max 145 deg;
      // default max 85 deg mean 60.1; engagement 2.54 leg
      // slower still). Motion pins re-pinned decomposed
      // (v428basepinadjudicate): ADb pins off 269.1 /
      // default 274.7 predate F2e (v428sidebnonrect) flying
      // the container P02 non-rect bottom pocket on side B
      // (at ADb named NOT FLOWN under the F2c rect gate).
      // Off 269.1 -> 329.3 (+60.2 = registration bore 18.26
      // + side-B pocket 37.04 + 4.89 profile-deferred-to-B /
      // order travel in pre-existing layers, 273.99 vs
      // 269.1); default 274.7 -> 335.4 (+60.7 = same side-B
      // program + side-B pocket morph premium 0.41 + A
      // morph/travel 0.16 net of ADc chip-thinning feed-up).
      const dfltOps = pocketOps(dflt.job);
      expect(dfltOps[0].notes.join(" ")).toContain("adaptive clearing");
      expect(dfltOps[0].notes.join(" ")).not.toContain("fallback");
      const dbody = simVerifyEnvelope(dflt.out) as Obj;
      expect(dbody.counts.failed_probes).toBe(0);
      expect(dbody.global.gouge_columns).toBe(0);
      // v428fullpassh2pins re-pin: off 329.3 -> 328.6,
      // default 335.4 -> 334.7 (bisect measured, moves
      // identical 1183/2142 throughout): -0.5
      // v428kookabussidebgouge deferred-B profile/through
      // Z shift, -0.2 v428kookabuschecka mirror plunge
      // shift; estimatorisland/holder410regen/em1 measured
      // no motion move.
      expect(off.job.toolpaths.motion_time_s).toBe(328.6);
      expect(dflt.job.toolpaths.motion_time_s).toBe(334.7);
      expect(on.job.toolpaths.motion_time_s).toBeGreaterThan(
        dflt.job.toolpaths.motion_time_s,
      );
      const ed = engagement(first(dflt.job).moves, inside, 6.35, 12, first(dflt.job).z_mm);
      console.log(
        `container pocket engagement default(stepover) max ${ed.maxDeg} mean ${ed.meanDeg.toFixed(1)} path ${ed.pathMm.toFixed(0)}mm; ` +
        `motion default ${dflt.job.toolpaths.motion_time_s}s`,
      );
      expect(ed.maxDeg).toBe(85);
      expect(ed.maxDeg).toBeLessThan(eo.maxDeg);
      expect(ed.meanDeg).toBeLessThan(eo.meanDeg);
    },
    900_000,
  );
});

describe(`five-job replan pins exact (ADb default on; explicit false = ADa flag-off)${SKIP}`, () => {
  // [default-on cutting, change, explicit-false cutting]
  const PINS: Record<string, [number, number, number]> = {
    container: [246.2, 120, 240.6], // ADc feed-up (ADb 247.9, cap1 exact)
    real_container_auto: [171.3, 240, 167.2], // ADc (ADb 172.5)
    machined: [214.5, 120, 210.4], // ADc (ADb 215.7)
    eight_parts: [685.9, 120, 680.9], // ADc (ADb 687.3)
    kookabus: [5383.6, 360, 5368.9], // ADc (ADb 5387.8)
  };
  for (const [name, [onCut, change, offCut]] of Object.entries(PINS)) {
    test.skipIf(!existsSync(join(BENCH, name, "job.json")))(
      `${name}: default replan ${onCut}/${change} stamped; explicit false ${offCut}/${change}, no clearing keys`,
      () => {
        const job = JSON.parse(
          readFileSync(join(BENCH, name, "job.json"), "utf-8"),
        ) as Obj;
        const cfg = job.config_snapshot.libraries.preferences.contents.toolplan;
        const r = replanJob(job as never, cfg as never) as Obj;
        expect(r.error).toBeNull();
        expect([r.plans[0].cutting_seconds, r.plans[0].change_seconds])
          .toEqual([onCut, change]);
        for (const l of r.plans[0].layers.filter(
          (x: Obj) => x.operation === "pocket",
        )) expect(l.clearing).toBe("adaptive");
        const off = replanJob(job as never, {
          ...cfg, adaptive_clearing: false,
        } as never) as Obj;
        expect([off.plans[0].cutting_seconds, off.plans[0].change_seconds])
          .toEqual([offCut, change]);
        for (const p of off.plans)
          for (const l of p.layers) expect("clearing" in l).toBe(false);
      },
      60_000,
    );
  }
});
