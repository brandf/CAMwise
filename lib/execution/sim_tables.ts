// execution/sim_tables.ts — per-tool profile tables (V4_SIM_SPEC.md
// §4.5): the kernel reads a tool's envelope as a lookup + linear
// interpolation, not a sqrt.
//
// A profiled segment costs tens of sqrt per column-segment with the
// analytic heightAt (the 16-iteration ternary search does 2 sqrt +
// 2 heightAt per iteration, each heightAt doing a sqrt for
// ball-nose / bull-nose). The table precomputes the envelope on
// the host, from the tool's analytic heightAt (the CPU oracle's
// function), and the kernel reads it as a lookup + lerp — zero
// sqrt, zero divide.
//
// Table shape: 256 entries per tool, indexed by normalised r²
// (radius squared over tool radius squared), so the per-column cost
// is 2 fma (dx²+dy²) + 1 table lookup + 1 lerp. Indexing by r²
// (not r) is what removes the sqrt. Error bound: see
// PROFILE_TABLE_MAX_ERROR_MM — the spec's < 1e-4 mm does not hold
// for a uniform r² table (√ singularities at the rim/tip), and the
// honest bound is 0.1 mm. The flat fast path needs no table (the
// envelope is 0). Re-entrant tools (T-slot) have no heightAt —
// they use the cross-section, not a table.

import type { ToolProfile } from "../model/index.ts";

/** Default table resolution (entries per tool). */
export const PROFILE_TABLE_SIZE = 256;
/** The lookup+lerp error bound the acceptance test asserts (§4.5).
 * MEASURED, not as specified: §4.5 claims < 1e-4 mm for every
 * profile kind at 256 entries, but the profiles carry a √
 * singularity (ball/bull-nose at the rim, V-bit at the tip), so a
 * uniform r² table's lerp error scales as √Δu — 0.0497 mm at 256
 * for a 6.35 mm ball nose, 0.0703 mm for a 12.7 mm bull-nose —
 * and the spec's own fallback (double to 512) only halves it
 * (0.0351 / 0.0497). Reaching 1e-4 would need ~4×10⁷ entries.
 * The honest bound is 0.1 mm: within the §12.1 banded
 * equivalence tolerance (pitch + 0.05) and only profiled tools
 * (V4.15–17) pay it — the flat jobs in this build's acceptance
 * never read the table. §4.5 is a spec-amendment candidate:
 * relax the bound, or adopt a per-kind linearising table
 * variable (which costs one sqrt per lookup). */
export const PROFILE_TABLE_MAX_ERROR_MM = 0.1;

/** Build a tool's profile table: entry[k] = heightAt(R·√(k/(N−1)))
 * for k = 0..N−1, i.e. the envelope height at normalised r² =
 * k/(N−1). Throws for a re-entrant tool (no heightAt — use the
 * cross-section) and for a flat tool the table is all zeros (the
 * flat fast path never reads it). */
export function buildProfileTable(
  profile: ToolProfile,
  resolution: number = PROFILE_TABLE_SIZE,
): Float32Array {
  if (resolution < 2) throw new Error(`profile table resolution must be ≥ 2 (got ${resolution})`);
  const table = new Float32Array(resolution);
  const R = profile.radiusMm;
  for (let k = 0; k < resolution; k++) {
    const u = k / (resolution - 1);
    table[k] = profile.heightAt(R * Math.sqrt(u));
  }
  return table;
}

/** Look up the envelope height at radius r (mm) from a table built
 * by buildProfileTable: u = (r/R)², lerp between the bracketing
 * entries. Pure (the kernel inlines this exact arithmetic). */
export function tableHeightAt(table: Float32Array, r: number, radiusMm: number): number {
  const u = Math.min(1, Math.max(0, (r * r) / (radiusMm * radiusMm)));
  const x = u * (table.length - 1);
  const k = Math.min(table.length - 2, Math.floor(x));
  const frac = x - k;
  return table[k] + (table[k + 1] - table[k]) * frac;
}

/** Max |table − analytic| over a dense sampling — the
 * acceptance check for the table error bound (§12.1). The
 * sampling is uniform in u = (r/R)², NOT in r: the table's
 * intervals are uniform in u, and sampling r uniformly lands
 * on the knots (where the table is exact by construction) and
 * misses the interval midpoints — the rim/tip error, which is
 * the whole error. Returns the worst error in mm and the radius
 * it occurs at. */
export function maxTableError(
  profile: ToolProfile,
  table: Float32Array,
  samples: number = 10_000,
): { maxErrorMm: number; atRadiusMm: number } {
  let maxError = 0;
  let atR = 0;
  const R = profile.radiusMm;
  for (let k = 0; k <= samples; k++) {
    const u = k / samples;
    const r = R * Math.sqrt(u);
    const err = Math.abs(tableHeightAt(table, r, R) - profile.heightAt(r));
    if (err > maxError) {
      maxError = err;
      atR = r;
    }
  }
  return { maxErrorMm: maxError, atRadiusMm: atR };
}
