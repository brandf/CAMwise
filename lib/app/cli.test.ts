// Tests for the Bun CLI shell (V4.7 — the mldxf.py port).
// Arg parsing and usage errors are tested by calling main()
// with captured stdout/stderr (main returns the exit code;
// camwise.ts only forwards it to process.exitCode). The
// single-part flat rendering is tested end to end on the
// machined STEP: the published job.json must be FLAT — no
// `parts` key, top-level z_top/stock/holes/pocket_count —
// with job_version 2. The z-zero precedence is tested the same
// way: a --config file beats the home preferences, which beat
// the "top" default.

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
import { initHome } from "../model/config-validate.ts";
import { CLI_COMMANDS, findCommand, main } from "./cli.ts";

const REPO_ROOT = join(import.meta.dir, "..", "..");

/** Run main(argv) with console output captured; returns the
 * exit code plus the captured text. (Bun's console.log does
 * not go through process.stdout.write, so the capture
 * patches console itself; the CLI prints only via
 * console.log/console.error.) */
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

/** A fresh home (init from the shipped examples) in a temp
 * dir; MLDXF_HOME is read at context build, so the caller
 * sets it before running the CLI. */
function freshHome(): string {
  const home = mkdtempSync(join(tmpdir(), "camwise-cli-test-home-"));
  rmSync(home, { recursive: true, force: true });
  initHome(home, REPO_ROOT);
  return home;
}

describe("command table", () => {
  test("all 17 Python commands exist", () => {
    const names = CLI_COMMANDS.map((c) => c.name).sort();
    expect(names).toEqual(
      [
        "build-view3d",
        "check",
        "clamps",
        "gcode",
        "geometry",
        "guides",
        "init",
        "job",
        "machine",
        "plan",
        "preferences",
        "rerun",
        "serve",
        "sim",
        "toolpaths",
        "tools",
        "validate-job",
      ].sort(),
    );
    for (const name of names) expect(findCommand(name)).toBeDefined();
    expect(findCommand("bogus")).toBeUndefined();
  });

  test("--version prints the version and exits 0", async () => {
    const { code, out } = await runCli(["--version"]);
    expect(code).toBe(0);
    expect(out.trim()).toBe("camwise 0.1.0 (camwise CLI, V4.7)");
  });
});

describe("usage errors (exit 1, no envelope)", () => {
  test("no command prints usage + the required-command error", async () => {
    const { code, err } = await runCli([]);
    expect(code).toBe(1);
    expect(err).toContain("ERROR: usage_error: a command is required");
  });

  test("unknown command names the choice (argparse format)", async () => {
    const { code, err } = await runCli(["bogus"]);
    expect(code).toBe(1);
    expect(err).toContain("argument <command>: invalid choice: 'bogus'");
    expect(err).toContain("choose from 'plan'");
  });

  test("plan with no step names the missing argument", async () => {
    const { code, err } = await runCli(["plan"]);
    expect(code).toBe(1);
    expect(err).toContain("the following arguments are required: step");
  });

  test("bad --mode names the argument (argparse format)", async () => {
    const { code, err } = await runCli(["plan", "test/machined.step", "--mode", "bogus"]);
    expect(code).toBe(1);
    expect(err).toContain("argument --mode: invalid choice: 'bogus'");
    expect(err).toContain("choose from 'full'");
  });

  test("bad --min-tool names the bad float", async () => {
    const { code, err } = await runCli(["plan", "test/machined.step", "--min-tool", "x"]);
    expect(code).toBe(1);
    expect(err).toContain("invalid float value: 'x'");
  });

  test("unknown flag is an error", async () => {
    const { code, err } = await runCli(["plan", "test/machined.step", "--bogus"]);
    expect(code).toBe(1);
    expect(err).toContain("unrecognized arguments: --bogus");
  });

  test("usage errors in --json mode print one envelope on stdout", async () => {
    const { code, out, err } = await runCli(["--json", "bogus"]);
    expect(code).toBe(1);
    expect(err).toBe("");
    const env = JSON.parse(out) as { ok: boolean; error: string; message: string };
    expect(env.ok).toBe(false);
    expect(env.error).toBe("usage_error");
    expect(env.message).toContain("invalid choice: 'bogus'");
  });
});

describe("config errors (exit 1, named)", () => {
  test("a missing STEP is a named error in --json mode", async () => {
    const { code, out } = await runCli(["--json", "plan", "/nonexistent.step"]);
    expect(code).toBe(1);
    const env = JSON.parse(out) as { ok: boolean; error: string };
    expect(env.ok).toBe(false);
    expect(env.error).toBe("step_file_not_found");
  });

  test("a --config naming a missing file is a hard error, never silent defaults", async () => {
    const { code, out } = await runCli([
      "--json",
      "--config",
      "/nonexistent/config.json",
      "plan",
      "test/machined.step",
    ]);
    expect(code).toBe(1);
    const env = JSON.parse(out) as { ok: boolean; error: string };
    expect(env.ok).toBe(false);
    expect(env.error).toBe("config_file_not_found");
  });

  test("rerun refuses --config (the snapshot is authoritative)", async () => {
    // The refusal happens before any job is read, so the
    // job dir need not exist: the missing-config check
    // comes first, then the refusal.
    const { code, out } = await runCli([
      "--json",
      "rerun",
      "/tmp/no-such-job",
      "--config",
      "/nonexistent/config.json",
    ]);
    expect(code).toBe(1);
    expect(JSON.parse(out).error).toBe("config_file_not_found");
    const cfg = join(mkdtempSync(join(tmpdir(), "camwise-cli-test-cfg-")), "c.json");
    writeFileSync(cfg, JSON.stringify({ z_zero: "bottom" }));
    const r2 = await runCli(["--json", "rerun", "/tmp/no-such-job", "--config", cfg]);
    expect(r2.code).toBe(1);
    expect(JSON.parse(r2.out).error).toBe("rerun_config_override");
  });
});

describe("init", () => {
  test("init creates the four library files from the examples", async () => {
    const home = mkdtempSync(join(tmpdir(), "camwise-cli-test-init-"));
    rmSync(home, { recursive: true, force: true });
    const prevHome = process.env["MLDXF_HOME"];
    process.env["MLDXF_HOME"] = home;
    try {
      const { code, out } = await runCli(["init"]);
      expect(code).toBe(0);
      expect(out).toContain("library home:");
    } finally {
      if (prevHome === undefined) delete process.env["MLDXF_HOME"];
      else process.env["MLDXF_HOME"] = prevHome;
    }
    for (const f of ["machine.json", "tools.json", "clamps.json", "preferences.json"]) {
      expect(existsSync(join(home, f))).toBe(true);
      expect(readFileSync(join(home, f), "utf-8")).toBe(
        readFileSync(join(REPO_ROOT, `${f.replace(".json", "")}.example.json`), "utf-8"),
      );
    }
  });
});

describe("single-part flat rendering + z-zero precedence (end to end)", () => {
  test("plan on the machined STEP publishes a FLAT job, job_version 2", async () => {
    const home = freshHome();
    const outdir = join(mkdtempSync(join(tmpdir(), "camwise-cli-test-plan-")), "machined");
    const prevHome = process.env["MLDXF_HOME"];
    process.env["MLDXF_HOME"] = home;
    try {
      const { code, out } = await runCli([
        "--json",
        "plan",
        "test/machined.step",
        "--out",
        outdir,
      ]);
      expect(code).toBe(0);
      const env = JSON.parse(out) as { ok: boolean; job: Record<string, unknown> };
      expect(env.ok).toBe(true);
      const job = JSON.parse(readFileSync(join(outdir, "job.json"), "utf-8")) as Record<
        string,
        unknown
      >;
      // FLAT: no parts key, top-level part fields.
      expect("parts" in job).toBe(false);
      expect(job["job_version"]).toBe(2);
      expect(typeof job["z_top"]).toBe("number");
      // stock is the bbox object {x_min, y_min, x_max, y_max,
      // z_min, z_max, thickness} (not the multi-part array).
      expect(typeof job["stock"]).toBe("object");
      expect((job["stock"] as Record<string, unknown>)["thickness"]).toBe(14);
      expect(Array.isArray(job["holes"])).toBe(true);
      expect(typeof job["pocket_count"]).toBe("number");
      expect(Array.isArray(job["layers"])).toBe(true);
      // No multi-only keys.
      for (const k of ["layout", "spacing", "registration_pins", "usable_area_mm", "toolpaths", "gcode", "sim", "clamp_margin_mm"]) {
        expect(k in job).toBe(false);
      }
      // The DXF + report are the top-level artifacts.
      expect(existsSync(join(outdir, "machined.dxf"))).toBe(true);
      expect(existsSync(join(outdir, "report.md"))).toBe(true);
      // z-zero default is "top" — the shipped preferences
      // example carries vcarve.z_zero "top", so the source
      // is "home preferences", not "default".
      const snap = job["config_snapshot"] as Record<string, unknown>;
      expect(snap["z_zero"]).toBe("top");
      expect(snap["z_zero_source"]).toBe("home preferences");
    } finally {
      if (prevHome === undefined) delete process.env["MLDXF_HOME"];
      else process.env["MLDXF_HOME"] = prevHome;
    }
  }, 60000);

  test("--config z_zero beats the home preferences", async () => {
    const home = freshHome();
    // The home preferences say "bottom" (under vcarve —
    // z_zero lives in vcarve.z_zero, not at the top level);
    // the --config file says "top" — the file wins.
    const prefs = JSON.parse(readFileSync(join(home, "preferences.json"), "utf-8")) as Record<
      string,
      unknown
    >;
    (prefs["vcarve"] as Record<string, unknown>)["z_zero"] = "bottom";
    writeFileSync(join(home, "preferences.json"), JSON.stringify(prefs, null, 2));
    const cfg = join(mkdtempSync(join(tmpdir(), "camwise-cli-test-zz-")), "c.json");
    writeFileSync(cfg, JSON.stringify({ vcarve: { z_zero: "top" } }));
    const outdir = join(mkdtempSync(join(tmpdir(), "camwise-cli-test-zzout-")), "machined");
    const prevHome = process.env["MLDXF_HOME"];
    process.env["MLDXF_HOME"] = home;
    try {
      const { code } = await runCli([
        "--json",
        "--config",
        cfg,
        "plan",
        "test/machined.step",
        "--out",
        outdir,
      ]);
      expect(code).toBe(0);
      const job = JSON.parse(readFileSync(join(outdir, "job.json"), "utf-8")) as Record<
        string,
        unknown
      >;
      const snap = job["config_snapshot"] as Record<string, unknown>;
      expect(snap["z_zero"]).toBe("top");
      expect(snap["z_zero_source"]).toBe("config file");
    } finally {
      if (prevHome === undefined) delete process.env["MLDXF_HOME"];
      else process.env["MLDXF_HOME"] = prevHome;
    }
  }, 120000);

  test("home preferences z_zero beats the default", async () => {
    const home = freshHome();
    const prefs = JSON.parse(readFileSync(join(home, "preferences.json"), "utf-8")) as Record<
      string,
      unknown
    >;
    (prefs["vcarve"] as Record<string, unknown>)["z_zero"] = "bottom";
    writeFileSync(join(home, "preferences.json"), JSON.stringify(prefs, null, 2));
    const outdir = join(mkdtempSync(join(tmpdir(), "camwise-cli-test-zz2-")), "machined");
    const prevHome = process.env["MLDXF_HOME"];
    process.env["MLDXF_HOME"] = home;
    try {
      const { code } = await runCli(["--json", "plan", "test/machined.step", "--out", outdir]);
      expect(code).toBe(0);
      const job = JSON.parse(readFileSync(join(outdir, "job.json"), "utf-8")) as Record<
        string,
        unknown
      >;
      const snap = job["config_snapshot"] as Record<string, unknown>;
      expect(snap["z_zero"]).toBe("bottom");
      expect(snap["z_zero_source"]).toBe("home preferences");
    } finally {
      if (prevHome === undefined) delete process.env["MLDXF_HOME"];
      else process.env["MLDXF_HOME"] = prevHome;
    }
  }, 60000);
});

describe("grain_direction (V4.21a, end to end)", () => {
  test("--config grain_direction lands on the flat job and its snapshot", async () => {
    const home = freshHome();
    const cfg = join(mkdtempSync(join(tmpdir(), "camwise-cli-test-grain-")), "c.json");
    writeFileSync(cfg, JSON.stringify({ grain_direction: "y" }));
    const outdir = join(mkdtempSync(join(tmpdir(), "camwise-cli-test-grainout-")), "machined");
    const prevHome = process.env["MLDXF_HOME"];
    process.env["MLDXF_HOME"] = home;
    try {
      const { code } = await runCli([
        "--json",
        "--config",
        cfg,
        "plan",
        "test/machined.step",
        "--out",
        outdir,
      ]);
      expect(code).toBe(0);
      const job = JSON.parse(readFileSync(join(outdir, "job.json"), "utf-8")) as Record<
        string,
        unknown
      >;
      // End to end: config -> job -> stored record. The flat
      // job carries the grain at the top level, next to the
      // stock it describes, and the snapshot records it too
      // (plus the verbatim config file contents).
      expect(job["grain_direction"]).toBe("y");
      const snap = job["config_snapshot"] as Record<string, unknown>;
      expect(snap["grain_direction"]).toBe("y");
      const cfgFile = snap["config_file"] as Record<string, unknown>;
      expect((cfgFile["contents"] as Record<string, unknown>)["grain_direction"]).toBe("y");
      // Surfaced where the job's stock is described.
      const { code: jobCode, out: jobOut } = await runCli(["job", outdir]);
      expect(jobCode).toBe(0);
      expect(jobOut).toContain("grain direction: along Y");
    } finally {
      if (prevHome === undefined) delete process.env["MLDXF_HOME"];
      else process.env["MLDXF_HOME"] = prevHome;
    }
  }, 120000);

  test("no grain supplied: the job carries no grain key anywhere", async () => {
    const home = freshHome();
    const outdir = join(mkdtempSync(join(tmpdir(), "camwise-cli-test-nograin-")), "machined");
    const prevHome = process.env["MLDXF_HOME"];
    process.env["MLDXF_HOME"] = home;
    try {
      const { code } = await runCli(["--json", "plan", "test/machined.step", "--out", outdir]);
      expect(code).toBe(0);
      const job = JSON.parse(readFileSync(join(outdir, "job.json"), "utf-8")) as Record<
        string,
        unknown
      >;
      // Absent grain changes nothing: no top-level key, no
      // snapshot key — the published job is byte-identical
      // in shape to before.
      expect("grain_direction" in job).toBe(false);
      const snap = job["config_snapshot"] as Record<string, unknown>;
      expect("grain_direction" in snap).toBe(false);
      const { out: jobOut } = await runCli(["job", outdir]);
      expect(jobOut).not.toContain("grain direction");
    } finally {
      if (prevHome === undefined) delete process.env["MLDXF_HOME"];
      else process.env["MLDXF_HOME"] = prevHome;
    }
  }, 120000);
});

describe("cut_direction (F11, end to end)", () => {
  test("--config cut_direction lands on the plan layers, the job, and its snapshot", async () => {
    const home = freshHome();
    const cfg = join(mkdtempSync(join(tmpdir(), "camwise-cli-test-cutdir-")), "c.json");
    writeFileSync(cfg, JSON.stringify({ cut_direction: "conventional" }));
    const outdir = join(mkdtempSync(join(tmpdir(), "camwise-cli-test-cutdirout-")), "machined");
    const prevHome = process.env["MLDXF_HOME"];
    process.env["MLDXF_HOME"] = home;
    try {
      const { code } = await runCli([
        "--json",
        "--config",
        cfg,
        "plan",
        "test/machined.step",
        "--out",
        outdir,
      ]);
      expect(code).toBe(0);
      const job = JSON.parse(readFileSync(join(outdir, "job.json"), "utf-8")) as Record<
        string,
        unknown
      >;
      // End to end: config -> planner -> plan layers. Every
      // layer of every plan carries the configured direction.
      const toolPlan = job["tool_plan"] as Record<string, unknown>;
      const plans = toolPlan["plans"] as Record<string, unknown>[];
      expect(plans.length).toBeGreaterThan(0);
      for (const plan of plans) {
        const layers = plan["layers"] as Record<string, unknown>[];
        expect(layers.length).toBeGreaterThan(0);
        for (const l of layers) expect(l["cut_direction"]).toBe("conventional");
      }
      // Recorded on the job and its snapshot, like the grain.
      expect(job["cut_direction"]).toBe("conventional");
      const snap = job["config_snapshot"] as Record<string, unknown>;
      expect(snap["cut_direction"]).toBe("conventional");
      // Surfaced where the job's stock is described.
      const { code: jobCode, out: jobOut } = await runCli(["job", outdir]);
      expect(jobCode).toBe(0);
      expect(jobOut).toContain("cut direction: conventional");
    } finally {
      if (prevHome === undefined) delete process.env["MLDXF_HOME"];
      else process.env["MLDXF_HOME"] = prevHome;
    }
  }, 120000);

  test("no cut_direction supplied: no plan layer carries the key", async () => {
    const home = freshHome();
    const outdir = join(mkdtempSync(join(tmpdir(), "camwise-cli-test-nocutdir-")), "machined");
    const prevHome = process.env["MLDXF_HOME"];
    process.env["MLDXF_HOME"] = home;
    try {
      const { code } = await runCli(["--json", "plan", "test/machined.step", "--out", outdir]);
      expect(code).toBe(0);
      const job = JSON.parse(readFileSync(join(outdir, "job.json"), "utf-8")) as Record<
        string,
        unknown
      >;
      // Absent cut direction changes nothing: no top-level
      // key, no snapshot key, no key on any plan layer — the
      // published job is byte-identical in shape to before.
      expect("cut_direction" in job).toBe(false);
      const snap = job["config_snapshot"] as Record<string, unknown>;
      expect("cut_direction" in snap).toBe(false);
      const toolPlan = job["tool_plan"] as Record<string, unknown>;
      const plans = toolPlan["plans"] as Record<string, unknown>[];
      for (const plan of plans) {
        for (const l of plan["layers"] as Record<string, unknown>[]) {
          expect("cut_direction" in l).toBe(false);
        }
      }
      const { out: jobOut } = await runCli(["job", outdir]);
      expect(jobOut).not.toContain("cut direction");
    } finally {
      if (prevHome === undefined) delete process.env["MLDXF_HOME"];
      else process.env["MLDXF_HOME"] = prevHome;
    }
  }, 120000);
});

describe("z_zero (V4.26, end to end)", () => {
  test("--config vcarve.z_zero bottom: the job summary shows bottom", async () => {
    const home = freshHome();
    const cfg = join(mkdtempSync(join(tmpdir(), "camwise-cli-test-zz-")), "c.json");
    writeFileSync(cfg, JSON.stringify({ vcarve: { z_zero: "bottom" } }));
    const outdir = join(mkdtempSync(join(tmpdir(), "camwise-cli-test-zzout-")), "machined");
    const prevHome = process.env["MLDXF_HOME"];
    process.env["MLDXF_HOME"] = home;
    try {
      const { code, out: planOut } = await runCli([
        "--config",
        cfg,
        "plan",
        "test/machined.step",
        "--out",
        outdir,
      ]);
      expect(code).toBe(0);
      const job = JSON.parse(readFileSync(join(outdir, "job.json"), "utf-8")) as Record<
        string,
        unknown
      >;
      // Recorded on the job: the setting, not a derived placement.
      expect(job["z_zero"]).toBe("bottom");
      // Surfaced in the plan summary (the one-paragraph human
      // summary) and in the job summary (camwise job).
      expect(planOut).toContain("z-zero: bottom");
      const { code: jobCode, out: jobOut } = await runCli(["job", outdir]);
      expect(jobCode).toBe(0);
      expect(jobOut).toContain("z-zero: bottom");
    } finally {
      if (prevHome === undefined) delete process.env["MLDXF_HOME"];
      else process.env["MLDXF_HOME"] = prevHome;
    }
  }, 120000);

  test("no z_zero supplied: the job summary shows the top default", async () => {
    const home = freshHome();
    const outdir = join(mkdtempSync(join(tmpdir(), "camwise-cli-test-zztop-")), "machined");
    const prevHome = process.env["MLDXF_HOME"];
    process.env["MLDXF_HOME"] = home;
    try {
      const { code, out: planOut } = await runCli([
        "plan",
        "test/machined.step",
        "--out",
        outdir,
      ]);
      expect(code).toBe(0);
      const job = JSON.parse(readFileSync(join(outdir, "job.json"), "utf-8")) as Record<
        string,
        unknown
      >;
      expect(job["z_zero"]).toBe("top");
      expect(planOut).toContain("z-zero: top");
      const { out: jobOut } = await runCli(["job", outdir]);
      expect(jobOut).toContain("z-zero: top");
    } finally {
      if (prevHome === undefined) delete process.env["MLDXF_HOME"];
      else process.env["MLDXF_HOME"] = prevHome;
    }
  }, 120000);
});

// Referenced so the import is not dead: the CLI reads the
// STEP relative to the repo root, and the tests above run
// from the worktree root.
void copyFileSync;
