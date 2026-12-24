// v428toolcrib TLa — tool crib schema+defaults (M1 repro).
//
// Verify-first on base 6ee5cd27 (probe, tmp-scratch, bench
// fixtures copied read-only from the v4 tree): five-job replan
// pins exact (container 247.9/120, real 172.5/240, machined
// 215.7/120, eight 687.3/120, kookabus 5387.8/360;
// v428adaptivedefault adaptive default ON); the planner
// has NO crib input — home tools.json is advisory owned-flags
// only (assemble.ts: "the pipeline does not read the
// libraries"), so a recorded per-tool feeds block changes
// nothing, tool data stays config-scattered (standard sizes in
// config, feed formula in code), and an invalid tools.json is
// snapshot-recorded while the plan proceeds on invented-by-
// formula tools.
//
// The slice: a persistent tool crib (home tools.json promoted
// to the crib; shipped tool-crib.default.json = the standard
// sizes with feeds ABSENT, labelled planner-default — never
// invented proven feeds/speeds). toolplan reads crib per-tool
// defaults; config wins (global feed/plunge, explicit
// spindle/stepdown/stepover, and per-tool
// toolplan.tool_overrides above all); provenance
// (defaults_source) is recorded on a plan tool only when a
// non-planner-default source supplied a value, and surfaced in
// the setup packet. Invalid crib (duplicate id, unknown kind,
// dia/id mismatch, malformed JSON) refuses tool_crib_invalid
// before outputs; a config override naming an unknown tool
// refuses tool_crib_unknown_tool. Candidate sizes stay the
// standard list — inventory remains advisory, never
// constraining (standing rule).
//
// E2E LEG (Brandon Dec 23): real bench container STEP planned
// end-to-end via cmdPlan from crib defaults = pin-equal plan;
// a config override changes exactly the overridden tool and is
// surfaced in the setup packet; an invalid crib fails by name
// before writing outputs (out dir never created).
//
// Run: bun test lib/app/tool_crib.test.ts
import { describe, expect, test } from "bun:test";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { cmdPlan } from "./commands.ts";
import { buildSetupSheet, renderSetupSheetMarkdown } from "./setup_sheet.ts";
import {
  DEFAULT_TOOL_CRIB,
  loadToolCrib,
  validateToolCrib,
} from "../model/tool_crib.ts";
import { CamwiseError } from "../model/errors.ts";
import { makeEndmill, replanJob, toolplanSettings } from "../pipeline/toolplan.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
const BENCH = join(REPO, "docs-v4", "bench", "runs", "jobs");
const HAVE_BENCH = existsSync(join(BENCH, "container", "job.json"));
const SKIP = HAVE_BENCH ? "" : " (bench container fixture absent — copy it in read-only)";

type Obj = Record<string, any>;

function benchJob(name: string): Obj {
  return JSON.parse(readFileSync(join(BENCH, name, "job.json"), "utf-8")) as Obj;
}
function prefsCfg(job: Obj): Obj {
  return structuredClone(job.config_snapshot.libraries.preferences.contents.toolplan);
}

function scratchDir(prefix: string): string {
  mkdirSync(SCRATCH, { recursive: true });
  return mkdtempSync(join(SCRATCH, prefix));
}

/** A scratch home from the shipped examples, with tools.json
 * replaced when given. */
function scratchHome(toolsJson?: string): string {
  const home = scratchDir("tool-crib-home-");
  for (const [example, target] of [
    ["machine.example.json", "machine.json"],
    ["tools.example.json", "tools.json"],
    ["clamps.example.json", "clamps.json"],
    ["preferences.example.json", "preferences.json"],
  ] as const) {
    cpSync(join(REPO, example), join(home, target));
  }
  if (toolsJson !== undefined) writeFileSync(join(home, "tools.json"), toolsJson);
  return home;
}

function errorName(e: unknown): string {
  return e instanceof CamwiseError ? e.errorName : `not-camwise: ${String(e)}`;
}

describe("v428toolcrib crib schema + defaults (unit/hostile)", () => {
  test("shipped tool-crib.default.json is exactly DEFAULT_TOOL_CRIB, feeds absent (planner-default, never invented proven)", () => {
    const shipped = JSON.parse(readFileSync(join(REPO, "tool-crib.default.json"), "utf-8"));
    expect(shipped).toEqual(JSON.parse(JSON.stringify(DEFAULT_TOOL_CRIB)));
    for (const tool of DEFAULT_TOOL_CRIB.tools) {
      expect(tool.feeds).toBeUndefined();
    }
    // The standard candidate sizes, as crib entries.
    expect(DEFAULT_TOOL_CRIB.tools.map((t) => t.id)).toEqual([
      "EM12.70", "EM9.53", "EM6.35", "EM4.76", "EM3.17", "EM1.59",
      "EM1.00", "EM0.80", "EM0.50",
    ]);
  });

  test("hostile cribs refuse tool_crib_invalid by name", () => {
    const base = { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" };
    const cases: [string, unknown][] = [
      ["duplicate id", { version: 1, tools: [base, base] }],
      ["unknown kind", { version: 1, tools: [{ ...base, kind: "laser" }] }],
      ["dia/id mismatch", { version: 1, tools: [{ ...base, dia_mm: 6.0 }] }],
      ["unknown key", { version: 1, tools: [{ ...base, proven: true }] }],
      ["bad feeds", { version: 1, tools: [{ ...base, feeds: { feed_mm_s: -1 } }] }],
      ["not an object", "EM6.35"],
      ["tools not a list", { version: 1, tools: { "EM6.35": base } }],
    ];
    for (const [name, data] of cases) {
      let caught: unknown = null;
      try {
        validateToolCrib(data, "tools.json");
      } catch (e) {
        caught = e;
      }
      expect(errorName(caught), name).toBe("tool_crib_invalid");
    }
  });

  test("loadToolCrib: missing/empty home tools.json = default crib; malformed JSON refuses by name", () => {
    const empty = scratchDir("tool-crib-empty-");
    try {
      expect(loadToolCrib(empty)).toEqual(DEFAULT_TOOL_CRIB);
      writeFileSync(join(empty, "tools.json"), "{not json");
      let caught: unknown = null;
      try {
        loadToolCrib(empty);
      } catch (e) {
        caught = e;
      }
      expect(errorName(caught)).toBe("tool_crib_invalid");
      expect((caught as Error).message).toContain("tools.json");
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  test("crib feeds apply; config global wins over crib; per-tool override wins over both", () => {
    const crib = validateToolCrib({
      version: 1,
      tools: [{
        id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in",
        feeds: { feed_mm_s: 12, plunge_mm_s: 4, spindle_rpm: 15000, stepdown_mm: 2, stepover_pct: 30 },
      }],
    });
    // No explicit config: crib supplies every value.
    const fromCrib = makeEndmill(6.35, toolplanSettings({ explicit_keys: [] } as never, null, null, crib));
    expect(fromCrib.feed_mm_s).toBe(12);
    expect(fromCrib.plunge_mm_s).toBe(4);
    expect(fromCrib.spindle_rpm).toBe(15000);
    expect(fromCrib.stepdown_mm).toBe(2);
    expect(fromCrib.stepover_mm).toBe(1.905);
    expect(fromCrib.defaults_source).toEqual({
      feed_mm_s: "crib", plunge_mm_s: "crib", spindle_rpm: "crib",
      stepdown_mm: "crib", stepover_mm: "crib",
    });
    // Explicit config spindle/stepdown/stepover + global feed win over crib.
    const fromConfig = makeEndmill(6.35, toolplanSettings({
      feed_mm_s: 25, spindle_rpm: 18000, stepdown_mm: 2.5, stepover_pct: 50,
    } as never, null, null, crib));
    expect(fromConfig.feed_mm_s).toBe(25);
    expect(fromConfig.spindle_rpm).toBe(18000);
    expect(fromConfig.stepdown_mm).toBe(2.5);
    expect(fromConfig.stepover_mm).toBe(3.175);
    expect(fromConfig.plunge_mm_s).toBe(4); // crib plunge still applies
    // Per-tool override wins over crib and global config.
    const fromOverride = makeEndmill(6.35, toolplanSettings({
      feed_mm_s: 25,
      tool_overrides: { "EM6.35": { feed_mm_s: 20 } },
    } as never, null, null, crib));
    expect(fromOverride.feed_mm_s).toBe(20);
    expect(fromOverride.defaults_source?.feed_mm_s).toBe("config-override");
    // Default crib: byte-identical planner-default tool, no provenance key.
    const plain = makeEndmill(6.35, toolplanSettings({} as never, null, null, DEFAULT_TOOL_CRIB));
    expect(plain).toEqual(makeEndmill(6.35, toolplanSettings({} as never)));
    expect("defaults_source" in plain).toBe(false);
  });

  test("config override naming an unknown tool refuses tool_crib_unknown_tool", () => {
    let caught: unknown = null;
    try {
      toolplanSettings({ tool_overrides: { "EM99.99": { feed_mm_s: 10 } } } as never, null, null, DEFAULT_TOOL_CRIB);
    } catch (e) {
      caught = e;
    }
    expect(errorName(caught)).toBe("tool_crib_unknown_tool");
    expect((caught as Error).message).toContain("EM99.99");
  });
});

describe(`v428toolcrib bench container replan from crib (e2e leg, replan)${SKIP}`, () => {
  test.skipIf(!HAVE_BENCH)("default crib replan is deep-equal to current config plan, pin exact", () => {
    const job = benchJob("container");
    const cfg = prefsCfg(job);
    const current = replanJob(job as never, cfg as never);
    const fromCrib = replanJob(job as never, cfg as never, null, "", DEFAULT_TOOL_CRIB);
    expect(fromCrib.plans).toEqual(current.plans);
    expect(fromCrib.plans[0]!.cutting_seconds).toBeCloseTo(246.2, 1) /* ADc feed-up pin (ADb 247.9) */;
    expect(fromCrib.plans[0]!.change_seconds).toBe(120);
  });

  test.skipIf(!HAVE_BENCH)("config override changes exactly the overridden tool, surfaced in setup packet", () => {
    const job = benchJob("container");
    const cfg = prefsCfg(job);
    const current = replanJob(job as never, cfg as never, null, "", DEFAULT_TOOL_CRIB);
    const overridden = replanJob(
      job as never,
      { ...cfg, tool_overrides: { "EM3.17": { feed_mm_s: 20 } } } as never,
      null, "", DEFAULT_TOOL_CRIB,
    );
    for (let i = 0; i < current.plans.length; i++) {
      for (const tool of overridden.plans[i]!.tools) {
        const before = current.plans[i]!.tools.find((t) => t.id === tool.id)!;
        if (tool.id === "EM3.17") {
          expect(tool.feed_mm_s).toBe(20);
          expect(tool.defaults_source?.feed_mm_s).toBe("config-override");
          // Plunge derives as feed/3 from the overridden feed
          // (the planner's standing derivation); every other
          // field is the pre-override tool exactly.
          expect(tool.plunge_mm_s).toBeCloseTo(20 / 3, 2);
          expect({ ...tool, feed_mm_s: before.feed_mm_s, plunge_mm_s: before.plunge_mm_s, defaults_source: undefined })
            .toEqual({ ...before, defaults_source: undefined });
        } else {
          expect(tool).toEqual(before);
        }
      }
    }
    // Setup packet from the overridden plan surfaces the override.
    const packetJob = structuredClone(job);
    packetJob.tool_plan = { chosen: "A", error: null, plans: overridden.plans };
    const packet = buildSetupSheet(packetJob as never);
    const em317 = packet.tools_in_order.find((t) => t.tool_id === "EM3.17")!;
    expect(em317.feed_mm_s).toBe(20);
    expect(em317.defaults_source?.feed_mm_s).toBe("config-override");
    const em1270 = packet.tools_in_order.find((t) => t.tool_id === "EM12.70")!;
    expect(em1270.defaults_source).toBeUndefined();
    expect(renderSetupSheetMarkdown(packet)).toContain("EM3.17");
    expect(renderSetupSheetMarkdown(packet)).toContain("config-override");
  });
});

describe(`v428toolcrib bench container cmdPlan end-to-end${SKIP}`, () => {
  async function planContainer(home: string, configPath: string | null, out: string) {
    const stepDir = scratchDir("tool-crib-step-");
    const step = join(stepDir, "container.step");
    cpSync(join(BENCH, "container", "inputs", "input.step"), step);
    try {
      return await cmdPlan(
        { json: true, configPath, home, signal: null },
        { step, out, mode: "full" },
      );
    } finally {
      rmSync(stepDir, { recursive: true, force: true });
    }
  }

  test.skipIf(!HAVE_BENCH)(
    "plan from crib defaults pin-equal; override changes exactly one tool; invalid crib refuses before outputs",
    async () => {
      const dirs: string[] = [];
      try {
        // 1. Crib defaults (shipped-example home): plan A tools
        // are the planner-default tools, no provenance recorded.
        const home = scratchHome(); dirs.push(home);
        const out1 = join(scratchDir("tool-crib-out-"), "job"); dirs.push(out1);
        await planContainer(home, null, out1);
        const job1 = JSON.parse(readFileSync(join(out1, "job.json"), "utf-8")) as Obj;
        const planA1 = job1.tool_plan.plans.find((p: Obj) => p.id === job1.tool_plan.chosen);
        expect(planA1.tools.map((t: Obj) => t.id)).toContain("EM3.17");
        for (const tool of planA1.tools) expect(tool.defaults_source).toBeUndefined();

        // 2. Config override EM3.17 feed: exactly that tool changes.
        const cfgDir = scratchDir("tool-crib-cfg-"); dirs.push(cfgDir);
        const cfgPath = join(cfgDir, "config.json");
        writeFileSync(cfgPath, JSON.stringify({
          toolplan: { tool_overrides: { "EM3.17": { feed_mm_s: 20 } } },
        }));
        const out2 = join(scratchDir("tool-crib-out-"), "job"); dirs.push(out2);
        await planContainer(home, cfgPath, out2);
        const job2 = JSON.parse(readFileSync(join(out2, "job.json"), "utf-8")) as Obj;
        const planA2 = job2.tool_plan.plans.find((p: Obj) => p.id === job2.tool_plan.chosen);
        for (const tool of planA2.tools) {
          const before = planA1.tools.find((t: Obj) => t.id === tool.id);
          if (tool.id === "EM3.17") {
            expect(tool.feed_mm_s).toBe(20);
            expect(tool.defaults_source?.feed_mm_s).toBe("config-override");
          } else if (before) {
            expect(tool).toEqual(before);
          }
        }
        const packet = buildSetupSheet(job2 as never);
        expect(packet.tools_in_order.find((t) => t.tool_id === "EM3.17")?.defaults_source?.feed_mm_s)
          .toBe("config-override");

        // 3. Invalid crib (duplicate id): named refusal, no outputs.
        const dup = JSON.stringify({
          version: 1,
          tools: [
            { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
            { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
          ],
        });
        const badHome = scratchHome(dup); dirs.push(badHome);
        const out3 = join(scratchDir("tool-crib-out-"), "job"); dirs.push(out3);
        let caught: unknown = null;
        try {
          await planContainer(badHome, null, out3);
        } catch (e) {
          caught = e;
        }
        expect(errorName(caught)).toBe("tool_crib_invalid");
        expect(existsSync(out3)).toBe(false);

        // 4. Unknown-tool override: named refusal, no outputs.
        writeFileSync(cfgPath, JSON.stringify({
          toolplan: { tool_overrides: { "EM99.99": { feed_mm_s: 10 } } },
        }));
        const out4 = join(scratchDir("tool-crib-out-"), "job"); dirs.push(out4);
        caught = null;
        try {
          await planContainer(home, cfgPath, out4);
        } catch (e) {
          caught = e;
        }
        expect(errorName(caught)).toBe("tool_crib_unknown_tool");
        expect(existsSync(out4)).toBe(false);
      } finally {
        for (const d of dirs) rmSync(d, { recursive: true, force: true });
      }
    },
    180_000,
  );
});
