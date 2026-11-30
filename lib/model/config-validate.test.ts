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
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CamwiseError } from "./errors.ts";
import {
  assertRealTTrack,
  checkClampMountable,
  clampContactType,
  configErrorName,
  effectiveZZero,
  homePaths,
  initHome,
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
