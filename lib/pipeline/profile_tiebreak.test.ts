// Profile-face tie-break tolerance — decision pin (UNFILED
// V4.9/V4.10 cleanup, closed 2026-12-08; docs-v4/orient-port.md
// "Follow-ups").
//
// The old profile pick was an exact-FP first-max on the
// top/bottom outer-wire sampled area, decided by ~1 ULP of
// noise: machined top-bottom = +1.82e-12 on the original STEP
// (top wins), bottom wins on the Python-exported STEP;
// eight_parts P03 flips the same way between the original, the
// bench/Python part, and a TS export round-trip. The corpus-b2
// silhouette fuse (classify.ts silhouetteOuterWire) replaced
// the pick on the normal path: the fused wire is one wire, its
// direction does not depend on which end face's area was
// larger by 1 ULP. Measured 2026-12-08 over 67 solids (bench
// parts, test fixtures, Python-exported refs): the fuse
// succeeds on every solid with planar Z faces (64/64; the
// other 3 have no planar Z face and never reach the pick), so
// the largest-face first-max survives ONLY as the fuse-failure
// fallback. There it deliberately keeps plain first-max —
// matching Python's max() on the same input — because no
// tie-break rule reproduces Python's noise-driven pick
// (prefer-lower breaks machined, prefer-first breaks
// eight_parts P03; classify.ts fallback comment). A relative
// tolerance would make the fallback deterministic but break
// Python parity on exactly the parts it fires for, and the
// fallback fires on no measurable input. Decision: no
// tolerance; this test pins both halves so a future change to
// either is deliberate, not silent drift:
//
// 1. Normal path (fuse): PROFILE_THRU direction is CCW on the
//    three near-tie parts regardless of which end face wins
//    the 1-ULP area comparison.
// 2. Forced fuse failure (kernel wrapper whose fuseFaces
//    throws): the fallback reproduces Python's max() pick on
//    the same input — machined top (CCW), eight_parts P03
//    bench part bottom (CW), kookabus P03 Z 6.00 face (CW,
//    named in the flag).
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { readFileSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { createKernelTeardown } from "./kernel_teardown.ts";
import { classifyStep } from "./classify.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import type { ResolvedConfig } from "../model/config.ts";

const REPO = new URL("../../", import.meta.url).pathname;
const TMP = join(tmpdir(), "profile-tiebreak-test");

// The parity runner's default config (same as classify.test.ts).
const CONFIG: ResolvedConfig = {
  clamp_margin_mm: 15,
  material: null,
  grain_direction: null,
  cut_direction: null,
  min_tool_mm: 0,
  only: null,
  orientation_penalties: {
    flip: 0,
    hole_not_from_top: 0,
    no_plan: 0,
    pocket_not_from_top: 0,
    post_cnc_3d: 0,
    post_decision_needed: 0,
    post_drill_press: 0,
    post_hand_router: 0,
    post_router_table: 0,
  },
  orientation_tie_minutes: 0,
  pin_clearance_mm: 3,
  pin_diameter_mm: 6,
  tol_mm: 0.01,
  toolplan: {
    feed_mm_s: null,
    finish_allowance_mm: 0,
    finish_corners: false,
    max_corner_radius_mm: null,
    max_plans: 3,
    plunge_mm_s: null,
    spindle_rpm: 18000,
    standard_endmills_in: [],
    standard_endmills_mm: [],
  },
  web_min_mm: 5,
  z_zero: "top",
  z_zero_source: "default",
  max_drill_mm: 20.0,
  post_method_overrides: {},
};

let kernel: Kernel;
// Leg-timeout-safe teardown (v426dispose16suites): a
// timed-out leg keeps a live kernel until it settles;
// normal teardown still disposes synchronously.
const teardown = createKernelTeardown();
let noFuseKernel: Kernel;

// Explicit 60_000 hook timeout (v426hooktimeoutcensus):
// createKernel first call 7.8-8.0 s under parallel load vs
// bun's 5 s default; record in kernel_hook_timeout_pin.test.ts.
beforeAll(async () => {
  kernel = await createKernel();
  // The kernel is a plain object of closures over the raw
  // module, so a spread wrapper forcing fuse failure exercises
  // classifySolid's fallback branch exactly as a real fuse
  // failure would (silhouetteOuterWire catches and returns
  // null).
  noFuseKernel = {
    ...kernel,
    fuseFaces: () => {
      throw new Error("forced fuse failure (profile tie-break pin)");
    },
  };
}, 60_000);

afterAll(() => {
  teardown.dispose(kernel);
});

interface Ent {
  type: string;
  // Traversal endpoints in DXF-canonical direction (LINE:
  // 10/20 -> 11/21; ARC: angle 50 -> 51, CCW about 10/20 r40).
  start: [number, number];
  end: [number, number];
  sample: (reverse: boolean) => [number, number][];
}

/** PROFILE_THRU entities from a part DXF (minimal group-code
 * parse, LINE + ARC — the near-tie parts' profiles). */
function profileEntities(dxfText: string): Ent[] {
  const lines = dxfText.split(/\r?\n/);
  const ents: Ent[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = lines[i]!.trim();
    const val = lines[i + 1]!.trim();
    if (code !== "0" || (val !== "LINE" && val !== "ARC")) continue;
    const g = new Map<string, string>();
    let j = i + 2;
    for (; j + 1 < lines.length; j += 2) {
      const c = lines[j]!.trim();
      if (c === "0") break;
      if (!g.has(c)) g.set(c, lines[j + 1]!.trim());
    }
    i = j - 2;
    if (g.get("8") !== "PROFILE_THRU") continue;
    const num = (c: string) => Number(g.get(c) ?? 0);
    if (val === "LINE") {
      const start: [number, number] = [num("10"), num("20")];
      const end: [number, number] = [num("11"), num("21")];
      ents.push({ type: val, start, end, sample: (rev) => (rev ? [end, start] : [start, end]) });
    } else {
      const [cx, cy, r] = [num("10"), num("20"), num("40")];
      let a0 = (num("50") * Math.PI) / 180;
      let a1 = (num("51") * Math.PI) / 180;
      if (a1 <= a0) a1 += 2 * Math.PI;
      const pt = (a: number): [number, number] => [cx + r * Math.cos(a), cy + r * Math.sin(a)];
      ents.push({
        type: val,
        start: pt(a0),
        end: pt(a1),
        sample: (rev) => {
          const pts: [number, number][] = [];
          for (let k = 0; k <= 8; k++) pts.push(pt(a0 + ((a1 - a0) * k) / 8));
          return rev ? pts.reverse() : pts;
        },
      });
    }
  }
  return ents;
}

/** Signed area of the PROFILE_THRU loop: chain entities by
 * endpoint (emission order is segment order, but an ARC's
 * DXF-canonical direction can run against the traversal), then
 * shoelace. Positive = CCW. */
function profileSignedArea(dxfText: string): number {
  const ents = profileEntities(dxfText);
  expect(ents.length).toBeGreaterThan(0);
  const used = new Array<boolean>(ents.length).fill(false);
  const loop: [number, number][] = [...ents[0]!.sample(false)];
  used[0] = true;
  for (let n = 1; n < ents.length; n++) {
    const tail = loop[loop.length - 1]!;
    let found = -1;
    let reverse = false;
    for (let i = 0; i < ents.length; i++) {
      if (used[i]) continue;
      const e = ents[i]!;
      if (Math.hypot(e.start[0] - tail[0], e.start[1] - tail[1]) < 1e-6) {
        found = i;
        reverse = false;
        break;
      }
      if (Math.hypot(e.end[0] - tail[0], e.end[1] - tail[1]) < 1e-6) {
        found = i;
        reverse = true;
        break;
      }
    }
    expect(found).toBeGreaterThanOrEqual(0);
    used[found] = true;
    loop.push(...ents[found]!.sample(reverse).slice(1));
  }
  let a2 = 0;
  for (let i = 0; i < loop.length; i++) {
    const [x1, y1] = loop[i]!;
    const [x2, y2] = loop[(i + 1) % loop.length]!;
    a2 += x1 * y2 - x2 * y1;
  }
  return a2 / 2;
}

async function classifyPart(
  label: string,
  stepRel: string,
  part: string,
  k: Kernel,
): Promise<{ dxfText: string; flags: string[] }> {
  const jobDir = join(TMP, label);
  rmSync(jobDir, { recursive: true, force: true });
  mkdirSync(jobDir, { recursive: true });
  const result = await teardown.track(classifyStep(k, join(REPO, stepRel), CONFIG, jobDirFromPath(jobDir)));
  return {
    dxfText: readFileSync(join(jobDir, "parts", part, `${part}.dxf`), "utf8"),
    flags: result.parts[0]!.flags,
  };
}

// The three near-tie parts: top/bottom (or Z 6/Z 9) outer-wire
// sampled areas within ~5e-12 mm2, pick decided by noise.
const NEAR_TIE = [
  { label: "machined", step: "test/machined.step", part: "machined", area: 9543.895 },
  {
    label: "eight-p03",
    step: "docs-v4/bench/runs/jobs/eight_parts/parts/P03_P03.step",
    part: "P03_P03",
    area: 3487.847,
  },
  {
    label: "kookabus-p03",
    step: "docs-v4/bench/runs/jobs/kookabus/parts/P03_P03.step",
    part: "P03_P03",
    area: 6386.042,
  },
];

describe("profile tie-break decision pin", () => {
  test("normal path: silhouette fuse direction is CCW on every near-tie part", async () => {
    for (const c of NEAR_TIE) {
      const { dxfText } = await classifyPart(`${c.label}-fuse`, c.step, c.part, kernel);
      const signed = profileSignedArea(dxfText);
      expect(signed).toBeGreaterThan(0);
      // Magnitude within 1% of the sampled-polygon area (the
      // fused outline's true area differs from the sampled sum
      // by the arc chord error, e.g. eight P03 3500 vs 3487.8).
      expect(Math.abs(Math.abs(signed) - c.area) / c.area).toBeLessThan(0.01);
    }
  }, 60_000);

  test("forced fuse failure: fallback is plain first-max, matching Python max()", async () => {
    // machined: top wins by +1.82e-12 on the original STEP -> CCW.
    const machined = await classifyPart("machined-nofuse", NEAR_TIE[0]!.step, NEAR_TIE[0]!.part, noFuseKernel);
    expect(profileSignedArea(machined.dxfText)).toBeGreaterThan(0);
    // eight_parts P03 bench part: bottom wins by 9.1e-13 -> CW.
    // A prefer-first/top tolerance would flip this to CCW and
    // break the Python parity the fallback exists to keep.
    const eight = await classifyPart("eight-p03-nofuse", NEAR_TIE[1]!.step, NEAR_TIE[1]!.part, noFuseKernel);
    expect(profileSignedArea(eight.dxfText)).toBeLessThan(0);
    // kookabus P03: Z 6.00 face wins -> CW, and the flag names it.
    const kooka = await classifyPart("kookabus-p03-nofuse", NEAR_TIE[2]!.step, NEAR_TIE[2]!.part, noFuseKernel);
    expect(profileSignedArea(kooka.dxfText)).toBeLessThan(0);
    expect(kooka.flags.join("\n")).toContain("profile taken from Z 6.00 face");
  }, 60_000);
});
