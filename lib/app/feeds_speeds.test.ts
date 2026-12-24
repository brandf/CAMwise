// v428feedsspeeds TLb — feeds/speeds by material class.
//
// Verify-first on base a9b574ff (probe, tmp-scratch, bench
// fixtures copied read-only from the v4 tree): there is NO
// material class anywhere — `material` is stock dimensions
// (WxDxT), toolplan.material_class is refused as an unknown
// key, and EM6.35 plans at the planner formula 30 mm/s /
// 20000 rpm whether the sheet is jatoba or plywood. Five-job
// replan pins exact (container 247.9/120, real 172.5/240,
// machined 215.7/120, eight 687.3/120, kookabus 5387.8/360;
// v428adaptivedefault adaptive default ON).
//
// The slice: a chipload table by material class
// (softwood/hardwood/ply/mdf/acrylic — labelled defaults with
// provenance, never Brandon's proven feeds), RPM from the
// class surface speed and feed = chipload x flutes x RPM,
// derived per tool and clamped to the Foreman limits (Makita
// RT0701C 10000-30000 rpm, 10160 mm/min feed — the masso post
// limits) with every clamp NAMED on the tool, never silent.
// Precedence: per-tool config override > global config >
// crib feeds > material-derived > planner formula. No
// material_class = byte-identical planner-default plans
// (five-job pins exact). Hostile: an unknown material class
// refuses by name; a chipload explicitly removed
// (toolplan.chipload_mm {hardwood: null}) refuses
// feeds_speeds_missing_chipload — a missing chipload is never
// silently invented. Surfaced in the plan tool
// (defaults_source "material-derived" + feeds_derivation) and
// the setup packet (JSON + Markdown).
//
// E2E LEG (Brandon Dec 23): real bench container STEP planned
// end-to-end via cmdPlan in two materials (hardwood, ply) —
// setup packet shows derived RPM/feed per tool with
// provenance labels and named clamps; a config override wins
// exactly over the derived values.
//
// Run: bun test lib/app/feeds_speeds.test.ts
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
import { validatePreferences } from "../model/config-validate.ts";
import { CamwiseError } from "../model/errors.ts";
import {
  DEFAULT_CHIPLOAD_MM,
  FOREMAN_LIMITS,
  MATERIAL_CLASSES,
  deriveFeedsSpeeds,
} from "../model/feeds_speeds.ts";
import { validateToolCrib } from "../model/tool_crib.ts";
import { makeEndmill, replanJob, toolplanSettings } from "../pipeline/toolplan.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
const BENCH = join(REPO, "docs-v4", "bench", "runs", "jobs");
const HAVE_BENCH = existsSync(join(BENCH, "container", "job.json"));
const SKIP = HAVE_BENCH ? "" : " (bench container fixture absent — copy it in read-only)";

type Obj = Record<string, any>;

function scratchDir(prefix: string): string {
  mkdirSync(SCRATCH, { recursive: true });
  return mkdtempSync(join(SCRATCH, prefix));
}
function scratchHome(): string {
  const home = scratchDir("feeds-speeds-home-");
  for (const [example, target] of [
    ["machine.example.json", "machine.json"],
    ["tools.example.json", "tools.json"],
    ["clamps.example.json", "clamps.json"],
    ["preferences.example.json", "preferences.json"],
  ] as const) {
    cpSync(join(REPO, example), join(home, target));
  }
  return home;
}
function errorName(e: unknown): string {
  return e instanceof CamwiseError ? e.errorName : `not-camwise: ${String(e)}`;
}
function settings(cfg: Obj, crib?: unknown) {
  return toolplanSettings(cfg as never, null, null, crib as never);
}

describe("v428feedsspeeds chipload derivation (unit/hostile)", () => {
  test("chipload table: five classes, labelled defaults, Foreman limits", () => {
    expect([...MATERIAL_CLASSES]).toEqual(["softwood", "hardwood", "ply", "mdf", "acrylic"]);
    for (const cls of MATERIAL_CLASSES) {
      expect(DEFAULT_CHIPLOAD_MM[cls].chipload_mm).toBeGreaterThan(0);
      expect(DEFAULT_CHIPLOAD_MM[cls].surface_speed_m_min).toBeGreaterThan(0);
      expect(DEFAULT_CHIPLOAD_MM[cls].provenance).toContain("unproven");
    }
    // The masso post's published Foreman limits.
    expect(FOREMAN_LIMITS).toEqual({
      min_spindle_rpm: 10000,
      max_spindle_rpm: 30000,
      max_feed_mm_s: 10160 / 60,
    });
  });

  test("derived RPM/feed per tool+material, provenance labelled", () => {
    // EM6.35 hardwood: RPM = 300 m/min surface speed at dia
    // 6.35; feed = 0.10 chipload x 2 flutes x RPM.
    const hw = makeEndmill(6.35, settings({ material_class: "hardwood" }));
    expect(hw.spindle_rpm).toBe(15038);
    expect(hw.feed_mm_s).toBe(50.13);
    expect(hw.plunge_mm_s).toBe(16.71);
    expect(hw.defaults_source).toEqual({
      feed_mm_s: "material-derived",
      plunge_mm_s: "material-derived",
      spindle_rpm: "material-derived",
    });
    expect(hw.feeds_derivation).toMatchObject({
      material_class: "hardwood",
      chipload_mm: 0.1,
      chipload_source: "default",
      surface_speed_m_min: 300,
      flutes_assumed: 2,
      clamps: [],
    });
    expect(hw.feeds_derivation!.provenance).toContain("unproven");
    // Same tool in ply derives different numbers.
    const ply = makeEndmill(6.35, settings({ material_class: "ply" }));
    expect(ply.spindle_rpm).toBe(17545);
    expect(ply.feed_mm_s).toBe(70.18);
    expect(ply.feeds_derivation!.material_class).toBe("ply");
    // No material class: byte-identical planner default.
    const plain = makeEndmill(6.35, settings({}));
    expect(plain.feed_mm_s).toBe(30);
    expect(plain.spindle_rpm).toBe(20000);
    expect("defaults_source" in plain).toBe(false);
    expect("feeds_derivation" in plain).toBe(false);
  });

  test("clamps to Foreman limits are named, never silent", () => {
    // Small tool: derived RPM past the spindle top clamps.
    const small = makeEndmill(3.175, settings({ material_class: "hardwood" }));
    expect(small.spindle_rpm).toBe(30000);
    expect(small.feed_mm_s).toBe(50); // feed from the clamped RPM
    expect(small.feeds_derivation!.clamps).toEqual([
      { field: "spindle_rpm", limit: "spindle_max", derived: 30077, clamped_to: 30000 },
    ]);
    // Big tool in acrylic: derived RPM under the router floor.
    const big = makeEndmill(12.7, settings({ material_class: "acrylic" }));
    expect(big.spindle_rpm).toBe(10000);
    expect(big.feeds_derivation!.clamps).toEqual([
      { field: "spindle_rpm", limit: "spindle_min", derived: 6266, clamped_to: 10000 },
    ]);
    // A huge recorded chipload clamps feed at the machine max.
    const fast = makeEndmill(6.35, settings({
      material_class: "hardwood",
      chipload_mm: { hardwood: 1.0 },
    }));
    expect(fast.feed_mm_s).toBe(169.33);
    expect(fast.feeds_derivation!.clamps).toEqual([
      { field: "feed_mm_s", limit: "feed_max", derived: 501.27, clamped_to: 169.33 },
    ]);
    expect(fast.feeds_derivation!.chipload_source).toBe("config");
    // Config machine limits replace the Foreman defaults.
    const limited = makeEndmill(3.175, settings({
      material_class: "hardwood",
      machine_limits: { max_spindle_rpm: 18000 },
    }));
    expect(limited.spindle_rpm).toBe(18000);
    expect(limited.feeds_derivation!.clamps[0]).toMatchObject({
      limit: "spindle_max", clamped_to: 18000,
    });
    // deriveFeedsSpeeds is the one derivation, direct.
    const d = deriveFeedsSpeeds(6.35, "hardwood");
    expect(d.spindle_rpm).toBe(15038);
    expect(d.feed_mm_s).toBeCloseTo(50.127, 2);
  });

  test("config/crib overrides win over derived, exactly", () => {
    // Per-tool override wins exactly; nothing derived remains.
    const overridden = makeEndmill(6.35, settings({
      material_class: "hardwood",
      tool_overrides: { "EM6.35": { feed_mm_s: 20, spindle_rpm: 15000 } },
    }));
    expect(overridden.feed_mm_s).toBe(20);
    expect(overridden.spindle_rpm).toBe(15000);
    expect(overridden.defaults_source?.feed_mm_s).toBe("config-override");
    expect(overridden.defaults_source?.spindle_rpm).toBe("config-override");
    expect("feeds_derivation" in overridden).toBe(false);
    // Partial override: feed exact, spindle still derived+named.
    const partial = makeEndmill(6.35, settings({
      material_class: "hardwood",
      tool_overrides: { "EM6.35": { feed_mm_s: 20 } },
    }));
    expect(partial.feed_mm_s).toBe(20);
    expect(partial.spindle_rpm).toBe(15038);
    expect(partial.defaults_source?.feed_mm_s).toBe("config-override");
    expect(partial.defaults_source?.spindle_rpm).toBe("material-derived");
    expect(partial.feeds_derivation).toBeDefined();
    // Global config feed + explicit spindle win over derived.
    const global = makeEndmill(6.35, settings({
      material_class: "hardwood", feed_mm_s: 25, spindle_rpm: 18000,
    }));
    expect(global.feed_mm_s).toBe(25);
    expect(global.spindle_rpm).toBe(18000);
    expect("feeds_derivation" in global).toBe(false);
    // Crib feeds win over derived.
    const crib = validateToolCrib({
      version: 1,
      tools: [{
        id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in",
        feeds: { feed_mm_s: 12, spindle_rpm: 14000 },
      }],
    });
    const fromCrib = makeEndmill(6.35, settings(
      { material_class: "hardwood", explicit_keys: ["material_class"] }, crib,
    ));
    expect(fromCrib.feed_mm_s).toBe(12);
    expect(fromCrib.spindle_rpm).toBe(14000);
    expect(fromCrib.defaults_source?.feed_mm_s).toBe("crib");
    expect("feeds_derivation" in fromCrib).toBe(false);
    // A recorded chipload replaces the default table value.
    const recorded = makeEndmill(6.35, settings({
      material_class: "hardwood", chipload_mm: { hardwood: 0.05 },
    }));
    expect(recorded.feed_mm_s).toBe(25.06);
    expect(recorded.feeds_derivation!.chipload_source).toBe("config");
    expect(recorded.feeds_derivation!.provenance).not.toContain("default");
  });

  test("hostile: unknown material and missing chipload refuse by name", () => {
    // Unknown class in a config file: config_error naming it
    // and the known classes — never a silent default material.
    let caught: unknown = null;
    try {
      validatePreferences({ toolplan: { material_class: "jatoba" } }, "config file probe");
    } catch (e) { caught = e; }
    expect(errorName(caught)).toBe("config_error");
    expect((caught as Error).message).toContain("jatoba");
    expect((caught as Error).message).toContain("hardwood");
    // Hand-built cfg bypassing file validation still refuses.
    caught = null;
    try { settings({ material_class: "jatoba" }); } catch (e) { caught = e; }
    expect(errorName(caught)).toBe("feeds_speeds_unknown_material");
    expect((caught as Error).message).toContain("jatoba");
    // Chipload explicitly removed for the chosen class: the
    // derivation refuses, it does not invent a chipload.
    caught = null;
    try {
      settings({ material_class: "hardwood", chipload_mm: { hardwood: null } });
    } catch (e) { caught = e; }
    expect(errorName(caught)).toBe("feeds_speeds_missing_chipload");
    expect((caught as Error).message).toContain("hardwood");
    // Bad chipload / limits shapes refuse in file validation.
    for (const toolplan of [
      { material_class: "hardwood", chipload_mm: { jatoba: 0.1 } },
      { material_class: "hardwood", chipload_mm: { hardwood: -1 } },
      { material_class: "hardwood", machine_limits: { max_spindle_rpm: 0 } },
      { material_class: "hardwood", machine_limits: { warp: 9 } },
    ]) {
      caught = null;
      try { validatePreferences({ toolplan }, "config file probe"); } catch (e) { caught = e; }
      expect(errorName(caught), JSON.stringify(toolplan)).toBe("config_error");
    }
  });
});

describe(`v428feedsspeeds bench container replan (pins/decomposition)${SKIP}`, () => {
  test.skipIf(!HAVE_BENCH)("no material class: pin exact; hardwood moves seconds via derived feeds only", () => {
    const job = JSON.parse(readFileSync(join(BENCH, "container", "job.json"), "utf-8")) as Obj;
    const cfg = structuredClone(job.config_snapshot.libraries.preferences.contents.toolplan);
    const plain = replanJob(job as never, cfg as never);
    expect(plain.plans[0]!.cutting_seconds).toBeCloseTo(246.2, 1); // ADc feed-up pin (ADb 247.9)
    expect(plain.plans[0]!.change_seconds).toBe(120);
    for (const tool of plain.plans[0]!.tools) {
      expect("feeds_derivation" in tool).toBe(false);
    }
    // explicit_keys mirrors cmdPlan provenance (material_class
    // from the config file; the snapshot prefs spindle_rpm is
    // a merged default, not an explicit config spindle).
    const hw = replanJob(job as never, {
      ...cfg, material_class: "hardwood", explicit_keys: ["material_class"],
    } as never);
    // Without explicit_keys the snapshot cfg's spindle_rpm
    // counts explicit (the crib hand-built rule): spindle
    // stays 20000 and the derived feed follows the actual RPM.
    const hwFixedSpindle = replanJob(job as never, { ...cfg, material_class: "hardwood" } as never);
    const fixed317 = hwFixedSpindle.plans[0]!.tools.find((t) => t.id === "EM3.17")!;
    expect(fixed317.spindle_rpm).toBe(20000);
    expect(fixed317.feed_mm_s).toBe(33.33);
    expect(fixed317.defaults_source?.feed_mm_s).toBe("material-derived");
    expect(fixed317.defaults_source?.spindle_rpm).toBeUndefined();
    // Decomposition: same tools/layers, seconds move only
    // because derived feeds are faster than the formula.
    expect(hw.plans[0]!.tools.map((t) => t.id)).toEqual(plain.plans[0]!.tools.map((t) => t.id));
    expect(hw.plans[0]!.cutting_seconds).toBeLessThan(plain.plans[0]!.cutting_seconds);
    const em317 = hw.plans[0]!.tools.find((t) => t.id === "EM3.17")!;
    expect(em317.spindle_rpm).toBe(30000);
    expect(em317.feeds_derivation!.clamps[0]!.limit).toBe("spindle_max");
    const em1270 = hw.plans[0]!.tools.find((t) => t.id === "EM12.70")!;
    expect(em1270.spindle_rpm).toBe(10000);
    expect(em1270.feeds_derivation!.clamps[0]!.limit).toBe("spindle_min");
  });
});

describe(`v428feedsspeeds bench container cmdPlan two materials (e2e leg)${SKIP}`, () => {
  async function planContainer(home: string, configPath: string, out: string) {
    const stepDir = scratchDir("feeds-speeds-step-");
    const step = join(stepDir, "container.step");
    cpSync(join(BENCH, "container", "inputs", "input.step"), step);
    try {
      return await cmdPlan({ json: true, configPath, home, signal: null }, { step, out, mode: "full" });
    } finally {
      rmSync(stepDir, { recursive: true, force: true });
    }
  }

  test.skipIf(!HAVE_BENCH)(
    "hardwood vs ply packets show derived RPM/feed + provenance + named clamps; override wins exactly",
    async () => {
      const dirs: string[] = [];
      try {
        const home = scratchHome(); dirs.push(home);
        const cfgDir = scratchDir("feeds-speeds-cfg-"); dirs.push(cfgDir);
        const planIn = async (name: string, toolplan: Obj) => {
          const cfgPath = join(cfgDir, `${name}.json`);
          writeFileSync(cfgPath, JSON.stringify({ toolplan }));
          const out = join(scratchDir("feeds-speeds-out-"), "job"); dirs.push(out);
          await planContainer(home, cfgPath, out);
          const job = JSON.parse(readFileSync(join(out, "job.json"), "utf-8")) as Obj;
          return { job, packet: buildSetupSheet(job as never) };
        };

        const hw = await planIn("hardwood", { material_class: "hardwood" });
        const ply = await planIn("ply", { material_class: "ply" });
        for (const [run, cls] of [[hw, "hardwood"], [ply, "ply"]] as const) {
          expect(run.packet.tools_in_order.length).toBeGreaterThan(0);
          for (const tool of run.packet.tools_in_order) {
            expect(tool.defaults_source?.feed_mm_s, tool.tool_id).toBe("material-derived");
            expect(tool.defaults_source?.spindle_rpm, tool.tool_id).toBe("material-derived");
            expect(tool.feeds_derivation?.material_class).toBe(cls);
            expect(tool.feeds_derivation?.provenance).toContain("unproven");
          }
          const md = renderSetupSheetMarkdown(run.packet);
          expect(md).toContain("material-derived");
          expect(md).toContain(cls);
        }
        // The two materials derive different numbers per tool.
        const hw317 = hw.packet.tools_in_order.find((t) => t.tool_id === "EM3.17")!;
        const ply317 = ply.packet.tools_in_order.find((t) => t.tool_id === "EM3.17")!;
        expect(hw317.feed_mm_s).toBe(50);
        expect(ply317.feed_mm_s).toBe(60);
        // Clamp case named in the packet, both directions.
        expect(hw317.spindle_rpm).toBe(30000);
        expect(hw317.feeds_derivation!.clamps[0]).toMatchObject({ limit: "spindle_max", clamped_to: 30000 });
        const hw1270 = hw.packet.tools_in_order.find((t) => t.tool_id === "EM12.70")!;
        expect(hw1270.spindle_rpm).toBe(10000);
        expect(hw1270.feeds_derivation!.clamps[0]).toMatchObject({ limit: "spindle_min", clamped_to: 10000 });
        expect(renderSetupSheetMarkdown(hw.packet)).toContain("spindle_max");

        // Override wins exactly over the derived values.
        const ov = await planIn("override", {
          material_class: "hardwood",
          tool_overrides: { "EM3.17": { feed_mm_s: 20, spindle_rpm: 15000 } },
        });
        const ov317 = ov.packet.tools_in_order.find((t) => t.tool_id === "EM3.17")!;
        expect(ov317.feed_mm_s).toBe(20);
        expect(ov317.spindle_rpm).toBe(15000);
        expect(ov317.defaults_source?.feed_mm_s).toBe("config-override");
        expect(ov317.feeds_derivation).toBeUndefined();
        const ov1270 = ov.packet.tools_in_order.find((t) => t.tool_id === "EM12.70")!;
        expect(ov1270.defaults_source?.feed_mm_s).toBe("material-derived");

        // Unknown material refuses by name before outputs.
        const badCfg = join(cfgDir, "bad.json");
        writeFileSync(badCfg, JSON.stringify({ toolplan: { material_class: "jatoba" } }));
        const badOut = join(scratchDir("feeds-speeds-out-"), "job"); dirs.push(badOut);
        let caught: unknown = null;
        try { await planContainer(home, badCfg, badOut); } catch (e) { caught = e; }
        expect(errorName(caught)).toBe("config_error");
        expect((caught as Error).message).toContain("jatoba");
        expect(existsSync(badOut)).toBe(false);
      } finally {
        for (const d of dirs) rmSync(d, { recursive: true, force: true });
      }
    },
    300_000,
  );
});
