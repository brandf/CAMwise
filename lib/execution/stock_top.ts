// stock_top.ts — the stock top, in one place (B16 + B7).
//
// The stock top is the BOARD top in job coords (B16, bottom-aligned
// Z): parts sit on the stock bottom (Z=0) and their tops are their
// own z_top; stock thicker than a part is faced off by that part's
// FACING layer. Every consumer — the generator (clearance_z =
// stockTop + 5), the post (machine-Z conversion + the Z-span check),
// the sim (stock box), the view (stock box + clamp boxes), the
// verifier (facing-layer tops), the validator (clearance check) —
// must use THIS number, or the pipeline disagrees with itself about
// where the board ends.
//
// THE RULE (B7): stockTop = max(explicit material thickness if
// given, tallest CUT part's z_top). A part is CUT iff it has >= 1
// layer in the CHOSEN plan (tool_plan.chosen, the generator's own
// index selection) — the plan is what actually gets cut. A part
// with zero layers (Bartop P07: z_top 276.814, no layers, no
// toolpaths) contributes nothing to the span: the tallest cut part
// (101.6) sets the board, clearance 106.6, span 106.6 < 165, and
// the G-code posts. When the plan gives no cut set (no tool_plan,
// no layers), fall back to all parts — the old behaviour — so an
// unplanned job still has a board.
//
// The SUGGESTED material never sets the board. It is the
// classifier's suggestion for the full assembly — ceil of the
// tallest part, cut or not (layout.ts suggestMaterial) — so on
// Bartop it is 277, which would refuse the job (282 > 165) through
// the back door even with P07 excluded from the max. The suggestion
// is a planning hint, not a board: the operator's board choice is
// the EXPLICIT material. (B1 added the suggested term to the
// stockTop rule; no stored toolpaths were ever generated with it —
// kookabus carries 26.8 = 21.8+5 against a 22 suggestion,
// real_container_auto 14.5 = 9.5+5 against 10, machined 19 = 14+5
// against 15, the container job 14.5 against 10, Bartop 281.814
// against 277. This module restores the generated behaviour.)
//
// The max() guard keeps an inconsistent job (explicit material
// thinner than its tallest CUT part — the planner refuses it, so a
// planned job cannot carry one) on the old behaviour instead of
// producing geometry below the stock bottom.
//
// No I/O, no DOM, no Node/Bun APIs: pure function on the job
// record, so the generator, post, sim, view, verifier, and
// validator can all import it without a cycle.

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

/** The chosen plan, by the generator's own selection: the plan at
 * index (chosen letter - 'A'), clamped — the same selection
 * lib/execution/toolpaths.ts uses when it generates. Returns null
 * when the job carries no usable plan. */
function chosenPlan(job: Record<string, unknown>): Record<string, unknown> | null {
  const tp = job.tool_plan as { chosen?: unknown; plans?: unknown } | null | undefined;
  if (!isObj(tp) || !Array.isArray(tp.plans) || tp.plans.length === 0) return null;
  const chosenLetter = typeof tp.chosen === "string" ? tp.chosen : "A";
  const idx = Math.max(0, Math.min(tp.plans.length - 1, chosenLetter.charCodeAt(0) - 65));
  const plan = tp.plans[idx];
  return isObj(plan) ? plan : null;
}

/** Tallest z_top among the CUT parts (parts with >= 1 layer in the
 * chosen plan), or null when no cut part yields a height. A plan
 * layer whose job layer names no part belongs to the single
 * implicit part (top-level z_top); a plan layer naming an unknown
 * part is skipped (the generator fails it as part_missing — this
 * function never invents a height for it). */
export function tallestCutPartZTop(job: Record<string, unknown>): number | null {
  const plan = chosenPlan(job);
  if (!plan || !Array.isArray(plan.layers) || plan.layers.length === 0) return null;
  const layerPart = new Map<string, string>();
  const jobLayers = job.layers;
  if (Array.isArray(jobLayers)) {
    for (const jl of jobLayers) {
      if (isObj(jl) && typeof jl.layer === "string" && typeof jl.part === "string") {
        layerPart.set(jl.layer, jl.part);
      }
    }
  }
  const partHeights = new Map<string, number>();
  const parts = job.parts;
  if (Array.isArray(parts)) {
    for (const p of parts) {
      if (isObj(p) && typeof p.name === "string" && isFiniteNum(p.z_top)) {
        partHeights.set(p.name, p.z_top);
      }
    }
  }
  const singleZ = isFiniteNum(job.z_top) ? (job.z_top as number) : null;
  let top: number | null = null;
  for (const pl of plan.layers) {
    if (!isObj(pl) || typeof pl.layer !== "string") continue;
    const partName = layerPart.get(pl.layer);
    const h = partName !== undefined ? (partHeights.get(partName) ?? null) : singleZ;
    if (h !== null) top = top === null ? h : Math.max(top, h);
  }
  return top;
}

/** Tallest z_top among ALL parts (top-level z_top for a single-part
 * job), or null when no part height can be determined. The fallback
 * when the chosen plan gives no cut set. */
export function tallestPartZTop(job: Record<string, unknown>): number | null {
  const parts = job.parts;
  if (Array.isArray(parts) && parts.length) {
    let top: number | null = null;
    for (const p of parts) {
      if (isObj(p) && isFiniteNum(p.z_top)) top = top === null ? p.z_top : Math.max(top, p.z_top);
    }
    if (top !== null) return top;
  }
  return isFiniteNum(job.z_top) ? (job.z_top as number) : null;
}

/** The explicitly given material's thickness, or null when the job
 * names no material (a suggestion is NOT a material — see the
 * module comment). */
export function explicitMaterialThickness(job: Record<string, unknown>): number | null {
  const mat = job.material as { thickness?: unknown } | null | undefined;
  return isFiniteNum(mat?.thickness) ? (mat.thickness as number) : null;
}

/** The stock top in job coords (B16 + B7): max(explicit material
 * thickness if given, tallest CUT part's z_top), falling back to
 * the tallest part overall when the chosen plan gives no cut set.
 * Returns null when no board height can be determined (no part
 * height and no explicit material) — the caller fails in its own
 * terms (post_no_stock_top, job_invalid, or a null-tolerant
 * validator check). */
export function stockTopMm(job: Record<string, unknown>): number | null {
  const maxZ = tallestCutPartZTop(job) ?? tallestPartZTop(job);
  const mat = explicitMaterialThickness(job);
  if (maxZ === null) return mat;
  return mat === null ? maxZ : Math.max(mat, maxZ);
}
