// V4.4 classifier parity test: the TS classifier reproduces the
// Python classifier (step_to_vcarve.py --mode full --no-toolplan)
// on the parity-suite fixtures — manifest-for-manifest and
// DXF-for-DXF (by canonical signature, mldxf_dxf.py).
//
// The reference manifests are the fresh Python outputs in
// docs-v4/parity/classify-ref/ (generated 2026-11-27, zero drift
// vs the V4.1 bench; refreshed 2026-12-02 with the B16 facing
// emission + profile-est enrichment — the refs predate B16 by
// 17 hours, so the refresh applies ONLY the B16 changes:
// FACING layers where the per-part suggested stock exceeds the
// part height, and area/min_width/bbox on PROFILE_THRU est.
// The B21/B22/B23 Python drift (drill floor_z/through/
// part_z_top, pocket min_width) is intentionally NOT in the
// refs — the TS classifier does not implement it yet, and it
// is a separate port, not this one. Re-baselined 2026-12-09
// (v426estfinish): shrink 8.0 on the machined THROUGH_CUT est,
// measured fresh — the only diff.) The reference DXF
// signatures below are mldxf_dxf.dxf_signature() of those
// reference DXFs. The full five-fixture diff lives in
// docs-v4/parity/run-classify-parity.ts (16/16 parts clean);
// this test carries the proof inside `bun test` for the two
// most covered fixtures: container P01 (multi-part: 8 holes,
// pocket, profile) and machined (single-part: 10 layers,
// counterbore, BSpline faces).
//
// Run: bun test lib/pipeline/classify.test.ts (~5 s, kernel init
// dominates; the classify itself is <1 s per part).
import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync, rmSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createKernel, type Kernel } from "../kernel/index.ts";
import { classifyStep, type PartManifest } from "./classify.ts";
import { jobDirFromPath } from "../model/job-store.ts";
import type { ResolvedConfig } from "../model/config.ts";
import { pyRound } from "../geometry/segments.ts";
import { roundTo4Exact } from "../geometry/signature.ts";

const REPO = new URL("../../", import.meta.url).pathname;
const REF = join(REPO, "docs-v4/parity/classify-ref");
const TMP = "/tmp/classify-test";

// The parity runner's default config (no material, tol 0.01,
// no min-tool, no --only): the references were generated with
// step_to_vcarve.py --mode full --no-toolplan and no material.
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

beforeAll(async () => {
  kernel = await createKernel();
});

afterAll(() => {
  kernel[Symbol.dispose]();
});

/** Parsed-JSON comparison within 1e-9 relative (the parity
 * harness's walk_tol), ignoring the source_step path. Returns
 * the list of differing paths (empty = identical). */
function jsonDiff(a: unknown, b: unknown, path: string, out: string[]): void {
  if (path === ".source_step") return;
  if (typeof a === "object" && a !== null && typeof b === "object" && b !== null) {
    if (Array.isArray(a) && Array.isArray(b)) {
      if (a.length !== b.length) out.push(`${path}: length ${a.length} vs ${b.length}`);
      a.forEach((x, i) => jsonDiff(x, b[i], `${path}[${i}]`, out));
      return;
    }
    if (!Array.isArray(a) && !Array.isArray(b)) {
      const ra = a as Record<string, unknown>;
      const rb = b as Record<string, unknown>;
      for (const k of new Set([...Object.keys(ra), ...Object.keys(rb)])) {
        // `a` is the Python ref, `b` is the TS manifest: a key
        // absent from `a` is missing in python (present only in
        // TS), a key absent from `b` is missing in TS (present
        // only in the ref). The labels were swapped here before
        // V4.24 slice 3 — "missing in TS" fired when the key was
        // absent from the ref, not from TS.
        if (!(k in ra)) out.push(`${path}.${k}: missing in python`);
        else if (!(k in rb)) out.push(`${path}.${k}: missing in TS`);
        else jsonDiff(ra[k], rb[k], `${path}.${k}`, out);
      }
      return;
    }
  }
  if (typeof a === "number" && typeof b === "number") {
    if (a === b) return;
    if (Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a))) return;
    out.push(`${path}: ${a} vs ${b}`);
    return;
  }
  if (a !== b) out.push(`${path}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
}

/** Python float repr for a rounded value: integral floats
 * print as "12.0" (not "12"), -0.0 prints as "-0.0". */
function pyFloat(v: number): string {
  if (Object.is(v, -0)) return "-0.0";
  if (Number.isInteger(v)) return `${v}.0`;
  return String(v);
}

/** Python str(tuple): ('a', 'b', 1.5, (2.0, 3.0)) — single
 * quotes, ", " separators, nested parens. The signature hashes
 * these strings, so the format must match mldxf_dxf exactly. */
function pyTuple(items: unknown[]): string {
  const inner = items
    .map((v) => {
      if (typeof v === "string") return `'${v}'`;
      if (typeof v === "number") return pyFloat(v);
      if (Array.isArray(v)) return pyTuple(v);
      return String(v);
    })
    .join(", ");
  return `(${inner}${items.length === 1 ? "," : ""})`;
}

/** Canonical DXF signature (mldxf_dxf.dxf_signature, signature
 * version 2 for bulged LWPOLYLINEs — v426sigbulge): sha256 of
 * the sorted modelspace entities (layer, type, geometry rounded
 * to 4 decimals) plus the sorted layer names, the two joins
 * concatenated with no separator. Minimal group-code parser for
 * the four entity types the pipeline emits. Every layer in these
 * fixtures carries at least one entity, so the layer set taken
 * from the entities equals the layer table. LWPOLYLINE points
 * render np.float64-wrapped (ezdxf get_points) and an
 * effectively-nonzero bulge appends the aligned bare bulge
 * tuple, exactly as lib/geometry/signature.ts; the pinned
 * fixture DXFs carry no ENTITIES LWPOLYLINE, so their
 * signatures are unchanged. */
function dxfSignature(text: string): string {
  const lines = text.split(/\r?\n/);
  const pairs: [number, string][] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number.parseInt(lines[i]!.trim(), 10);
    if (!Number.isNaN(code)) pairs.push([code, lines[i + 1]!]);
  }
  const ents: string[] = [];
  // Layer names come from the LAYER table (the writer always
  // adds the implicit "0" and "Defpoints", as ezdxf does — the
  // signature hashes the table, not the entities' layers).
  const layers = new Set<string>();
  let cur: { type: string; g: Map<number, string[]>; pairs: [number, string][] } | null = null;
  let inLayerEntry = false;
  const flush = () => {
    if (!cur) return;
    const g = cur.g;
    const get = (c: number): string | undefined => g.get(c)?.[0];
    const layer = get(8) ?? "0";
    const r4 = (v: string | undefined): number => pyRound(Number(v ?? 0), 4);
    if (cur.type === "LINE") {
      ents.push(pyTuple([layer, "LINE", r4(get(10)), r4(get(20)), r4(get(11)), r4(get(21))]));
    } else if (cur.type === "CIRCLE") {
      ents.push(pyTuple([layer, "CIRCLE", r4(get(10)), r4(get(20)), r4(get(40))]));
    } else if (cur.type === "ARC") {
      ents.push(pyTuple([layer, "ARC", r4(get(10)), r4(get(20)), r4(get(40)), r4(get(50)), r4(get(51))]));
    } else if (cur.type === "LWPOLYLINE") {
      // Per-vertex walk (code 42 aligns to its vertex; the
      // code->values map alone would lose sparse alignment).
      const pts: [string, string][] = [];
      const bulges: number[] = [];
      let px: string | null = null;
      let pendingBulge: number | null = null;
      for (const [c, v] of cur.pairs) {
        if (c === 10) px = v;
        else if (c === 20 && px !== null) {
          pts.push([px, v]);
          bulges.push(pendingBulge ?? 0);
          px = null;
          pendingBulge = null;
        } else if (c === 42) {
          if (px !== null) pendingBulge = Number(v);
          else if (pts.length > 0) bulges[pts.length - 1] = Number(v);
        }
      }
      const points = pts.map(
        ([x, y]) => `(np.float64(${pyFloat(r4(x))}), np.float64(${pyFloat(r4(y))}))`,
      );
      const inner =
        points.length === 0 ? "()" : points.length === 1 ? `(${points[0]},)` : `(${points.join(", ")})`;
      const eff = bulges.map((b) => {
        if (!Number.isFinite(b)) return 0;
        // Bulge rounding is the signature's exact rule, not
        // the classifier's pyRound (they differ on near-ties).
        const r = roundTo4Exact(b);
        return r === 0 ? 0 : r;
      });
      if (!eff.some((b) => b !== 0)) {
        ents.push(`('${layer}', 'LWPOLYLINE', ${inner})`);
      } else {
        const bulgeStr = eff.map((b) => pyFloat(b)).join(", ");
        const bulgeInner = eff.length === 1 ? `(${bulgeStr},)` : `(${bulgeStr})`;
        ents.push(`('${layer}', 'LWPOLYLINE', ${inner}, ${bulgeInner})`);
      }
    }
    cur = null;
  };
  for (const [code, val] of pairs) {
    if (code === 0) {
      flush();
      inLayerEntry = val === "LAYER";
      if (val === "LINE" || val === "CIRCLE" || val === "ARC" || val === "LWPOLYLINE") {
        cur = { type: val, g: new Map(), pairs: [] };
      }
      continue;
    }
    if (code === 2 && inLayerEntry) {
      layers.add(val);
      inLayerEntry = false;
    }
    if (cur) {
      const arr = cur.g.get(code) ?? [];
      arr.push(val);
      cur.g.set(code, arr);
      cur.pairs.push([code, val]);
    }
  }
  flush();
  const payload = `${ents.sort().join("\n")}${[...layers].sort().join("\n")}`;
  return createHash("sha256").update(payload).digest("hex");
}

async function classifyFixture(fixture: string, part: string, stepPath: string) {
  const jobDir = join(TMP, fixture, part);
  rmSync(jobDir, { recursive: true, force: true });
  mkdirSync(jobDir, { recursive: true });
  const result = await classifyStep(kernel, stepPath, CONFIG, jobDirFromPath(jobDir));
  // The part dir is named by the part id (the STEP stem for a
  // single solid, P01_P01-style for multi-solid); the manifest
  // itself carries no name field.
  const partDir = join(jobDir, "parts", part);
  return {
    manifest: result.parts[0]!,
    dxfText: readFileSync(join(partDir, `${part}.dxf`), "utf8"),
    report: readFileSync(join(partDir, "report.md"), "utf8"),
  };
}

describe("classifier parity vs Python (V4.4)", () => {
  test.each([
    {
      fixture: "container",
      part: "P01_P01",
      step: join(REPO, "docs-v4/bench/runs/jobs/container/parts/P01_P01.step"),
      dxfSig: "6851c7aa38161535d3257264db3d8c8027391b275b7854dffb34249806cbd42f",
      layers: ["DRILL_D5.00_THRU", "POCKET_D6.00", "PROFILE_THRU"],
    },
    {
      fixture: "container",
      part: "P02_P02",
      step: join(REPO, "docs-v4/bench/runs/jobs/container/parts/P02_P02.step"),
      dxfSig: "e3a7493a11983aca65d5d87d5ec8534d632481915f0640d84957e6bf592fda23",
      layers: ["POCKET_D5.00", "PROFILE_THRU"],
    },
    {
      fixture: "machined",
      part: "machined",
      step: join(REPO, "test/machined.step"),
      dxfSig: "e101cf0ca889524a76b175c9b244402696eb13d0e8b54156ecfbed51f0bbfe97",
      layers: [
        "FACING",
        "DRILL_D12.00_D3.00",
        "DRILL_D5.00_THRU",
        "DRILL_D6.00_THRU",
        "DRILL_D8.00_D5.00",
        "POCKET_D3.00",
        "POCKET_D5.00",
        "POCKET_D9.00_START5.00",
        "PROFILE_THRU",
        "THROUGH_CUT",
      ],
    },
  ])(
    "$fixture/$part matches the Python classifier",
    async ({ fixture, part, step, dxfSig, layers }) => {
      const { manifest, dxfText, report } = await classifyFixture(fixture, part, step);
      const ref = JSON.parse(
        readFileSync(join(REF, fixture, part, "manifest.json"), "utf8"),
      ) as PartManifest;
      const diffs: string[] = [];
      jsonDiff(ref, manifest, "", diffs);
      expect(diffs).toEqual([]);
      expect(manifest.layers.map((l) => l.layer)).toEqual([...layers]);
      expect(dxfSignature(dxfText)).toBe(dxfSig);
      expect(report).toBe(readFileSync(join(REF, fixture, part, "report.md"), "utf8"));
    },
  );
});

describe("jsonDiff labels (V4.24 slice 3)", () => {
  test("a key present only in TS is missing in python, not in TS", () => {
    const diffs: string[] = [];
    // jsonDiff(ref, manifest): `a` is the Python ref, `b` is
    // the TS manifest. A key in the manifest but not the ref
    // is missing from the ref — the old label said the
    // opposite ("missing in TS").
    jsonDiff({}, { corner_angles_deg: [90, 90, 90, 90] }, "", diffs);
    expect(diffs).toEqual([".corner_angles_deg: missing in python"]);
  });

  test("a key present only in the ref is missing in TS", () => {
    const diffs: string[] = [];
    jsonDiff({ island_count: 2 }, {}, "", diffs);
    expect(diffs).toEqual([".island_count: missing in TS"]);
  });

  test("identical objects produce no diffs", () => {
    const diffs: string[] = [];
    jsonDiff({ a: 1, b: [1, 2] }, { a: 1, b: [1, 2] }, "", diffs);
    expect(diffs).toEqual([]);
  });
});

describe("corpus-b2: ColletWrench profile from the silhouette union (V4.25)", () => {
  // V3 corpus-b2 (eac547d): the profile was the largest outer wire
  // among ALL planar Z faces — a single face. ColletWrench's
  // largest face is the Z 6.00 handle face (1359.5 mm2); the head
  // lives on the Z 18 top halves + the Z -12 bottom face, so the
  // emitted PROFILE_THRU came out 21.29 mm short (bbox y
  // -89.04..-15.23 vs stock -89.04..+6.06) with a VERTICAL WALLS
  // EXTEND flag. The fix takes the profile from the silhouette —
  // the union of all planar-Z outer wires fused at Z=0
  // (silhouette_outer_wire). V3 post-fix: PROFILE_THRU
  // (-18.50,-89.04)..(18.50,6.06), area 2070.829 mm2, no wall
  // flag, profile source names the silhouette.
  //
  // NOTE (scope): V3's fourth check (the D12.00 pocket outline
  // lies on/inside the profile) is NOT ported here — V4's D12
  // pocket on this part is a pre-existing pocket-floor
  // divergence, independent of the fuse (V4 picks the two Z 6.00
  // sliver faces as the D12 floors where V3 picks the 178.2 mm2
  // loop face, and the V4.17 wall expansion sweeps their 16deg
  // arcs the long way round, so the emitted pocket reaches
  // x +/-20.50 against the +/-18.50 profile even with the fuse;
  // measured first-hand on the base, see the battery log §4).
  // It is a follow-up for a pocket-classification slice, not
  // this one.
  // (5 s default: the ColletWrench classify alone measures
  // 4.6–5.1 s — the 102-face solid is the slowest classify in
  // this file — so this test carries an explicit timeout like
  // the long tests in sim_seek.test.ts.)
  test("PROFILE_THRU is the fused silhouette, not the largest single face", async () => {
    const { manifest, report } = await classifyFixture(
      "colletwrench",
      "ColletWrench",
      join(REPO, "test/external/ColletWrench.step"),
    );
    const prof = manifest.layers.find((l) => l.layer === "PROFILE_THRU");
    expect(prof).toBeDefined();
    const [px0, py0, px1, py1] = prof!.est.bbox_mm!;
    const s = manifest.stock;
    // The fused silhouette covers the whole stock bbox (the
    // 21.29 mm shortfall is gone).
    expect(px0).toBeLessThanOrEqual(s.x_min + 0.05);
    expect(py0).toBeLessThanOrEqual(s.y_min + 0.05);
    expect(px1).toBeGreaterThanOrEqual(s.x_max - 0.05);
    expect(py1).toBeGreaterThanOrEqual(s.y_max - 0.05);
    // The silhouette's shape, not just its bbox: V3 post-fix
    // area 2070.829 mm2 (vs 1359.519 for the Z 6.00 handle face).
    expect(prof!.est.area_mm2).toBeCloseTo(2070.829, 0);
    // No wall flag, and the profile source names the silhouette
    // (guards against a silent fallback to the largest-face path).
    expect(report).not.toContain("VERTICAL WALLS EXTEND");
    expect(report).toContain("silhouette (union of all planar Z faces)");
    expect(report).not.toContain("profile taken from Z ");
  }, 20_000);

  test("the 1.34 mm2 wall-connected slab is pinned as a known residual (B2 residual)", async () => {
    // V4.25 B2 residual (V4_BACKLOG.md line 1397): the fused
    // silhouette union has 2 faces — the main 1988.265 mm2 face
    // plus a 1.344 mm2 slab at (0, -9.209), solid z 0..~4.9,
    // bounded by slanted vertical walls + a cylinder + a torus
    // fillet, so no planar-Z outer wire covers its XY and the
    // emitted PROFILE_THRU (2070.829 mm2) misses it — a profile
    // cut leaves the ~5 mm tall rib standing. The slab is
    // inherent to the planar-Z-union method (the fuse does what
    // corpus-b2 specified); capturing it needs a section-based
    // full-silhouette union, filed as a follow-up, not built
    // here. What this slice pins is the exact value: the flag
    // must carry the leftover area exactly (1.344), not rounded
    // to the integer ("1"), so a future silhouette change trips
    // this pin instead of silently moving the residual.
    // Measured first-hand on the base tree, see the battery log
    // §0 (hidden_files/battery_v424corpus-b2residual_2026-12-08.log).
    const { manifest, report } = await classifyFixture(
      "colletwrench",
      "ColletWrench",
      join(REPO, "test/external/ColletWrench.step"),
    );
    const prof = manifest.layers.find((l) => l.layer === "PROFILE_THRU");
    expect(prof).toBeDefined();
    expect(prof!.est.area_mm2).toBeCloseTo(2070.829, 0);
    expect(report).toContain("SILHOUETTE UNION HAS 2 DISJOINT REGIONS");
    expect(report).toContain("other areas 1.344 mm2");
    expect(report).toContain("profile takes the largest");
  }, 20_000);
});

describe("local canonical signature — LWPOLYLINE bulges (v426sigbulge)", () => {
  // The test-local signature above is the third implementation
  // of the canonical form; it must implement signature
  // version 2 too (np.float64-wrapped coordinates, aligned
  // bare bulge tuple when some bulge is effectively nonzero),
  // or a classifier DXF that ever gains a bulged polyline
  // would sign differently here than in the library. The
  // pinned fixture signatures carry no ENTITIES LWPOLYLINE,
  // so they stand unchanged.
  const SQ: [number, number][] = [[0, 0], [20, 0], [20, 20], [0, 20]];
  const lwplB = (bulges: (number | null)[] = []): string =>
    `  0\nLWPOLYLINE\n  8\nL\n 90\n${SQ.length}\n 70\n1\n` +
    SQ.map(([x, y], i) => ` 10\n${x}\n 20\n${y}\n` + (bulges[i] != null ? ` 42\n${bulges[i]}\n` : "")).join("");
  const dxfSigOf = (...ents: string[]): string =>
    "  0\nSECTION\n  2\nTABLES\n  0\nTABLE\n  2\nLAYER\n" +
    "  0\nLAYER\n  2\n0\n  0\nLAYER\n  2\nDefpoints\n  0\nLAYER\n  2\nL\n" +
    `  0\nENDTAB\n  0\nENDSEC\n  0\nSECTION\n  2\nENTITIES\n${ents.join("")}  0\nENDSEC\n  0\nEOF\n`;

  test("bulged polyline signs as version 2, chorded twin as version 1", () => {
    expect(dxfSignature(dxfSigOf(lwplB()))).toBe(
      "dc6d029fd13e03f06b4adc1a287f201d704658df5bccc916975a362263608683",
    );
    expect(dxfSignature(dxfSigOf(lwplB([0.5])))).toBe(
      "0e1041996362c02f5ee2291c3b16049380df108fc4bd4ebd22b9cad3afc2b63c",
    );
    expect(dxfSignature(dxfSigOf(lwplB([NaN])))).toBe(
      "dc6d029fd13e03f06b4adc1a287f201d704658df5bccc916975a362263608683",
    );
  });
});

describe("canonical signature corners (v426classifylocal)", () => {
  // sigbulge §4 residual 3: this file's test-local signature
  // helper was a third implementation of the canonical form.
  // Measured against lib/geometry/signature.ts and the
  // independent checker (scripts/dxf-check.ts), which agree
  // with each other on every input below:
  //  (1) pyRound near-tie: AGREE — pyRound (21-digit
  //      pyFormatFixed) matches exact-binary roundTo4Exact on
  //      104.15195 and on ~440k differential values (random
  //      near-ties + constructed k/20000 ties, magnitudes
  //      1e-3..1e15); the 17-digit disagreement signature.ts
  //      records does not reproduce with the current
  //      pyFormatFixed. Pinned as agreement below.
  //  (2) ENTITIES scoping: DIVERGE — the local parser counted
  //      LINE/LWPOLYLINE outside ENTITIES (e.g. BLOCKS, where
  //      ezdxf-written corpus DXFs carry geometry: local !=
  //      lib/checker on 143 of 152 corpus DXFs, lib ==
  //      checker on all 152). writeDxf's BLOCKS carries no
  //      geometry, so classify-generated DXFs never tripped
  //      it; the classifier does emit ENTITIES LWPOLYLINE
  //      (poly segments, classify.ts segmentsToDxfEntities),
  //      just not on the pinned fixtures.
  //  (3) exponent formatting: DIVERGE — the local pyFloat
  //      used JS String(): 1e16 printed fixed with ".0"
  //      (Python: "1e+16") and 1e21 printed "1e+21.0".
  // Two more divergences measured in the same census:
  // unknown ENTITIES types were dropped locally (canonical
  // form records (layer, type)) and layer names were not
  // quote-escaped. The pins below are the canonical
  // (lib == checker) hashes; they were RED against the local
  // helper and stand as the acceptance for signing with the
  // library signer instead (the checker remains the
  // independent implementation; see M2).
  const HEAD =
    "  0\nSECTION\n  2\nTABLES\n  0\nTABLE\n  2\nLAYER\n" +
    "  0\nLAYER\n  2\n0\n  0\nLAYER\n  2\nDefpoints\n  0\nLAYER\n  2\nL\n" +
    "  0\nENDTAB\n  0\nENDSEC\n";
  const line = (x: string): string =>
    `  0\nLINE\n  8\nL\n 10\n${x}\n 20\n0\n 11\n1\n 21\n1\n`;
  const lwpl = (bulge?: string): string =>
    "  0\nLWPOLYLINE\n  8\nL\n 90\n2\n 70\n0\n 10\n0\n 20\n0\n" +
    (bulge ? ` 42\n${bulge}\n` : "") +
    " 10\n20\n 20\n0\n";
  const ent = (body: string): string =>
    HEAD + "  0\nSECTION\n  2\nENTITIES\n" + body + "  0\nENDSEC\n  0\nEOF\n";
  const blocks = (body: string): string =>
    HEAD +
    "  0\nSECTION\n  2\nBLOCKS\n" +
    body +
    "  0\nENDSEC\n  0\nSECTION\n  2\nENTITIES\n" +
    line("5") +
    "  0\nENDSEC\n  0\nEOF\n";

  test("(1) near-tie rounding agrees with the exact-binary rule", () => {
    expect(dxfSignature(ent(line("104.15195")))).toBe(
      "d0cd74ddce8d3a6a42daee2ef70053abdc32d8139df65fd6234cb00a718875e6",
    );
  });

  test("(2) BLOCKS geometry is not signed — ENTITIES only", () => {
    // Both sign as the lone ENTITIES line on layer L.
    const lone = "958947b085124005b394ee04a387c631829b6fc548c1cce54c7cfaaf7e47a66f";
    expect(dxfSignature(blocks(lwpl()))).toBe(lone);
    expect(dxfSignature(blocks(line("7")))).toBe(lone);
  });

  test("(3) exponent formatting is Python's, not JS-shortest", () => {
    expect(dxfSignature(ent(line("10000000000000000")))).toBe(
      "020067b2ba2d55f6f46ea0f1eaf6b26c97d0d73f13213fcefa346ae5fe62e384",
    );
    expect(dxfSignature(ent(line("1e21")))).toBe(
      "d80378b1ff78190f694eeb9933a1150a7b5d1619f106f1038f68877c16b8bc6d",
    );
    expect(dxfSignature(ent(lwpl("10000000000000000")))).toBe(
      "ea07d0fcd7979266cf146a1d496d450b59ebdaec176ccc6f155377ffe0b60184",
    );
  });

  test("unknown ENTITIES types sign as (layer, type); layer quotes escape", () => {
    expect(dxfSignature(ent("  0\nSPLINE\n  8\nL\n 70\n8\n" + line("5")))).toBe(
      "6016ca428454564d1dfb2428aa2c22bd5f3c93e23e52a3307ea77407ef5425f9",
    );
    expect(dxfSignature(ent(line("5")).replaceAll("\nL\n", "\nO'Brien\n"))).toBe(
      "ba604ed9225a394ecc3c096bfeb1dd6baaa47bc87c191bc8f08626a4c53db36c",
    );
  });
});
