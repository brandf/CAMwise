// server/view3d-probe-expectations.js — expectations for the
// view3d render probe, derived from the job itself
// (v428view3dpagerefresh).
//
// The probe page used to pin the container job's numbers from
// an older era (217 moves, 8 layers, stock top 10, plan total
// 7:35.6); the job moved (1919 moves, 10 layers, B7 stock top
// 9.5, plan total 13:31.0) and 11 checks failed on stale pins
// while every observed value matched the job's own truth.
// Blindly re-pinning the new numbers would rot the same way,
// so each expectation is derived here from the job the probe
// planned — moves from the operations (cross-checked against
// stats), layers from job.layers, the stock top by the B7
// rule (lib/execution/stock_top.ts: max(explicit material,
// tallest CUT part); the suggested material never sets the
// board), the plan-total label from the chosen plan, seek
// heights from the cutting moves' own z range — and the
// expected sim backend from the WebGPU adapter's storage-
// buffer limit against the v2 pipeline minimum
// (lib/execution/dawn.ts GPU_V2_MIN_STORAGE_BUFFERS; the leg
// censuses this constant against dawn.ts so it cannot drift).
//
// Plain JS, no imports: the probe page loads it through the
// test proxy as a classic script (window.View3dProbeExpectations),
// and the leg imports it under Bun. Test-only; never shipped.
(function (root, factory) {
  var api = factory();
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  root.View3dProbeExpectations = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  // Mirror of lib/execution/dawn.ts GPU_V2_MIN_STORAGE_BUFFERS
  // (censused by server/view3d_probe_expectations.test.ts).
  var GPU_V2_MIN_STORAGE_BUFFERS = 11;

  function isObj(v) {
    return typeof v === "object" && v !== null && !Array.isArray(v);
  }
  function isNum(v) {
    return typeof v === "number" && isFinite(v);
  }

  // The chosen plan by the generator's selection (letter index,
  // clamped) — the same selection lib/execution/stock_top.ts
  // uses for the cut set.
  function chosenPlanByLetter(job) {
    var tp = job.tool_plan;
    if (!isObj(tp) || !Array.isArray(tp.plans) || tp.plans.length === 0) return null;
    var letter = typeof tp.chosen === "string" ? tp.chosen : "A";
    var idx = Math.max(0, Math.min(tp.plans.length - 1, letter.charCodeAt(0) - 65));
    return isObj(tp.plans[idx]) ? tp.plans[idx] : null;
  }

  // B7 stock top, re-derived independently of the view bundle
  // (that independence is the cross-check): tallest CUT part
  // (parts with >= 1 layer in the chosen plan), falling back to
  // the tallest part overall, max-guarded with the explicit
  // material thickness. Suggested material never sets it.
  function stockTopMm(job) {
    var layerPart = {};
    if (Array.isArray(job.layers)) {
      job.layers.forEach(function (jl) {
        if (isObj(jl) && typeof jl.layer === "string" && typeof jl.part === "string") {
          layerPart[jl.layer] = jl.part;
        }
      });
    }
    var partHeights = {};
    if (Array.isArray(job.parts)) {
      job.parts.forEach(function (p) {
        if (isObj(p) && typeof p.name === "string" && isNum(p.z_top)) {
          partHeights[p.name] = p.z_top;
        }
      });
    }
    var top = null;
    var plan = chosenPlanByLetter(job);
    if (plan && Array.isArray(plan.layers) && plan.layers.length) {
      plan.layers.forEach(function (pl) {
        if (!isObj(pl) || typeof pl.layer !== "string") return;
        var partName = layerPart[pl.layer];
        var h = partName !== undefined
          ? (partName in partHeights ? partHeights[partName] : null)
          : (isNum(job.z_top) ? job.z_top : null);
        if (h !== null) top = top === null ? h : Math.max(top, h);
      });
    }
    if (top === null) {
      Object.keys(partHeights).forEach(function (name) {
        var h = partHeights[name];
        top = top === null ? h : Math.max(top, h);
      });
      if (top === null && isNum(job.z_top)) top = job.z_top;
    }
    var mat = isObj(job.material) && isNum(job.material.thickness)
      ? job.material.thickness
      : null;
    if (top === null) return mat;
    return mat === null ? top : Math.max(mat, top);
  }

  // formatCutTime mirror (lib/execution/moves.ts): m:ss.s.
  function formatCutTime(seconds) {
    var m = Math.floor(seconds / 60);
    var s = seconds - m * 60;
    var ss = s.toFixed(1);
    if (ss.length < 4) ss = "0" + ss;
    return m + ":" + ss;
  }

  function planTotalLabel(job) {
    var tp = job.tool_plan;
    if (!isObj(tp) || !Array.isArray(tp.plans) || typeof tp.chosen !== "string") return null;
    var plan = null;
    tp.plans.forEach(function (p) {
      if (isObj(p) && p.id === tp.chosen) plan = p;
    });
    if (!plan || !isNum(plan.total_seconds) || !isNum(plan.tool_changes)) return null;
    return "plan total " + formatCutTime(plan.total_seconds) +
      " incl. " + plan.tool_changes +
      " tool change" + (plan.tool_changes === 1 ? "" : "s");
  }

  /**
   * Derive every job-dependent probe expectation.
   * adapterMaxStorageBuffers: the WebGPU adapter's
   * limits.maxStorageBuffersPerShaderStage, or null when there
   * is no adapter — the expected backend is gpu only when the
   * adapter can run the v2 pipeline at all; otherwise the
   * honest labelled CPU fallback is the correct outcome.
   */
  function deriveView3dProbeExpectations(job, adapterMaxStorageBuffers) {
    var ops = isObj(job.toolpaths) && Array.isArray(job.toolpaths.operations)
      ? job.toolpaths.operations
      : [];
    var moves = 0;
    var finalMin = null;
    var prefixMins = [];
    var runningMin = null;
    ops.forEach(function (op) {
      var opMoves = isObj(op) && Array.isArray(op.moves) ? op.moves : [];
      opMoves.forEach(function (mv) {
        moves++;
        if (isObj(mv) && mv.t !== "rapid" && isNum(mv.z)) {
          finalMin = finalMin === null ? mv.z : Math.min(finalMin, mv.z);
          runningMin = runningMin === null ? mv.z : Math.min(runningMin, mv.z);
        }
        prefixMins.push(runningMin);
      });
    });
    var stockTop = stockTopMm(job);
    if (finalMin === null) finalMin = stockTop;
    // A mid-job seek whose shown stock is provably partial from
    // the job alone: the move count nearest half the job whose
    // prefix cutting min is strictly between the final min and
    // the stock top.
    var midMove = Math.max(1, Math.floor(moves / 2));
    var midDist = Infinity;
    for (var n = 1; n < moves; n++) {
      var pm = prefixMins[n - 1];
      if (pm !== null && stockTop !== null && pm < stockTop && pm > finalMin) {
        var dist = Math.abs(n - moves / 2);
        if (dist < midDist) { midDist = dist; midMove = n; }
      }
    }
    return {
      moves: moves,
      statsMoves: isObj(job.toolpaths) && isObj(job.toolpaths.stats) &&
          isNum(job.toolpaths.stats.moves)
        ? job.toolpaths.stats.moves
        : null,
      operations: ops.length,
      layers: Array.isArray(job.layers) ? job.layers.length : 0,
      stockTopMm: stockTop,
      planTotalLabel: planTotalLabel(job),
      finalMove: moves,
      finalMinHeightMm: finalMin,
      midMove: midMove,
      scrubIndex: Math.max(0, Math.min(100, moves - 1)),
      expectedBackend: isNum(adapterMaxStorageBuffers) &&
          adapterMaxStorageBuffers >= GPU_V2_MIN_STORAGE_BUFFERS
        ? "gpu"
        : "cpu",
      gpuMinStorageBuffers: GPU_V2_MIN_STORAGE_BUFFERS,
    };
  }

  /**
   * Names of the expectation fields whose observed value does
   * not match — the hostile control: a mutated expectation (or
   * a job mutated after derivation) mismatches by name, so the
   * derivation is not tautological.
   */
  function expectationMismatches(exp, observed) {
    var names = [];
    Object.keys(exp).forEach(function (key) {
      if (Object.prototype.hasOwnProperty.call(observed, key) &&
          observed[key] !== exp[key]) {
        names.push(key);
      }
    });
    return names;
  }

  return {
    GPU_V2_MIN_STORAGE_BUFFERS: GPU_V2_MIN_STORAGE_BUFFERS,
    deriveView3dProbeExpectations: deriveView3dProbeExpectations,
    expectationMismatches: expectationMismatches,
  };
});
