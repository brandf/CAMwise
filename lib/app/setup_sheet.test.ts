// v428setupsheet SSa — operator setup-sheet packet (M1 repro).
//
// Verify-first on base f5bf67f0: report.md carries fragments
// (material line, tool plan, flags, workholding guides section,
// toolpaths motion) and job.json carries the sourced state, but
// NO single setup packet is emitted beside the G-code — setup
// facts for the pending live cut are scattered across report /
// guides / job.json, and nothing machine-readable consolidates
// stock, sheet map, tools in order with feeds, clamps, zeroing,
// runtime, and warnings for the agent to check at cut time.
//
// E2E LEG (mandatory, Brandon Dec 23): scratch-copy the real
// bench container job (fixture read-only, never written in
// place), run the real `camwise gcode` handler path, and
// require a setup packet beside the posted .nc whose numbers
// cross-check field-by-field against that job's job.json/plan.
// Hostile variant: guides never ran (workholding null) + flags
// present — the packet must name the missing stage and surface
// the flags verbatim, never drop or invent clamp positions.
//
// Bench job source: CAMWISE_SETUP_E2E_JOB_DIR when set, else the
// in-tree bench container (gitignored, copied in read-only for
// proof runs); absent fixture = named skip, never a silent pass.
//
// Run: bun test lib/app/setup_sheet.test.ts
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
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
import { cmdGcode } from "./commands.ts";
import {
  buildSetupSheet,
  renderSetupSheetMarkdown,
  validateSetupSheet,
} from "./setup_sheet.ts";
import type { Job } from "../model/job.ts";

const REPO = join(import.meta.dir, "..", "..");
const SCRATCH = join(REPO, "..", "tmp-scratch");
const JOB_DIR =
  process.env.CAMWISE_SETUP_E2E_JOB_DIR ??
  join(REPO, "docs-v4", "bench", "runs", "jobs", "container");
const HAVE_JOB = existsSync(join(JOB_DIR, "job.json"));
const SKIP = HAVE_JOB ? "" : " (bench container fixture absent — copy it in read-only)";

type Obj = Record<string, any>;

function scratchCopy(mutate?: (job: Obj) => void): string {
  mkdirSync(SCRATCH, { recursive: true });
  const dir = mkdtempSync(join(SCRATCH, "setup-sheet-"));
  cpSync(JOB_DIR, dir, { recursive: true });
  // The sim delta log is large and irrelevant to posting; the
  // recorded sim section in job.json is what the gate reads.
  rmSync(join(dir, "sim"), { recursive: true, force: true });
  if (mutate) {
    const job = JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")) as Obj;
    mutate(job);
    const blob = JSON.stringify(job);
    writeFileSync(join(dir, "job.json"), blob);
    writeFileSync(join(dir, "manifest.json"), blob);
  }
  return dir;
}

function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

async function postGcode(dir: string) {
  return cmdGcode(
    { json: true, configPath: null, home: join(dir, "..", "setup-sheet-home"), signal: null },
    { job_dir: dir, post: "masso-mm" },
  );
}

describe("v428setupsheet setup packet beside G-code (e2e, bench container)", () => {
  test.skipIf(!HAVE_JOB)(
    `packet emitted beside .nc, every number sourced from job.json/plan${SKIP}`,
    async () => {
      const dir = scratchCopy();
      try {
        const reportBefore = sha256File(join(dir, "report.md"));
        const dxfBefore = sha256File(join(dir, "container.dxf"));
        const result = await postGcode(dir);
        const job = JSON.parse(readFileSync(join(dir, "job.json"), "utf-8")) as Obj;
        const plan = job.tool_plan.plans.find((p: Obj) => p.id === job.tool_plan.chosen);

        // Packet beside the posted G-code, named in the payload.
        const packetPath = join(dir, "gcode", "container-masso-mm.setup.json");
        const mdPath = join(dir, "gcode", "container-masso-mm.setup.md");
        expect(existsSync(packetPath)).toBe(true);
        expect(existsSync(mdPath)).toBe(true);
        expect(result.payload.setup_sheets).toEqual([
          { file: "gcode/container-masso-mm.setup.json", markdown_file: "gcode/container-masso-mm.setup.md" },
        ]);

        const packet = JSON.parse(readFileSync(packetPath, "utf-8")) as Obj;
        expect(packet.schema).toBe("camwise.setup-sheet");
        expect(packet.version).toBe(1);
        expect(packet.job_id).toBe(job.job_id);
        expect(packet.plan_id).toBe(job.tool_plan.chosen);
        // Staleness fingerprint: the exact job.json the packet
        // was sourced from, so an agent can detect drift.
        expect(packet.source_job_sha256).toBe(sha256File(join(dir, "job.json")));

        // Stock + sheet map sourced, not re-derived.
        expect(packet.sheets).toHaveLength(1);
        const sheet = packet.sheets[0];
        const stock = job.material ?? job.suggested_material;
        expect(sheet.stock).toEqual({
          x_mm: stock.x,
          y_mm: stock.y,
          thickness_mm: stock.thickness,
          source: job.material ? "material" : "suggested_material",
        });
        expect(sheet.parts.map((p: Obj) => p.name)).toEqual(job.layout.map((l: Obj) => l.name));
        for (const [i, part] of sheet.parts.entries()) {
          expect(part.placement.x_mm).toBe(job.layout[i].x_mm);
          expect(part.placement.y_mm).toBe(job.layout[i].y_mm);
          expect(part.placement.w_mm).toBe(job.layout[i].w_mm);
          expect(part.placement.d_mm).toBe(job.layout[i].d_mm);
        }

        // Tools in first-use order, feeds/speeds verbatim from plan.
        const firstUse: string[] = [];
        for (const l of plan.layers) if (!firstUse.includes(l.tool_id)) firstUse.push(l.tool_id);
        expect(packet.tools_in_order.map((t: Obj) => t.tool_id)).toEqual(firstUse);
        for (const tool of packet.tools_in_order) {
          const src = plan.tools.find((t: Obj) => t.id === tool.tool_id);
          expect(tool.feed_mm_s).toBe(src.feed_mm_s);
          expect(tool.plunge_mm_s).toBe(src.plunge_mm_s);
          expect(tool.spindle_rpm).toBe(src.spindle_rpm);
          expect(tool.stepdown_mm).toBe(src.stepdown_mm);
          expect(tool.stepover_mm).toBe(src.stepover_mm);
          expect(tool.dia_mm).toBe(src.dia_mm);
          expect(tool.layers).toEqual(
            plan.layers.filter((l: Obj) => l.tool_id === tool.tool_id).map((l: Obj) => l.layer),
          );
        }
        expect(packet.layers_in_order.map((l: Obj) => l.layer)).toEqual(
          plan.layers.map((l: Obj) => l.layer),
        );

        // Runtime: plan estimate + toolpath motion, labelled apart.
        expect(packet.runtime.plan.cutting_seconds).toBe(plan.cutting_seconds);
        expect(packet.runtime.plan.change_seconds).toBe(plan.change_seconds);
        expect(packet.runtime.plan.total_seconds).toBe(plan.cutting_seconds + plan.change_seconds);
        expect(packet.runtime.plan.tool_changes).toBe(plan.tool_changes);
        expect(packet.runtime.toolpaths_motion_seconds).toBe(job.toolpaths.motion_time_s);

        // Clamps verbatim from workholding; zeroing from z_zero.
        expect(sheet.clamps.map((c: Obj) => [c.clamp_id, c.x_mm, c.y_mm])).toEqual(
          job.workholding.clamps.map((c: Obj) => [c.clamp_id, c.x_mm, c.y_mm]),
        );
        expect(sheet.workholding.balance_verdict).toBe(job.workholding.balance.verdict);
        expect(packet.zeroing.z_zero).toBe(job.z_zero);

        // Warnings surfaced, G-code entry matches the post.
        expect(packet.warnings.flags).toEqual(job.flags);
        const entry = job.gcode.find((g: Obj) => g.post_id === "masso-mm");
        expect(packet.gcode).toContainEqual(
          expect.objectContaining({ file: entry.file, sha256: entry.sha256, verified: entry.verified }),
        );
        expect(packet.missing_stages.map((m: Obj) => m.stage)).not.toContain("guides");

        // Human rendering from the same facts.
        const md = readFileSync(mdPath, "utf-8");
        expect(md).toContain(job.job_id);
        expect(md).toContain(String(stock.x));
        for (const t of packet.tools_in_order) expect(md).toContain(t.tool_id);

        // Additive only: existing outputs byte-identical.
        expect(sha256File(join(dir, "report.md"))).toBe(reportBefore);
        expect(sha256File(join(dir, "container.dxf"))).toBe(dxfBefore);
        expect(sha256File(join(dir, entry.file))).toBe(entry.sha256);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    120_000,
  );

  test.skipIf(!HAVE_JOB)(
    `hostile: guides never ran + flags present — named, never dropped or invented${SKIP}`,
    async () => {
      const flags = ["POCKET NOT FROM TOP: synthetic hostile flag", "second flag — read before cutting"];
      const dir = scratchCopy((job) => {
        job.workholding = null;
        job.flags = flags;
      });
      try {
        await postGcode(dir);
        const packet = JSON.parse(
          readFileSync(join(dir, "gcode", "container-masso-mm.setup.json"), "utf-8"),
        ) as Obj;
        expect(packet.warnings.flags).toEqual(flags);
        expect(packet.sheets[0].clamps).toEqual([]);
        expect(packet.sheets[0].workholding).toBeNull();
        expect(packet.missing_stages.map((m: Obj) => m.stage)).toContain("guides");
        const md = readFileSync(join(dir, "gcode", "container-masso-mm.setup.md"), "utf-8");
        for (const f of flags) expect(md).toContain(f);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    120_000,
  );
});

// ---------------------------------------------------------------- M2 unit legs

function syntheticJob(overrides: Obj = {}): Job {
  const part = (name: string, sheet: number) => ({
    name,
    label: name,
    flip_x: false,
    flip_y: false,
    footprint_mm: [100, 80],
    height_mm: 12,
    holes: [],
    layers: [`${name}__PROFILE_THRU`],
    pack_rotate_z_deg: 0,
    pocket_count: 0,
    profile_tool_dia_mm: 6.35,
    rotate_z_deg: 0,
    stock: { thickness: 12, x_min: 0, y_min: 0, x_max: 100, y_max: 80, z_min: 0, z_max: 12 },
    x_mm: 15,
    y_mm: 15,
    z_top: 12,
    _sheet: sheet,
  });
  const job: Obj = {
    job_version: 3,
    job_id: "synthetic",
    cli_version: "test",
    created_at: "2026-12-23T00:00:00Z",
    source_step: "synthetic.step",
    source_step_sha256: "",
    units: "mm",
    clamp_margin_mm: 15,
    config_snapshot: null,
    z_zero: "bottom",
    material: null,
    suggested_material: { x: 300, y: 250, thickness: 12 },
    parts: [part("P01_P01", 0), part("P02_P02", 1)],
    layers: ["P01_P01", "P02_P02"].map((name) => ({
      layer: `${name}__PROFILE_THRU`,
      part: name,
      operation: "profile",
      start_depth: 0,
      cut_depth: 12,
      segment_count: 4,
      est: {},
    })),
    layout: ["P01_P01", "P02_P02"].map((name, i) => ({
      name,
      x_mm: 15,
      y_mm: 15,
      w_mm: 100,
      d_mm: 80,
      rotate_z_deg: 0,
      profile_tool_dia_mm: 6.35,
      sheet: i,
    })),
    sheets: [
      { index: 0, parts: ["P01_P01"], material: { x: 300, y: 250, thickness: 12 } },
      { index: 1, parts: ["P02_P02"], material: { x: 280, y: 220, thickness: 18 } },
    ],
    spacing: null,
    tool_plan: {
      chosen: "A",
      error: null,
      plans: [
        {
          id: "A",
          variant: "single",
          change_seconds: 60,
          cutting_seconds: 200,
          dependency_warnings: ["dep warning"],
          finish_pockets: 0,
          tool_changes: 1,
          tool_change_seconds: 60,
          overcuts: [{ layer: "P01_P01__PROFILE_THRU", tool_id: "EM6.35", overcut_mm_per_side: 0.5, min_width_mm: 5 }],
          skipped: [],
          tools: [
            { id: "EM6.35", kind: "endmill", dia_mm: 6.35, name: "End Mill 6.35", feed_mm_s: 10, plunge_mm_s: 3, spindle_rpm: 18000, stepdown_mm: 3, stepover_mm: 3, tool_number: 1 },
            { id: "EM3.17", kind: "endmill", dia_mm: 3.175, name: "End Mill 1/8in", feed_mm_s: 15, plunge_mm_s: 5, spindle_rpm: 20000, stepdown_mm: 1.5, stepover_mm: 1.27, tool_number: 2 },
          ],
          layers: [
            { layer: "P02_P02__PROFILE_THRU", operation: "profile", kind: "endmill", tool_id: "EM3.17", seconds: 90, allowance_mm: 0, overcut_mm_per_side: 0, tabs: null, note: "" },
            { layer: "P01_P01__PROFILE_THRU", operation: "profile", kind: "endmill", tool_id: "EM6.35", seconds: 110, allowance_mm: 0, overcut_mm_per_side: 0.5, tabs: { count: 4, length_mm: 5, thickness_mm: 1 }, note: "tabs" },
          ],
        },
      ],
    },
    toolpaths: {
      version: 1,
      plan: "A",
      generator: "test",
      clearance_z_mm: 15,
      motion_time_s: 195,
      motion_by_tool: {},
      motion_by_operation: {},
      operations: [],
      skipped: [{ layer: "P01_P01__PROFILE_THRU", loop: 2, reason: "tool_too_large", detail: "no ring" }],
      stats: { moves: 0, operations: 0, rapid: 0, feed: 0, arc: 0 },
      cut_order: ["profile"],
      z_model: "job",
    },
    workholding: {
      sheets: [0, 1].map((index) => ({
        index,
        parts: [index === 0 ? "P01_P01" : "P02_P02"],
        workholding: {
          clamps: [
            {
              sheet: index,
              clamp_id: `clamp-${index}`,
              method: "t_track_clamp",
              contact_type: "top_down",
              footprint_mm: [20, 12],
              x_mm: 50 + index,
              y_mm: 6,
              slot: "x-axis slot at y=6 mm",
              slot_axis: "x",
              slot_at_mm: 6,
              slot_from_mm: 0,
              slot_to_mm: 300,
              roles: ["hold-down"],
              force_check: { status: "proven", hold_force_n: 100, lateral_capacity_n: 20, required_hold_down_n: 5, required_lateral_n: 1, worst_force_n: 2, note: "" },
              reason: "",
            },
          ],
          balance: { verdict: index === 0 ? "proven" : "insufficient" },
          sheet_origin_on_bed_mm: [0, 0],
          notes: [],
          recommendation: `sheet ${index} recommendation`,
        },
      })),
      clamps: [],
      balance: { verdict: "insufficient" },
      sheet_origin_on_bed_mm: [0, 0],
      notes: [],
      recommendation: "worst sheet",
    },
    gcode: [
      { sheet: 0, file: "gcode/synthetic-sheet1-masso-mm.nc", generated_at: "2026-12-23T00:00:00Z", post_id: "masso-mm", sha256: "aa", verified: true },
      { sheet: 1, file: "gcode/synthetic-sheet2-masso-mm.nc", generated_at: "2026-12-23T00:00:00Z", post_id: "masso-mm", sha256: "bb", verified: false },
    ],
    sim: null,
    validation: null,
    flags: ["flag one"],
    cut_order: ["profile"],
    inputs_embedded: false,
    registration_pins: null,
    usable_area_mm: null,
    machine_profile: null,
    outputs: [],
    ...overrides,
  };
  for (const p of job.parts) delete p._sheet;
  return job as Job;
}

describe("v428setupsheet packet builder (unit)", () => {
  test("multi-sheet: per-sheet stock/parts/clamps/tools/layers/gcode correct", () => {
    const packet = buildSetupSheet(syntheticJob(), "deadbeef");
    expect(validateSetupSheet(packet)).toEqual([]);
    expect(validateSetupSheet(JSON.parse(JSON.stringify(packet)))).toEqual([]);
    expect(packet.sheets).toHaveLength(2);
    expect(packet.sheets[0].stock).toEqual({ x_mm: 300, y_mm: 250, thickness_mm: 12, source: "sheet_material" });
    expect(packet.sheets[1].stock).toEqual({ x_mm: 280, y_mm: 220, thickness_mm: 18, source: "sheet_material" });
    expect(packet.sheets[0].parts.map((p) => p.name)).toEqual(["P01_P01"]);
    expect(packet.sheets[1].parts.map((p) => p.name)).toEqual(["P02_P02"]);
    expect(packet.sheets[0].clamps.map((c) => c.clamp_id)).toEqual(["clamp-0"]);
    expect(packet.sheets[1].clamps.map((c) => c.clamp_id)).toEqual(["clamp-1"]);
    expect(packet.sheets[0].workholding?.balance_verdict).toBe("proven");
    expect(packet.sheets[1].workholding?.balance_verdict).toBe("insufficient");
    expect(packet.sheets[0].layers).toEqual(["P01_P01__PROFILE_THRU"]);
    expect(packet.sheets[1].layers).toEqual(["P02_P02__PROFILE_THRU"]);
    expect(packet.sheets[0].tools_in_order).toEqual(["EM6.35"]);
    expect(packet.sheets[1].tools_in_order).toEqual(["EM3.17"]);
    expect(packet.sheets[0].gcode.map((g) => g.sha256)).toEqual(["aa"]);
    expect(packet.sheets[1].gcode.map((g) => g.sha256)).toEqual(["bb"]);
    // Tools in first-use (plan layer) order, not plan.tools order.
    expect(packet.tools_in_order.map((t) => t.tool_id)).toEqual(["EM3.17", "EM6.35"]);
    expect(packet.runtime.plan).toEqual({
      cutting_seconds: 200,
      change_seconds: 60,
      total_seconds: 260,
      tool_changes: 1,
    });
    expect(packet.zeroing.z_zero).toBe("bottom");
    expect(packet.warnings.flags).toEqual(["flag one"]);
    expect(packet.warnings.dependency_warnings).toEqual(["dep warning"]);
    expect(packet.warnings.overcuts).toHaveLength(1);
    expect(packet.warnings.toolpath_skipped).toHaveLength(1);
    expect(packet.preflight.gcode_verified).toBe(false);
    expect(packet.preflight.balance_verdict).toBe("insufficient");
    expect(packet.missing_stages.map((m) => m.stage)).toEqual(["validation"]);
    const md = renderSetupSheetMarkdown(packet);
    expect(md).toContain("Sheet 2");
    expect(md).toContain("280 x 220 x 18");
    expect(md).toContain("flag one");
    expect(md).toContain("UNVERIFIED");
  });

  test("hostile: unplanned job names every missing stage, invents nothing", () => {
    const packet = buildSetupSheet(
      syntheticJob({
        sheets: undefined,
        layout: [],
        suggested_material: null,
        material: null,
        tool_plan: { chosen: "", error: "no tool fits", plans: [] },
        toolpaths: null,
        workholding: null,
        gcode: [],
        flags: [],
      }),
    );
    expect(validateSetupSheet(packet)).toEqual([]);
    expect(packet.plan_id).toBeNull();
    expect(packet.tools_in_order).toEqual([]);
    expect(packet.layers_in_order).toEqual([]);
    expect(packet.runtime).toEqual({ plan: null, toolpaths_motion_seconds: null });
    expect(packet.sheets[0].stock).toBeNull();
    expect(packet.sheets[0].clamps).toEqual([]);
    expect(packet.missing_stages.map((m) => m.stage)).toEqual([
      "plan",
      "toolpaths",
      "gcode",
      "guides",
      "validation",
      "stock",
    ]);
    expect(packet.missing_stages[0].detail).toContain("no tool fits");
    expect(packet.preflight.gcode_verified).toBeNull();
    expect(packet.preflight.workholding_present).toBe(false);
    const md = renderSetupSheetMarkdown(packet);
    expect(md).toContain("UNPLANNED");
    expect(md).toContain("guides not run");
  });

  test("validateSetupSheet names a malformed packet", () => {
    expect(validateSetupSheet(null)).toEqual(["packet is not an object"]);
    expect(validateSetupSheet({ schema: "nope" }).length).toBeGreaterThan(3);
  });
});
