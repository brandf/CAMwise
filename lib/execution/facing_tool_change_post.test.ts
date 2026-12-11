// v426facingtoolchange M1 RED (post half): the plan-side phantom
// is also real G-code — postJob emits a tool change for a
// zero-move facing op (currentTool check runs before the move
// loop), so the operator loads EM12.70, cuts nothing, and changes
// again. Base probe: facing(0 moves) + pocket + facing(0 moves) +
// pocket posts 4 M6 for 2 cutting ops. The fix skips the change
// emission for any zero-move op (moves are the authority, not the
// operation name) while keeping tool/spindle/feed validation, so
// a bogus stored op still refuses exactly as before.
//
// Run: bun test lib/execution/facing_tool_change_post.test.ts
import { describe, test, expect } from "bun:test";
import { postJob, PostError, type JobIn } from "./posts/common.ts";
import { getPost } from "./posts/registry.ts";

function op(operation: string, layer: string, tool: string, moves: JobIn["toolpaths"]["operations"][number]["moves"]) {
  return { operation, layer, tool_id: tool, feed_mm_s: 15, plunge_mm_s: 5, spindle_rpm: 20000, moves };
}
const CUT = [
  { t: "rapid" as const, x: 10, y: 10, z: 15 },
  { t: "feed" as const, x: 10, y: 10, z: 8 },
  { t: "feed" as const, x: 20, y: 10, z: 8 },
];

function job(operations: ReturnType<typeof op>[]): JobIn {
  return {
    job_id: "facing-tool-change",
    toolpaths: { version: 1, plan: "A", clearance_z_mm: 15, operations },
    planTools: [
      { id: "EM12.70", name: "End Mill 1/2in", toolNumber: 1, diaMm: 12.7, kind: "endmill" },
      { id: "EM3.17", name: "End Mill 1/8in", toolNumber: 2, diaMm: 3.17, kind: "endmill" },
    ],
    stockTopMm: 10,
    zZero: "top",
  };
}

function m6Count(text: string): number {
  return text.split("\n").filter((l) => /^T\d+ M6$/.test(l.trim())).length;
}

describe("post tool-change sequence skips zero-move ops (v426facingtoolchange)", () => {
  test("zero-move facing first and mid-sequence: one M6, phantom tool not used", () => {
    const out = postJob(
      job([
        op("facing", "P01__FACING", "EM12.70", []),
        op("pocket", "P01__POCKET", "EM3.17", CUT),
        op("facing", "P02__FACING", "EM12.70", []),
        op("pocket", "P01__POCKET2", "EM3.17", CUT),
      ]),
      getPost("masso-mm"),
    );
    expect(m6Count(out.text)).toBe(1);
    expect(out.text).toContain("T2 M6");
    expect(out.tools.map((t) => t.id)).toEqual(["EM3.17"]);
  });

  test("facing with moves still changes (control)", () => {
    const out = postJob(
      job([op("facing", "P01__FACING", "EM12.70", CUT), op("pocket", "P01__POCKET", "EM3.17", CUT)]),
      getPost("masso-mm"),
    );
    expect(m6Count(out.text)).toBe(2);
    expect(out.tools.map((t) => t.id)).toEqual(["EM12.70", "EM3.17"]);
  });

  test("zero-move op naming an unknown tool still refuses (validation kept)", () => {
    expect(() => postJob(job([op("facing", "P01__FACING", "EM99.99", [])]), getPost("masso-mm"))).toThrow(PostError);
  });
});
