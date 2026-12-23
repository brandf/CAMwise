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
