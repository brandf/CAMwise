// execution/toolpaths_hash.test.ts — B17 verified-gate: the toolpaths
// fingerprint + the gate decision.
//
// The fingerprint is sha256 of the toolpaths identity bytes (canonical
// JSON of the toolpaths section minus the derived motion fields). The
// gate opens only when the recorded sim carries a fingerprint equal to
// the current toolpaths' — a sim recorded before the fingerprint existed
// has none and can never gate a post open (absence is closed, not
// skipped: the validator says so, validate_job.ts).

import { describe, test, expect } from "bun:test";
import { toolpathsSha256, simGate } from "./toolpaths_hash.ts";

/** A small toolpaths section (one pocket op, four moves). */
function section(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    plan: "A",
    clearance_z_mm: 15,
    operations: [
      {
        operation: "pocket", layer: "L1", tool_id: "EM3.00",
        feed_mm_s: 10, plunge_mm_s: 5, spindle_rpm: 20000,
        pass: { kind: "rough", stepdown_index: null },
        moves: [
          { t: "rapid", x: 2, y: 10, z: 15 },
          { t: "feed", x: 2, y: 10, z: 5 },
          { t: "feed", x: 18, y: 10, z: 5 },
          { t: "rapid", x: 18, y: 10, z: 15 },
        ],
      },
    ],
    skipped: [],
    stats: { operations: 1, moves: 4, rapid: 2, feed: 2, arc: 0 },
    ...extra,
  };
}

describe("toolpathsSha256", () => {
  test("is 64 lowercase hex, deterministic for the same section", () => {
    const a = toolpathsSha256(section());
    const b = toolpathsSha256(section());
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).toBe(b);
  });

  test("is key-order insensitive (canonical JSON)", () => {
    const reordered = {
      stats: { arc: 0, feed: 2, moves: 4, operations: 1, rapid: 2 },
      skipped: [],
      operations: section().operations,
      clearance_z_mm: 15,
      plan: "A",
      version: 1,
    };
    expect(toolpathsSha256(reordered)).toBe(toolpathsSha256(section()));
  });

  test("ignores the derived motion fields (V3.14)", () => {
    const withMotion = section({
      motion_time_s: 12.3,
      motion_by_tool: { "EM3.00": 12.3 },
      motion_by_operation: { pocket: 12.3 },
    });
    expect(toolpathsSha256(withMotion)).toBe(toolpathsSha256(section()));
  });

  test("moves when a move moves (+0.001 mm — what the round-trip cannot catch)", () => {
    const tampered = section();
    const ops = tampered.operations as Record<string, unknown>[];
    const moves = (ops[0] as Record<string, unknown>).moves as Record<string, unknown>[];
    (moves[2] as Record<string, unknown>).x = 18.001;
    expect(toolpathsSha256(tampered)).not.toBe(toolpathsSha256(section()));
  });

  test("is null when the job carries no toolpaths section", () => {
    expect(toolpathsSha256(null)).toBeNull();
    expect(toolpathsSha256(undefined)).toBeNull();
    expect(toolpathsSha256("nope")).toBeNull();
  });
});

describe("simGate", () => {
  test("opens when the recorded fingerprint matches the current toolpaths", () => {
    const tp = section();
    const job = { sim: { toolpaths_sha256: toolpathsSha256(tp) }, toolpaths: tp };
    const gate = simGate(job);
    expect(gate.open).toBe(true);
    expect(gate.reason).toBeNull();
  });

  test("is closed sim_missing when no sim is recorded", () => {
    const gate = simGate({ toolpaths: section() });
    expect(gate.open).toBe(false);
    expect(gate.reason).toBe("sim_missing");
  });

  test("is closed sim_stale when the sim predates the fingerprint", () => {
    const gate = simGate({ sim: { pitch_mm: 0.05 }, toolpaths: section() });
    expect(gate.open).toBe(false);
    expect(gate.reason).toBe("sim_stale");
  });

  test("is closed sim_stale when the toolpaths changed since the sim ran", () => {
    const tp = section();
    const tampered = section();
    const ops = tampered.operations as Record<string, unknown>[];
    const moves = (ops[0] as Record<string, unknown>).moves as Record<string, unknown>[];
    (moves[2] as Record<string, unknown>).x = 18.001;
    const job = { sim: { toolpaths_sha256: toolpathsSha256(tp) }, toolpaths: tampered };
    const gate = simGate(job);
    expect(gate.open).toBe(false);
    expect(gate.reason).toBe("sim_stale");
    expect(gate.message).toContain("fingerprint");
  });

  test("is closed sim_stale when the job carries no toolpaths to match against", () => {
    const gate = simGate({ sim: { toolpaths_sha256: "0".repeat(64) } });
    expect(gate.open).toBe(false);
    expect(gate.reason).toBe("sim_stale");
  });

  test("is closed sim_failed when the sim failed stock validation (Check B), even with a matching fingerprint", () => {
    const tp = section();
    const job = {
      sim: { toolpaths_sha256: toolpathsSha256(tp) },
      toolpaths: tp,
      validation: {
        ok: false,
        verdict: "fail",
        parts: [{ part: "P02", verdict: "fail", error: "stock_extra_above" }],
      },
    };
    const gate = simGate(job);
    expect(gate.open).toBe(false);
    expect(gate.reason).toBe("sim_failed");
    expect(gate.message).toContain("fingerprint");
    expect(gate.message).toContain("stock_extra_above");
  });

  test("is closed sim_failed on a failing validation even when the sim predates the fingerprint", () => {
    const gate = simGate({
      sim: { pitch_mm: 0.05 },
      toolpaths: section(),
      validation: { ok: false, verdict: "fail", parts: [] },
    });
    expect(gate.open).toBe(false);
    expect(gate.reason).toBe("sim_failed");
  });

  test("still opens when the validation verdict is a passing one (pass / expected_extra)", () => {
    const tp = section();
    for (const verdict of ["pass", "expected_extra"]) {
      const job = {
        sim: { toolpaths_sha256: toolpathsSha256(tp) },
        toolpaths: tp,
        validation: { ok: true, verdict, parts: [] },
      };
      const gate = simGate(job);
      expect(gate.open).toBe(true);
      expect(gate.reason).toBeNull();
    }
  });
});
