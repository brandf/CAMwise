// Tests for the config validators (V4.7 — the
// mldxf_config.py port). The shipped example files are the
// fixtures: a home built from them must load clean, and each
// validator rule is exercised by mutating one field at a
// time. A bad config is a hard error, never a silent
// default — every test below asserts the throw.

import { describe, expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { CamwiseError } from "./errors.ts";
import type { RunConfig } from "./config.ts";
import {
  assertRealTTrack,
  checkClampMountable,
  clampContactType,
  configErrorName,
  effectiveZZero,
  homePaths,
  initHome,
  KNOWN_POST_PROCESSORS,
  loadClamps,
  loadMachine,
  loadPreferences,
  loadRunConfigFile,
  loadTools,
  resolveConfig,
  resolveHome,
  validatePreferences,
} from "./config-validate.ts";

const REPO_ROOT = join(import.meta.dir, "..", "..");

function makeHome(files?: Record<string, unknown>): string {
  const home = mkdtempSync(join(tmpdir(), "camwise_home_"));
  const examples: Record<string, string> = {
    "machine.json": "machine.example.json",
    "tools.json": "tools.example.json",
    "clamps.json": "clamps.example.json",
    "preferences.json": "preferences.example.json",
  };
  for (const [target, example] of Object.entries(examples)) {
    copyFileSync(join(REPO_ROOT, example), join(home, target));
  }
  for (const [name, contents] of Object.entries(files ?? {})) {
    writeFileSync(join(home, name), JSON.stringify(contents, null, 2));
  }
  return home;
}

function readJson(home: string, name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(home, name), "utf-8")) as Record<string, unknown>;
}

function writeJson(home: string, name: string, data: unknown): void {
  writeFileSync(join(home, name), JSON.stringify(data, null, 2));
}

describe("resolveHome", () => {
  test("MLDXF_HOME wins", () => {
    const prev = process.env.MLDXF_HOME;
    process.env.MLDXF_HOME = "/tmp/somewhere";
    try {
      expect(resolveHome()).toBe("/tmp/somewhere");
    } finally {
      if (prev === undefined) delete process.env.MLDXF_HOME;
      else process.env.MLDXF_HOME = prev;
    }
  });

  test("blank MLDXF_HOME is ignored", () => {
    const prev = process.env.MLDXF_HOME;
    process.env.MLDXF_HOME = "   ";
    try {
      expect(resolveHome()).toContain(".config");
    } finally {
      if (prev === undefined) delete process.env.MLDXF_HOME;
      else process.env.MLDXF_HOME = prev;
    }
  });
});

describe("loadMachine", () => {
  test("the shipped example loads", () => {
    const home = makeHome();
    try {
      const m = loadMachine(home);
      expect(m.id).toBe("onefinity-elite-foreman");
      expect(m.bed.width_mm).toBe(1222.4);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("missing machine.json names camwise init (home_not_initialized)", () => {
    const home = mkdtempSync(join(tmpdir(), "camwise_empty_"));
    try {
      let caught: unknown;
      try {
        loadMachine(home);
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(CamwiseError);
      expect((caught as CamwiseError).errorName).toBe("home_not_initialized");
      expect((caught as CamwiseError).message).toContain("camwise init");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("unknown key fails", () => {
    const home = makeHome();
    try {
      const data = readJson(home, "machine.json");
      data["bed_width_mm"] = 1222;
      writeJson(home, "machine.json", data);
      expect(() => loadMachine(home)).toThrow("unknown key");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("a slot outside the bed fails", () => {
    const home = makeHome();
    try {
      const data = readJson(home, "machine.json");
      const tTrack = data["t_track"] as Record<string, unknown>;
      const slots = tTrack["slots"] as Record<string, unknown>[];
      slots[0]!["at_y_mm"] = 99999;
      writeJson(home, "machine.json", data);
      expect(() => loadMachine(home)).toThrow("outside the bed");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("an unknown post_processor fails", () => {
    const home = makeHome();
    try {
      const data = readJson(home, "machine.json");
      data["post_processor"] = "not-a-post";
      writeJson(home, "machine.json", data);
      expect(() => loadMachine(home)).toThrow("post_processor");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("assertRealTTrack", () => {
  test("the shipped example (placeholder slots) is refused", () => {
    const home = makeHome();
    try {
      const m = loadMachine(home);
      expect(() => assertRealTTrack(m)).toThrow("placeholders");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("measured slots pass", () => {
    const home = makeHome();
    try {
      const data = readJson(home, "machine.json");
      const tTrack = data["t_track"] as Record<string, unknown>;
      const slots = tTrack["slots"] as Record<string, unknown>[];
      for (const s of slots) delete s["placeholder"];
      delete tTrack["placeholder"];
      writeJson(home, "machine.json", data);
      const m = loadMachine(home);
      expect(() => assertRealTTrack(m)).not.toThrow();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("loadTools", () => {
  test("the shipped example loads", () => {
    const home = makeHome();
    try {
      const tools = loadTools(home);
      expect(tools.tools.length).toBeGreaterThan(0);
      expect(tools.tools.map((t) => t.id)).toContain("EM6.35");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("an empty tools.json is valid (no inventory yet)", () => {
    const home = makeHome({ "tools.json": [] });
    try {
      expect(loadTools(home).tools).toEqual([]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("a missing tools.json is an error with the init hint", () => {
    const home = makeHome();
    try {
      rmSync(join(home, "tools.json"));
      expect(() => loadTools(home)).toThrow("camwise init");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("a diameter that disagrees with the id fails", () => {
    const home = makeHome();
    try {
      const data = readJson(home, "tools.json");
      const tools = (data["tools"] as Record<string, unknown>[]) ?? data;
      const list = (Array.isArray(tools) ? tools : Object.values(tools)) as Record<string, unknown>[];
      list[0]!["dia_mm"] = 99;
      writeJson(home, "tools.json", data);
      expect(() => loadTools(home)).toThrow("does not match the diameter in its id");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("a native label that disagrees with dia_mm fails", () => {
    const home = makeHome();
    try {
      const data = readJson(home, "tools.json");
      const tools = data["tools"] as Record<string, unknown>[];
      const em635 = tools.find((t) => t["id"] === "EM6.35")!;
      em635["native_label"] = "1/8in";
      writeJson(home, "tools.json", data);
      expect(() => loadTools(home)).toThrow("native_label");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("a duplicate tool id fails", () => {
    const home = makeHome();
    try {
      const data = readJson(home, "tools.json");
      const tools = data["tools"] as Record<string, unknown>[];
      tools.push({ ...tools[0] });
      writeJson(home, "tools.json", data);
      expect(() => loadTools(home)).toThrow("duplicate tool id");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  // Flute geometry (V4.21d) — RED (M1): "flute" is not in TOOL_KEYS,
  // so a compression bit in the inventory is rejected as an unknown key.
  test("a compression-flute endmill loads with its flute recorded", () => {
    const home = makeHome();
    try {
      const data = readJson(home, "tools.json");
      const tools = data["tools"] as Record<string, unknown>[];
      const em635 = tools.find((t) => t["id"] === "EM6.35")!;
      em635["flute"] = "compression";
      writeJson(home, "tools.json", data);
      const loaded = loadTools(home).tools;
      expect(loaded.find((t) => t.id === "EM6.35")!.flute).toBe("compression");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("a flute outside up-cut / down-cut / compression fails naming the allowed values", () => {
    const home = makeHome();
    try {
      const data = readJson(home, "tools.json");
      const tools = data["tools"] as Record<string, unknown>[];
      const em635 = tools.find((t) => t["id"] === "EM6.35")!;
      em635["flute"] = "spiral";
      writeJson(home, "tools.json", data);
      expect(() => loadTools(home)).toThrow("up-cut");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("a flute on a drill fails — a drill has no flutes", () => {
    const home = makeHome();
    try {
      const data = readJson(home, "tools.json");
      const tools = data["tools"] as Record<string, unknown>[];
      const drill = tools.find((t) => t["id"] === "D2.25")!;
      drill["flute"] = "compression";
      writeJson(home, "tools.json", data);
      expect(() => loadTools(home)).toThrow("drill");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("loadClamps + clampContactType + checkClampMountable", () => {
  test("the shipped example loads", () => {
    const home = makeHome();
    try {
      const clamps = loadClamps(home);
      expect(clamps.clamps.length).toBeGreaterThan(0);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("a pin method is a pin contact; anything else is top_down", () => {
    expect(
      clampContactType({ id: "p", method: "pin", footprint_mm: [1, 1], keep_out_mm: 0, t_track: false, count: 1 }),
    ).toBe("pin");
    expect(
      clampContactType({ id: "c", method: "t_track_clamp", footprint_mm: [1, 1], keep_out_mm: 0, t_track: true, count: 1 }),
    ).toBe("top_down");
  });

  test("a t_track_clamp with t_track false fails", () => {
    const home = makeHome();
    try {
      const data = readJson(home, "clamps.json");
      const clamps = data["clamps"] as Record<string, unknown>[];
      const tt = clamps.find((c) => c["method"] === "t_track_clamp")!;
      tt["t_track"] = false;
      writeJson(home, "clamps.json", data);
      expect(() => loadClamps(home)).toThrow("mounts in a slot");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("a T-track clamp with only placeholder slots is unmountable at guide time", () => {
    const home = makeHome();
    try {
      const machine = loadMachine(home);
      const clamps = loadClamps(home);
      expect(() => checkClampMountable(clamps, machine)).toThrow("no real T-track slot");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("validatePreferences / loadPreferences / loadRunConfigFile", () => {
  test("the shipped preferences load", () => {
    const home = makeHome();
    try {
      const prefs = loadPreferences(home);
      expect(prefs.inventory_mode).toBe("advisory");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("a missing preferences.json is {} (optional)", () => {
    const home = makeHome();
    try {
      rmSync(join(home, "preferences.json"));
      expect(loadPreferences(home)).toEqual({});
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("an unknown preference key fails", () => {
    expect(() => validatePreferences({ clamp_margin: 15 }, "preferences.json")).toThrow("unknown key");
  });

  test("an orientation_penalties section must carry all nine keys", () => {
    expect(() =>
      validatePreferences({ orientation_penalties: { flip: 25 } }, "preferences.json"),
    ).toThrow("missing required key");
  });

  test("an only list with a bad operation fails", () => {
    expect(() => validatePreferences({ only: ["drill", "sand"] }, "preferences.json")).toThrow(
      "drill/pocket/profile",
    );
  });

  test("a post_method_overrides value outside the method set fails", () => {
    expect(() =>
      validatePreferences({ post_method_overrides: { x: "laser" } }, "preferences.json"),
    ).toThrow("decision_needed");
  });

  test("a missing --config file is config_file_not_found, never silent defaults", () => {
    let caught: unknown;
    try {
      loadRunConfigFile("/tmp/does-not-exist-camwise-config.json");
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(CamwiseError);
    expect((caught as CamwiseError).errorName).toBe("config_file_not_found");
  });

  test("a --config file loads and its only list joins with commas", () => {
    const dir = mkdtempSync(join(tmpdir(), "camwise_cfg_"));
    try {
      const path = join(dir, "c.json");
      writeFileSync(path, JSON.stringify({ only: ["drill", "profile"], clamp_margin_mm: 20 }));
      const { config } = loadRunConfigFile(path);
      expect(config.only).toBe("drill,profile");
      expect(config.clamp_margin_mm).toBe(20);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("resolveConfig", () => {
  test("defaults are the code defaults, z_zero top", () => {
    const cfg = resolveConfig();
    expect(cfg.clamp_margin_mm).toBe(15);
    expect(cfg.z_zero).toBe("top");
    expect(cfg.z_zero_source).toBe("default");
    expect(cfg.max_drill_mm).toBe(20.0);
    expect(cfg.post_method_overrides).toEqual({});
    expect(cfg.orientation_penalties.flip).toBe(25.0);
  });

  test("z_zero precedence: config file beats home preferences beats default", () => {
    expect(
      resolveConfig({
        configFile: { vcarve: { z_zero: "bottom" } },
        preferences: { vcarve: { z_zero: "top" } },
      }).z_zero_source,
    ).toBe("config file");
    expect(
      resolveConfig({ preferences: { vcarve: { z_zero: "bottom" } } }).z_zero,
    ).toBe("bottom");
    expect(
      resolveConfig({ preferences: { vcarve: { z_zero: "bottom" } } }).z_zero_source,
    ).toBe("home preferences");
  });

  test("material: CLI wins, then the config file, then stock_size_mm as WxDxT", () => {
    expect(resolveConfig({ configFile: { stock_size_mm: [150, 100, 10] } }).material).toBe("150x100x10");
    expect(
      resolveConfig({ configFile: { material: "120x80x15" }, cli: { material: "150x100x10" } }).material,
    ).toBe("150x100x10");
  });

  test("toolplan merges over the defaults (partial sections)", () => {
    const cfg = resolveConfig({ configFile: { toolplan: { stepdown_mm: 2.0, tabs: { count: 2 } } } });
    expect(cfg.toolplan.stepdown_mm).toBe(2.0);
    expect(cfg.toolplan.stepover_pct).toBe(40);
    expect(cfg.toolplan.tabs!.count).toBe(2);
    expect(cfg.toolplan.tabs!.enabled).toBe(true);
  });

  test("effectiveZZero matches resolveConfig's rule", () => {
    expect(effectiveZZero({ vcarve: { z_zero: "bottom" } }, null)).toEqual({
      zZero: "bottom",
      source: "config file",
    });
    expect(effectiveZZero(null, { vcarve: { z_zero: "bottom" } })).toEqual({
      zZero: "bottom",
      source: "home preferences",
    });
    expect(effectiveZZero(null, null)).toEqual({ zZero: "top", source: "default" });
  });
});

describe("grain_direction (V4.21a)", () => {
  // RED (M1): a config carrying a grain direction today has
  // nowhere to put it — validatePreferences rejects the key
  // outright (unknown key) and resolveConfig has no such
  // field, so the sheet's grain never reaches the job.
  test("a config carrying grain_direction validates and keeps it", () => {
    const out = validatePreferences({ grain_direction: "x" }, "config file test.json");
    expect(out.grain_direction).toBe("x");
    const outY = validatePreferences({ grain_direction: "y" }, "config file test.json");
    expect(outY.grain_direction).toBe("y");
  });

  test("a grain_direction outside x/y fails naming the allowed values", () => {
    expect(() => validatePreferences({ grain_direction: "diagonal" }, "config file test.json")).toThrow(
      '"x" or "y"',
    );
    expect(() => validatePreferences({ grain_direction: 45 }, "config file test.json")).toThrow(
      '"x" or "y"',
    );
  });

  test("a --config file loads and its grain_direction reaches the run config", () => {
    const dir = mkdtempSync(join(tmpdir(), "camwise_cfg_"));
    try {
      const path = join(dir, "c.json");
      writeFileSync(path, JSON.stringify({ material: "600x400x18", grain_direction: "y" }));
      const { config } = loadRunConfigFile(path);
      expect(config.grain_direction).toBe("y");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("resolveConfig resolves grain from the config file, null by default", () => {
    expect(
      resolveConfig({ configFile: { grain_direction: "y" } }).grain_direction,
    ).toBe("y");
    expect(resolveConfig().grain_direction).toBeNull();
  });
});

describe("through_cut_flute (V4.21d)", () => {
  // RED (M1): "through_cut_flute" is not in TOOLPLAN_KEYS, so a
  // config requesting a compression bit for through-cuts is
  // rejected as an unknown key and never reaches the planner.
  test("a config carrying toolplan.through_cut_flute validates and keeps it", () => {
    // Cast: toolplan is not a Preferences field — validatePreferences returns the raw
    // validated dict shape, and the toolplan sub-dict rides inside it.
    const out = validatePreferences(
      { toolplan: { through_cut_flute: "compression" } },
      "config file test.json",
    ) as unknown as Record<string, unknown>;
    expect((out["toolplan"] as Record<string, unknown>)["through_cut_flute"]).toBe("compression");
    const outDown = validatePreferences(
      { toolplan: { through_cut_flute: "down-cut" } },
      "config file test.json",
    ) as unknown as Record<string, unknown>;
    expect((outDown["toolplan"] as Record<string, unknown>)["through_cut_flute"]).toBe("down-cut");
  });

  test("a through_cut_flute outside up-cut / down-cut / compression fails naming the allowed values", () => {
    expect(() =>
      validatePreferences({ toolplan: { through_cut_flute: "spiral" } }, "config file test.json"),
    ).toThrow("compression");
    expect(() =>
      validatePreferences({ toolplan: { through_cut_flute: 45 } }, "config file test.json"),
    ).toThrow("compression");
  });

  test("resolveConfig resolves through_cut_flute from the config file, null by default", () => {
    // Cast: the field does not exist on ToolplanConfig until M2.
    const fromFile = resolveConfig({
      configFile: { toolplan: { through_cut_flute: "compression" } } as unknown as RunConfig,
    }).toolplan as unknown as Record<string, unknown>;
    expect(fromFile["through_cut_flute"]).toBe("compression");
    const byDefault = resolveConfig().toolplan as unknown as Record<string, unknown>;
    expect(byDefault["through_cut_flute"]).toBeNull();
  });
});

describe("cut_direction (F11)", () => {
  // RED (M1): the per-layer cut direction has no config surface
  // today — validatePreferences rejects the key outright (unknown
  // key) and resolveConfig has no such field, so the user cannot
  // choose a cut direction and the planner cannot emit one.
  test("a config carrying cut_direction validates and keeps it", () => {
    const out = validatePreferences({ cut_direction: "conventional" }, "config file test.json");
    expect(out.cut_direction).toBe("conventional");
    const outClimb = validatePreferences({ cut_direction: "climb" }, "config file test.json");
    expect(outClimb.cut_direction).toBe("climb");
    const outNull = validatePreferences({ cut_direction: null }, "config file test.json");
    expect(outNull.cut_direction).toBeNull();
  });

  test("a cut_direction outside climb/conventional fails naming the allowed values", () => {
    expect(() => validatePreferences({ cut_direction: "diagonal" }, "config file test.json")).toThrow(
      '"climb" or "conventional"',
    );
    expect(() => validatePreferences({ cut_direction: 45 }, "config file test.json")).toThrow(
      '"climb" or "conventional"',
    );
  });

  test("a --config file loads and its cut_direction reaches the run config", () => {
    const dir = mkdtempSync(join(tmpdir(), "camwise_cfg_"));
    try {
      const path = join(dir, "c.json");
      writeFileSync(path, JSON.stringify({ material: "600x400x18", cut_direction: "conventional" }));
      const { config } = loadRunConfigFile(path);
      expect(config.cut_direction).toBe("conventional");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("resolveConfig resolves cut direction from the config file, null by default", () => {
    expect(
      resolveConfig({ configFile: { cut_direction: "conventional" } }).cut_direction,
    ).toBe("conventional");
    expect(resolveConfig().cut_direction).toBeNull();
  });
});

describe("configErrorName", () => {
  test("an init hint maps to home_not_initialized, anything else to config_error", () => {
    expect(configErrorName("run 'camwise init' to create it")).toBe("home_not_initialized");
    expect(configErrorName("unknown key: foo")).toBe("config_error");
  });
});

describe("initHome", () => {
  test("copies the four examples and refuses to overwrite", () => {
    const home = mkdtempSync(join(tmpdir(), "camwise_init_"));
    try {
      rmSync(home, { recursive: true, force: true });
      initHome(home, REPO_ROOT);
      for (const name of ["machine.json", "tools.json", "clamps.json", "preferences.json"]) {
        expect(existsSync(join(home, name))).toBe(true);
      }
      expect(existsSync(join(home, "jobs"))).toBe(true);
      let caught: unknown;
      try {
        initHome(home, REPO_ROOT);
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(CamwiseError);
      expect((caught as CamwiseError).errorName).toBe("home_already_initialized");
      expect(homePaths(home).machineFile).toBe(join(home, "machine.json"));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// test_mldxf_config.py port (V2.3, 32 checks).
//
// The checks below are the ones the Python suite proved that the
// V4.7 test file did not yet cover, numbered as in the Python file
// (1, 2a–6l). Checks already covered above are not repeated: 2a, 3,
// 3b, 4, 4b, 6a, 6b, 6d, 6e, 6e2, 6g, 6h, 6i and part of 6m5. The
// error needles are the TS loader's messages, which mirror the
// Python ones (the loader was ported message-for-message).
// ---------------------------------------------------------------------------

describe("test_mldxf_config.py port (V2.3, 32 checks)", () => {
  test("1. shipped examples load + validate (exact lists)", () => {
    const home = makeHome();
    try {
      const m = loadMachine(home);
      expect(m.id).toBe("onefinity-elite-foreman");
      expect(m.bed).toEqual({ width_mm: 1222.4, depth_mm: 1222.4 });
      expect(m.controller).toBe("masso");
      expect(m.version).toBe(1);
      const t = loadTools(home);
      expect(t.tools.map((e) => e.id)).toEqual(["EM6.35", "EM3.17", "EM9.53", "EM0.50", "D2.25"]);
      expect(t.tools.map((e) => e.native_label)).toEqual(["1/4in", "1/8in", "3/8in", "0.50 mm", "2.25 mm"]);
      expect(t.tools.map((e) => e.dia_mm)).toEqual([6.35, 3.175, 9.525, 0.5, 2.25]);
      const cl = loadClamps(home);
      expect(cl.clamps.map((e) => e.method)).toEqual(["t_track_clamp", "tape", "glue", "screw", "pin"]);
      expect(cl.clamps[0]!.t_track).toBe(true);
      expect(cl.clamps.slice(1).every((e) => e.t_track === false)).toBe(true);
      const p = loadPreferences(home);
      const cfg = JSON.parse(readFileSync(join(REPO_ROOT, "config.example.json"), "utf-8")) as Record<
        string,
        unknown
      >;
      expect(new Set(Object.keys(p))).toEqual(new Set([...Object.keys(cfg), "inventory_mode"]));
      for (const [key, value] of Object.entries(cfg)) {
        expect((p as unknown as Record<string, unknown>)[key]).toEqual(value);
      }
      expect(p.inventory_mode).toBe("advisory");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("2b. resolve_home falls back to ~/.config/multi_layer_dxf", () => {
    const prev = process.env.MLDXF_HOME;
    delete process.env.MLDXF_HOME;
    try {
      expect(resolveHome()).toBe(join(homedir(), ".config", "multi_layer_dxf"));
    } finally {
      if (prev === undefined) delete process.env.MLDXF_HOME;
      else process.env.MLDXF_HOME = prev;
    }
  });

  test("3. init_home copies all four + validates", () => {
    const home = mkdtempSync(join(tmpdir(), "camwise_init_v23_"));
    try {
      rmSync(home, { recursive: true, force: true });
      initHome(home, REPO_ROOT);
      expect(
        ["machine.json", "tools.json", "clamps.json", "preferences.json"]
          .map((n) => existsSync(join(home, n)))
          .every(Boolean),
      ).toBe(true);
      loadMachine(home);
      loadTools(home);
      loadClamps(home);
      loadPreferences(home);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("5. empty tools.json loads as valid (4 variants)", () => {
    for (const [variant, content] of [
      ["empty file", ""],
      ["bare []", "[]"],
      ["bare {}", "{}"],
      ['{"tools": []}', '{"version": 1, "tools": []}'],
    ] as const) {
      const home = mkdtempSync(join(tmpdir(), "camwise_empty_tools_"));
      try {
        writeFileSync(join(home, "tools.json"), content);
        expect(loadTools(home)).toEqual({ version: 1, tools: [] });
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    }
  });

  test("6c. overlapping T-track slots fail", () => {
    const home = makeHome();
    try {
      const data = readJson(home, "machine.json");
      const tTrack = data["t_track"] as Record<string, unknown>;
      const slots = tTrack["slots"] as Record<string, unknown>[];
      slots.push({ axis: "x", at_y_mm: 154.0, from_x_mm: 0, to_x_mm: 1222.4 });
      writeJson(home, "machine.json", data);
      expect(() => loadMachine(home)).toThrow("overlap");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("6f. invalid JSON in clamps.json fails", () => {
    const home = mkdtempSync(join(tmpdir(), "camwise_bad_json_"));
    try {
      writeFileSync(join(home, "clamps.json"), "{not json,,");
      expect(() => loadClamps(home)).toThrow("invalid JSON");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("6i2. guide-time clamp check passes on a real bed", () => {
    const home = makeHome();
    try {
      const data = readJson(home, "machine.json");
      const tTrack = data["t_track"] as Record<string, unknown>;
      tTrack["placeholder"] = false;
      for (const s of tTrack["slots"] as Record<string, unknown>[]) s["placeholder"] = false;
      writeJson(home, "machine.json", data);
      expect(() => checkClampMountable(loadClamps(home), loadMachine(home))).not.toThrow();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("6m1. unknown clamp contact type fails", () => {
    const home = makeHome();
    try {
      const data = readJson(home, "clamps.json");
      (data["clamps"] as Record<string, unknown>[])[0]!["type"] = "suction";
      writeJson(home, "clamps.json", data);
      expect(() => loadClamps(home)).toThrow("'type' must be one of");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("6m2. lateral_capacity_n must be > 0", () => {
    const home = makeHome();
    try {
      const data = readJson(home, "clamps.json");
      (data["clamps"] as Record<string, unknown>[])[0]!["lateral_capacity_n"] = 0;
      writeJson(home, "clamps.json", data);
      expect(() => loadClamps(home)).toThrow("lateral_capacity_n");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("6m3. friction_mu must be <= 1.0", () => {
    const home = makeHome();
    try {
      const data = readJson(home, "clamps.json");
      (data["clamps"] as Record<string, unknown>[])[0]!["friction_mu"] = 1.5;
      writeJson(home, "clamps.json", data);
      expect(() => loadClamps(home)).toThrow("friction_mu");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("6m4. friction_mu must be > 0", () => {
    const home = makeHome();
    try {
      const data = readJson(home, "clamps.json");
      (data["clamps"] as Record<string, unknown>[])[0]!["friction_mu"] = 0;
      writeJson(home, "clamps.json", data);
      expect(() => loadClamps(home)).toThrow("friction_mu");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("6m5. clamp_contact_type honours explicit type, infers the rest", () => {
    const home = makeHome();
    try {
      const cl = loadClamps(home);
      const tt = cl.clamps[0]!;
      expect(tt.type).toBe("top_down");
      expect(clampContactType(tt)).toBe("top_down");
      const pin = cl.clamps.find((e) => e.method === "pin")!;
      expect(clampContactType(pin)).toBe("pin");
      expect(
        clampContactType({ method: "t_track_clamp" } as unknown as Parameters<typeof clampContactType>[0]),
      ).toBe("top_down");
      expect(
        clampContactType({
          method: "t_track_clamp",
          type: "edge_push",
        } as unknown as Parameters<typeof clampContactType>[0]),
      ).toBe("edge_push");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("6j. inventory_mode other than advisory fails", () => {
    expect(() => validatePreferences({ inventory_mode: "constraining" }, "preferences.json")).toThrow(
      "advisory",
    );
  });

  test("6k. shipped machine.json names post_processor masso-mm", () => {
    const home = makeHome();
    try {
      expect(loadMachine(home).post_processor).toBe("masso-mm");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("6k2. machine.json with post_processor grbl loads", () => {
    const home = makeHome();
    try {
      const data = readJson(home, "machine.json");
      data["post_processor"] = "grbl";
      writeJson(home, "machine.json", data);
      expect(loadMachine(home).post_processor).toBe("grbl");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("6k4. machine.json with a non-string post_processor fails", () => {
    const home = makeHome();
    try {
      const data = readJson(home, "machine.json");
      data["post_processor"] = 7;
      writeJson(home, "machine.json", data);
      expect(() => loadMachine(home)).toThrow("must be one of");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("6k5. machine.json without post_processor still loads", () => {
    const home = makeHome();
    try {
      const data = readJson(home, "machine.json");
      delete data["post_processor"];
      writeJson(home, "machine.json", data);
      expect(() => loadMachine(home)).not.toThrow();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("6l. KNOWN_POST_PROCESSORS agrees with lib/execution/posts/registry.ts", () => {
    // Read as text, not imported: lib/model must not import
    // lib/execution (layers flow upward only). This mirrors the
    // Python check, which regexed the registry the same way — a post
    // added to the registry without updating KNOWN_POST_PROCESSORS
    // fails here, not at post time.
    const text = readFileSync(join(REPO_ROOT, "lib/execution/posts/registry.ts"), "utf-8");
    const ids = [...text.matchAll(/^\s*"?([A-Za-z0-9_-]+)"?:\s*(?:MASSO_MM|MASSO_INCH|GRBL|TEMPLATE)\b/gm)].map(
      (m) => m[1]!,
    );
    expect(ids.length).toBeGreaterThan(0);
    expect(ids).toEqual([...KNOWN_POST_PROCESSORS]);
  });
});
