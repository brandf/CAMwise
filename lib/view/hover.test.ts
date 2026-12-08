// Tests for view/hover.ts (V4.26: 3D-view hover readout).
//
// The picker is pure (ray in, hit out), so the readout's
// behaviour is pinned here without DOM; the entry wiring is
// pinned by presence (data-role + pointermove + CSS class) so
// the helper cannot land unwired — the gap being closed is the
// missing UI surface, not just the missing maths.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createHoverIndex, formatHoverReadout, pickHover } from "./hover.ts";
import type { ClampBox, FlatMove, FlatToolpaths } from "../execution/index.ts";

function move(partial: Partial<FlatMove> & Pick<FlatMove, "index" | "opIndex" | "start" | "end">): FlatMove {
  return {
    t: "feed",
    center: null,
    radius: null,
    cw: null,
    sweep: null,
    lengthMm: 10,
    durationS: 1,
    helical: false,
    ...partial,
  };
}

/** Pocket op (moves 0-2, the last an arc) + profile op (move 3). */
function makeFlat(): FlatToolpaths {
  const moves: FlatMove[] = [
    move({ index: 0, opIndex: 0, start: { x: 0, y: 0, z: -2 }, end: { x: 10, y: 0, z: -2 } }),
    move({ index: 1, opIndex: 0, start: { x: 10, y: 0, z: -2 }, end: { x: 10, y: 5, z: -2 } }),
    move({
      index: 2, opIndex: 0, t: "arc",
      start: { x: 10, y: 5, z: -2 }, end: { x: 20, y: 5, z: -2 },
      center: { x: 15, y: 5 }, radius: 5, cw: true, sweep: -Math.PI,
    }),
    move({
      index: 3, opIndex: 1, t: "rapid",
      start: { x: 0, y: 20, z: 5 }, end: { x: 20, y: 20, z: 5 },
    }),
  ];
  return {
    moves,
    operations: [
      {
        index: 0, operation: "pocket", layer: "P01_POCKET", toolId: "EM6.35",
        toolDiaMm: 6.35, feedMmS: 30, startMove: 0, endMove: 3,
        color: "#1a5fb4", side: "top",
      },
      {
        index: 1, operation: "profile", layer: "P01_PROFILE", toolId: "EM3.17",
        toolDiaMm: 3.17, feedMmS: 30, startMove: 3, endMove: 4,
        color: "#27ae60", side: "top",
      },
    ],
    totalSeconds: 4,
    clearanceZ: 5,
    timeAtMoveStart: [0, 1, 2, 3, 4],
  };
}

const down = (x: number, y: number, z = 10) => ({
  origin: { x, y, z },
  direction: { x: 0, y: 0, z: -1 },
});

describe("createHoverIndex", () => {
  test("samples arcs at 5 deg like the drawn lines", () => {
    const index = createHoverIndex(makeFlat());
    // 2 line moves + 36 arc samples (pi sweep / 5 deg) + 1 rapid.
    expect(index.segmentCount).toBe(39);
  });
});

describe("pickHover", () => {
  test("names the move under the cursor with its closest point", () => {
    const index = createHoverIndex(makeFlat());
    const hit = pickHover(index, down(5, 0), 2);
    expect(hit).not.toBeNull();
    expect(hit!.kind).toBe("move");
    if (hit!.kind !== "move") throw new Error("unreachable");
    expect(hit!.moveIndex).toBe(0);
    expect(hit!.operation).toBe("pocket");
    expect(hit!.layer).toBe("P01_POCKET");
    expect(hit!.toolId).toBe("EM6.35");
    expect(hit!.toolDiaMm).toBe(6.35);
    expect(hit!.moveType).toBe("feed");
    expect(hit!.point.x).toBeCloseTo(5, 9);
    expect(hit!.point.y).toBeCloseTo(0, 9);
    expect(hit!.point.z).toBeCloseTo(-2, 9);
    expect(hit!.distanceMm).toBeCloseTo(0, 9);
    expect(hit!.rayDistanceMm).toBeCloseTo(12, 9);
  });

  test("a move beyond the threshold is not a hit", () => {
    const index = createHoverIndex(makeFlat());
    expect(pickHover(index, down(5, 3), 2)).toBeNull();
    const hit = pickHover(index, down(5, 3), 3);
    expect(hit?.kind).toBe("move");
    if (hit?.kind === "move") {
      expect(hit.moveIndex).toBe(0);
      expect(hit.distanceMm).toBeCloseTo(3, 9);
      expect(hit.point).toEqual({ x: 5, y: 0, z: -2 });
    }
  });

  test("hits the sampled arc, not its chord", () => {
    const index = createHoverIndex(makeFlat());
    // Arc apex (15, 10, -2); the chord sits at y=5.
    const hit = pickHover(index, down(15, 10), 0.5);
    expect(hit?.kind).toBe("move");
    if (hit?.kind === "move") {
      expect(hit.moveIndex).toBe(2);
      expect(hit.moveType).toBe("arc");
      expect(hit.point.x).toBeCloseTo(15, 6);
      expect(hit.point.y).toBeGreaterThan(9.9);
      expect(hit.point.z).toBeCloseTo(-2, 9);
    }
  });

  test("closest to the ray wins over frontmost within threshold", () => {
    const flat = makeFlat();
    flat.moves.push(move({
      index: 4, opIndex: 1,
      start: { x: 0, y: 1, z: -10 }, end: { x: 20, y: 1, z: -10 },
    }));
    const index = createHoverIndex(flat);
    // Ray at y=0.9: move 0 is 0.9 away in front, move 4 is 0.1
    // away behind it — the cursor is on move 4's line.
    const hit = pickHover(index, down(5, 0.9), 2);
    expect(hit?.kind).toBe("move");
    if (hit?.kind === "move") expect(hit.moveIndex).toBe(4);
  });

  test("rapids are pickable and named as rapids", () => {
    const index = createHoverIndex(makeFlat());
    const hit = pickHover(index, down(10, 20), 1);
    expect(hit?.kind).toBe("move");
    if (hit?.kind === "move") {
      expect(hit.moveIndex).toBe(3);
      expect(hit.moveType).toBe("rapid");
      expect(hit.operation).toBe("profile");
    }
  });

  test("a clamp box in front occludes the move behind it", () => {
    const clamps: ClampBox[] = [{
      id: "clamp-1", xMm: 5, yMm: 0, wMm: 10, dMm: 10, z0Mm: -10, z1Mm: 0,
    }];
    const index = createHoverIndex(makeFlat(), clamps, 0);
    const hit = pickHover(index, down(5, 0), 2);
    expect(hit?.kind).toBe("clamp");
    if (hit?.kind === "clamp") {
      expect(hit.clampId).toBe("clamp-1");
      expect(hit.point).toEqual({ x: 5, y: 0, z: 0 });
      expect(hit.rayDistanceMm).toBeCloseTo(10, 9);
    }
  });

  test("a move in front of the clamp still wins; clamps shift with zShift", () => {
    // Job-frame clamp z -5..-15, display shift -10 => z -15..-25,
    // behind move 0 (z=-2): the move is what the cursor touches.
    const clamps: ClampBox[] = [{
      id: "clamp-1", xMm: 5, yMm: 0, wMm: 10, dMm: 10, z0Mm: -15, z1Mm: -5,
    }];
    const index = createHoverIndex(makeFlat(), clamps, -10);
    const hit = pickHover(index, down(5, 0), 2);
    expect(hit?.kind).toBe("move");
    if (hit?.kind === "move") expect(hit.moveIndex).toBe(0);
  });

  test("behind the ray, invalid rays, and empty jobs hit nothing", () => {
    const index = createHoverIndex(makeFlat());
    expect(pickHover(index, down(5, 0, -10), 2)).toBeNull();
    expect(pickHover(index, { origin: { x: 5, y: 0, z: 10 }, direction: { x: 0, y: 0, z: 0 } }, 2)).toBeNull();
    expect(pickHover(index, down(5, 0), -1)).toBeNull();
    const empty = createHoverIndex({ ...makeFlat(), moves: [], operations: [] });
    expect(pickHover(empty, down(5, 0), 2)).toBeNull();
  });

  test("direction need not be normalised", () => {
    const index = createHoverIndex(makeFlat());
    const hit = pickHover(index, { origin: { x: 5, y: 0, z: 10 }, direction: { x: 0, y: 0, z: -7 } }, 2);
    expect(hit?.kind).toBe("move");
    if (hit?.kind === "move") expect(hit.rayDistanceMm).toBeCloseTo(12, 9);
  });
});

describe("formatHoverReadout", () => {
  test("null is the hover hint", () => {
    expect(formatHoverReadout(null)).toBe("Hover a toolpath or clamp for its position.");
  });

  test("a move hit names feature, move, and X/Y/Z", () => {
    const index = createHoverIndex(makeFlat());
    const hit = pickHover(index, down(5, 0), 2);
    expect(formatHoverReadout(hit)).toBe(
      "Pocket · EM6.35 · P01_POCKET · move 1 (feed) · X 5.0 · Y 0.0 · Z -2.0 mm",
    );
  });

  test("a clamp hit names the clamp and the entry point", () => {
    const clamps: ClampBox[] = [{
      id: "clamp-1", xMm: 5, yMm: 0, wMm: 10, dMm: 10, z0Mm: -10, z1Mm: 0,
    }];
    const index = createHoverIndex(makeFlat(), clamps, 0);
    const hit = pickHover(index, down(5, 0), 2);
    expect(formatHoverReadout(hit)).toBe("Clamp clamp-1 · X 5.0 · Y 0.0 · Z 0.0 mm");
  });
});

describe("entry wiring", () => {
  test("entry.ts surfaces the readout on pointermove; style.css styles it", () => {
    const root = join(import.meta.dir, "..", "..");
    const entry = readFileSync(join(root, "lib", "view", "entry.ts"), "utf8");
    const css = readFileSync(join(root, "server", "public", "style.css"), "utf8");
    expect(entry).toContain('data-role", "view3d-hover-readout"');
    expect(entry).toContain("pointermove");
    expect(entry).toContain("pickHover");
    expect(entry).toContain("formatHoverReadout");
    expect(css).toContain(".view3d-hover-readout");
  });
});
