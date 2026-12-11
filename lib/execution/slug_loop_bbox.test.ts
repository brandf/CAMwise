// Slug loop bboxes from the classifier, not inferred from
// residue (slugcensus §4.1, v426slugbbox).
//
// The census (slug_census.test.ts) measured slug residue
// components and inferred loop dims as slug bbox + 2*dia
// contour band; loaded layers carry no loop geometry in
// job.json, so exact dims needed the DXF-side read. This
// record pins that read: for every census slug, the actual
// THROUGH_CUT loop bbox (classifier-emitted DXF geometry via
// loadJobGeometry + loopPoints; est loops[].min_width_mm
// agrees with the bbox min on every row) and the tool
// diameter (prepareSim tools), measured first-hand on the
// census fresh jobs and cross-checked against the stored
// bench jobs at base b0c2e4d (same dims; eight_parts stored
// layout swaps the P04/P06 names, kookabus positions offset).
// Battery v426slugbbox §0 carries the probe output.
//
// Findings vs the inferred dims:
// - eight P01: inferred 30.0 sq == true 30x30 circle. Exact.
// - kookabus P02 loop1: inferred ~4.0x4.8 == true
//   4.049x4.792. Exact. (Loops 0/3 of the layer leave no
//   full-height residue; loop2's two components counted 0.)
// - eight P06 + machined: WRONG mechanism. Not one slug per
//   component in its own ~15.5 mm loop (machined was filed
//   as drilled/bored holes) — each is ONE rectangular slot
//   loop, 40x8 / 26x8, min width 8 between dia and 2*dia,
//   and the four components are its corner caps. A carve-out
//   (leave the separated slug on its tabs) does not apply to
//   corner caps; clearing is a centreline/corner pass, not
//   a plunge at a slug centre.
// - kookabus P03: true bbox 22.4x4.6, not inferred
//   22.5x2.7 — the loop is a channel (bottom bar 2.6 tall,
//   0.4 stem/top bar; layer est min_width 0.4 is the
//   narrowest-gap fold). The slug-bearing bar width 2.6
//   matches the inferred 2.7; the bbox min 4.6 does not
//   describe the slug.
//
// Width-class adjudication (census §3 hybrid: clear when
// dia >= slug width or tool >= 3 mm, carve-out otherwise):
// P06/machined flip on the dia-vs-width comparison alone
// (dia >= slug-component width, dia < true loop width),
// but the tool >= 3 mm clause keeps both in the clear
// class, and kookabus stays carve-out. No clear-vs-carve
// flip; the flip is mechanism/pricing class only. Census
// volumes and totals are unchanged.
//
// Qualification (Dec 10, 2026, v426censuscomponentrecords,
// censusrecords §4.1): slugBbox/component counts are
// census-era counted-component readings (base b0c2e4d,
// pre-excuseasym counting rule); loop bboxes and dias
// are part/tool geometry and stand. Counted volumes
// since moved under the band-bounded tab excuse
// (censusdiv fresh-measured, census_divergence.test.ts):
// eight P01 2312.40 -> 2336.397, eight P06 36.72 ->
// 41.69, kookabus P02 counted 28.44 -> 33.346, P03
// 318.69 -> 327.81; machined slug 92.82 stands but its
// validator extra is 481.89 (pocket wedges 389.07
// included — census counted==extra never held there).
// Hybrid clear/carve-out classes above are geometry
// comparisons, unaffected by the counting move.
//
// Run: bun test lib/execution/slug_loop_bbox.test.ts
import { describe, test, expect } from "bun:test";

// loop/slug/inferred are [w, h] mm. slug is the largest
// counted residue component's bbox (census §0); inferred is
// slug + 2*dia per dimension as filed/derived in the census.
const ROWS = [
  {
    slug: "eight_parts P01 window",
    layer: "P01_P01__THROUGH_CUT",
    loop: [30, 30],
    dia: 6.35,
    slugBbox: [17.3, 17.3],
    inferred: [30, 30],
    components: 1,
    kind: "separated",
    hybrid: "clear",
  },
  {
    slug: "eight_parts P06 slot corners",
    layer: "P06_P06__THROUGH_CUT",
    loop: [40, 8],
    dia: 6.35,
    slugBbox: [3.2, 3.2], // second pair 2.4x3.1
    inferred: [15.9, 15.9],
    components: 4,
    kind: "corner-caps",
    hybrid: "clear",
  },
  {
    slug: "machined window corners",
    layer: "THROUGH_CUT",
    loop: [26, 8],
    dia: 6.35,
    slugBbox: [2.8, 2.8],
    inferred: [15.5, 15.5],
    components: 4,
    kind: "corner-caps",
    hybrid: "clear",
  },
  {
    slug: "kookabus P02 loop1",
    layer: "P02_P02__THROUGH_CUT loop1",
    loop: [4.049, 4.792],
    dia: 0.5,
    slugBbox: [1.1, 3.9], // tab-split pair, counted 28.44
    inferred: [4.0, 4.8],
    components: 3,
    kind: "separated",
    hybrid: "carve-out",
  },
  {
    slug: "kookabus P03 channel bar",
    layer: "P03_P03__THROUGH_CUT",
    loop: [22.4, 4.6],
    dia: 0.5,
    slugBbox: [21.5, 1.7],
    inferred: [22.5, 2.7],
    components: 1,
    kind: "separated",
    hybrid: "carve-out",
  },
] as const;

// Counted-zero full-height residue, for completeness:
// kookabus P02 loop2, true loop 1.754x1.438, EM0.50, two
// components 0.4x0.5 / 0.5x0.5, counted 0.00.

const minDim = (b: readonly [number, number]) => Math.min(b[0], b[1]);

describe("slug loop bbox record (slugcensus §4.1)", () => {
  test("every slug loop is wider than its tool (contour leaves residue)", () => {
    for (const r of ROWS) {
      expect(minDim(r.loop), r.slug).toBeGreaterThan(r.dia);
    }
  });

  test("hybrid clear/carve-out class from true dims: no flip", () => {
    for (const r of ROWS) {
      const cls = r.dia >= minDim(r.slugBbox) || r.dia >= 3 ? "clear" : "carve-out";
      expect(cls, r.slug).toBe(r.hybrid);
    }
    // The EM6.35 rows clear on the tool >= 3 clause alone:
    // dia < slug width (P01) or dia < loop width (P06/machined).
    expect(ROWS.filter((r) => r.hybrid === "clear").every((r) => r.dia >= 3)).toBe(true);
    expect(ROWS.filter((r) => r.hybrid === "carve-out").every((r) => r.dia < 3)).toBe(true);
  });

  test("dia-vs-width flip is P06 + machined only, mechanism not class", () => {
    const flips = ROWS.filter(
      (r) => (r.dia >= minDim(r.slugBbox)) !== (r.dia >= minDim(r.loop)),
    ).map((r) => r.slug);
    expect(flips).toEqual(["eight_parts P06 slot corners", "machined window corners"]);
    // Both are slot corner caps: dia < loop min width < 2*dia,
    // one loop behind four components.
    for (const r of ROWS.filter((x) => x.kind === "corner-caps")) {
      expect(r.dia, r.slug).toBeLessThan(minDim(r.loop));
      expect(minDim(r.loop), r.slug).toBeLessThan(2 * r.dia);
      expect(r.components, r.slug).toBe(4);
    }
    // P01's separated disc slug: loop min width > 2*dia.
    const p01 = ROWS[0];
    expect(minDim(p01.loop)).toBeGreaterThan(2 * p01.dia);
  });

  test("inferred dims exact for P01/P02, wrong for slot/channel rows", () => {
    const bySlug = new Map<string, (typeof ROWS)[number]>(ROWS.map((r) => [r.slug, r]));
    for (const name of ["eight_parts P01 window", "kookabus P02 loop1"]) {
      const r = bySlug.get(name)!;
      expect(Math.abs(r.inferred[0] - r.loop[0]), name).toBeLessThan(0.1);
      expect(Math.abs(r.inferred[1] - r.loop[1]), name).toBeLessThan(0.1);
    }
    // Machined inferred 15.5 sq vs true 26x8; P06 likewise.
    const mach = bySlug.get("machined window corners")!;
    expect(Math.abs(mach.inferred[0] - mach.loop[0])).toBeGreaterThan(10);
    expect(Math.abs(mach.inferred[1] - mach.loop[1])).toBeGreaterThan(7);
    // P03: inferred width 2.7 vs bbox min 4.6, but the
    // slug-bearing bottom bar is 2.6 tall (42.125 - 39.525).
    const p03 = bySlug.get("kookabus P03 channel bar")!;
    expect(Math.abs(minDim(p03.inferred) - minDim(p03.loop))).toBeGreaterThan(1.5);
    expect(Math.abs(2.6 - minDim(p03.inferred))).toBeLessThan(0.11);
  });
});
