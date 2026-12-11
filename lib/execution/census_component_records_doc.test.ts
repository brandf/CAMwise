// Component-level census records qualification
// (censusrecords §4.1 residual, v426censuscomponentrecords).
//
// slug_loop_bbox.test.ts counted component bboxes and
// hole_slug_core.test.ts P02 "whole extra_kerf_void
// (28.441)" are census-era readings. Each file must carry
// a dated qualification naming the current values
// (censusdiv fresh-measured, census_divergence.test.ts
// pins) while the census pins themselves stay verbatim —
// qualify, do not silently re-pin.
//
// Run: bun test lib/execution/census_component_records_doc.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (f: string) => readFileSync(join(import.meta.dir, f), "utf8");

describe("component census records carry dated qualification", () => {
  test("hole_slug_core: 28.441 qualified census-era, current P02 33.346 named", () => {
    const s = read("hole_slug_core.test.ts");
    expect(s).toContain("Qualification (Dec 10, 2026");
    expect(s).toContain("census-era");
    expect(s).toContain("33.346");
    expect(s).toContain("excuseasym");
    // Census-era reading retained verbatim, not rewritten.
    expect(s).toContain("whole P02 extra_kerf_void (28.441)");
    // Minimal-case pins unchanged in kind.
    expect(s).toContain("toBeCloseTo(137.4, 0)");
  });

  test("slug_loop_bbox: component bboxes qualified census-era, counted moves named", () => {
    const s = read("slug_loop_bbox.test.ts");
    expect(s).toContain("Qualification (Dec 10, 2026");
    expect(s).toContain("census-era");
    // Current counted values per census_divergence rows.
    for (const v of ["33.346", "41.69", "327.81", "2336.397", "481.89"]) {
      expect(s, v).toContain(v);
    }
    // Geometry pins retained verbatim.
    expect(s).toContain("loop: [4.049, 4.792]");
    expect(s).toContain("slugBbox: [1.1, 3.9]");
    expect(s).toContain("counted 28.44");
  });
});
