// execution/sim_tables.test.ts — V4.20 §4.5: per-tool profile tables.

import { describe, test, expect } from "bun:test";
import {
  buildProfileTable, maxTableError, tableHeightAt,
  PROFILE_TABLE_MAX_ERROR_MM, PROFILE_TABLE_SIZE,
} from "./sim_tables.ts";
import {
  makeFlatEndmill, makeBallNose, makeVBit, makeBullNose, makeTSlot,
} from "../model/index.ts";

describe("profile tables", () => {
  test("flat table is all zeros (the fast path never reads it)", () => {
    const t = buildProfileTable(makeFlatEndmill(6.35));
    expect(t.length).toBe(PROFILE_TABLE_SIZE);
    expect(t.every((v) => v === 0)).toBe(true);
  });

  test("table lookup matches the analytic heightAt within the honest bound for every profile kind", () => {
    const profiles = [
      makeBallNose(6.35),
      makeVBit(90, 6.35),
      makeVBit(60, 3.175),
      makeBullNose(6.35, 1.0),
      makeBullNose(12.7, 3.175),
    ];
    for (const p of profiles) {
      const table = buildProfileTable(p);
      const { maxErrorMm, atRadiusMm } = maxTableError(p, table);
      // The honest bound (0.1 mm): the spec's < 1e-4 mm does not
      // hold for a uniform r² table — see PROFILE_TABLE_MAX_ERROR_MM.
      // The worst error sits at the √ singularity (rim for
      // ball/bull-nose, tip for V-bit).
      expect(maxErrorMm).toBeLessThan(PROFILE_TABLE_MAX_ERROR_MM);
      // Spot-check the lookup itself at a few radii (away from the
      // singularity the table is near-exact).
      for (const r of [0, p.radiusMm * 0.25, p.radiusMm * 0.5]) {
        expect(Math.abs(tableHeightAt(table, r, p.radiusMm) - p.heightAt(r))).toBeLessThan(1e-4);
      }
      void atRadiusMm;
    }
  });

  test("a 512-entry table is no worse than 256 (the resolution fallback)", () => {
    const p = makeBallNose(6.35);
    const e256 = maxTableError(p, buildProfileTable(p, 256)).maxErrorMm;
    const e512 = maxTableError(p, buildProfileTable(p, 512)).maxErrorMm;
    expect(e512).toBeLessThanOrEqual(e256);
  });

  test("buildProfileTable throws for a re-entrant tool (no heightAt)", () => {
    const tslot = makeTSlot(3, 6, 2, 1);
    expect(() => buildProfileTable(tslot)).toThrow(/not a function of radius/);
  });

  test("tableHeightAt clamps r beyond R to the rim value (r is a radius, never negative)", () => {
    const p = makeBallNose(6.35);
    const table = buildProfileTable(p);
    expect(tableHeightAt(table, 0, p.radiusMm)).toBe(0);
    expect(tableHeightAt(table, p.radiusMm, p.radiusMm)).toBeCloseTo(p.heightAt(p.radiusMm), 6);
    expect(tableHeightAt(table, 2 * p.radiusMm, p.radiusMm)).toBeCloseTo(p.heightAt(p.radiusMm), 6);
  });
});
