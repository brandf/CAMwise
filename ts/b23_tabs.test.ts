import { describe, test, expect } from "bun:test";
import { tabbedContourMoves, tabZProfile, tabZAt, buildProfile } from "./toolpaths.ts";
import type { Seg, Loop } from "./offset.ts";

// B23: 3D (ramped) tabs, 3 mm peak. A square tab forces a vertical
// tool move at the tab's edge, which leaves a mark on the part; the
// ramped tab has no vertical move at the tab, so no mark. These
// tests judge the fix against that mechanism, not just the height:
// the toolpath over a tab must be a ramp, with no vertical Z segment
// at the tab boundary.

/** A closed square loop, 25 mm per side, starting at (0, 0). */
function squareLoop(): Seg[] {
  return [
    { kind: "line", p1: { x: 0, y: 0 }, p2: { x: 25, y: 0 } },
    { kind: "line", p1: { x: 25, y: 0 }, p2: { x: 25, y: 25 } },
    { kind: "line", p1: { x: 25, y: 25 }, p2: { x: 0, y: 25 } },
    { kind: "line", p1: { x: 0, y: 25 }, p2: { x: 0, y: 0 } },
  ];
}

/** Vertical feed moves in a move list: a feed whose XY equals the
 * previous move's XY while Z changes. Rapids don't count (they are
 * the retracts). */
function verticalFeeds(moves: { t: string; x: number; y: number; z: number }[]): { x: number; y: number; z: number }[] {
  const out: { x: number; y: number; z: number }[] = [];
  let prev: { x: number; y: number; z: number } | null = null;
  for (const m of moves) {
    if (m.t === "feed" && prev && Math.abs(m.x - prev.x) < 1e-9 && Math.abs(m.y - prev.y) < 1e-9 && Math.abs(m.z - prev.z) > 1e-9) {
      out.push(m);
    }
    prev = m;
  }
  return out;
}

describe("B23 ramped tabs", () => {
  test("tabZProfile is a trapezoid: ramp up, plateau, ramp down", () => {
    // One lifted interval [40, 60] on a 100 mm contour, 3 mm tab,
    // 5 mm ramp: ramp up [35, 40], plateau [40, 60], ramp down [60, 65].
    const profile = tabZProfile([[40, 60]], 0, 3, 5, 100);
    expect(tabZAt(profile, 0)).toBeCloseTo(0, 9);
    expect(tabZAt(profile, 35)).toBeCloseTo(0, 9);
    expect(tabZAt(profile, 37.5)).toBeCloseTo(1.5, 9);
    expect(tabZAt(profile, 40)).toBeCloseTo(3, 9);
    expect(tabZAt(profile, 50)).toBeCloseTo(3, 9);
    expect(tabZAt(profile, 60)).toBeCloseTo(3, 9);
    expect(tabZAt(profile, 62.5)).toBeCloseTo(1.5, 9);
    expect(tabZAt(profile, 65)).toBeCloseTo(0, 9);
    expect(tabZAt(profile, 100)).toBeCloseTo(0, 9);
  });

  test("tabbedContourMoves has no vertical feed at a tab boundary", () => {
    const segs = squareLoop();
    const moves = tabbedContourMoves(segs, 0, 3, [[40, 60]], 0, 5);
    // No vertical feed anywhere: the tool enters at zBot (startZ
    // equals the profile height at s = 0), and every Z change rides
    // a diagonal feed or a helical arc.
    expect(verticalFeeds(moves)).toEqual([]);
    // The traversal reaches the 3 mm peak and returns to the floor.
    const zs = moves.map((m) => m.z);
    expect(Math.max(...zs)).toBeCloseTo(3, 9);
    expect(Math.min(...zs)).toBeCloseTo(0, 9);
  });

  test("tabs whose ramps would overlap merge into one plateau", () => {
    // Two lifted intervals 4 mm apart on a 100 mm contour, 3 mm
    // tab, 5 mm ramp: the gap is too small for a ramp down and a
    // ramp up, so the profile stays at tab height between them.
    const profile = tabZProfile([[20, 30], [34, 44]], 0, 3, 5, 100);
    expect(tabZAt(profile, 32)).toBeCloseTo(3, 9);
    expect(tabZAt(profile, 15)).toBeCloseTo(0, 9);
    expect(tabZAt(profile, 49)).toBeCloseTo(0, 9);
  });

  test("buildProfile caps the tab peak below the part thickness", () => {
    const loops: Loop[] = [{ layer: "P__PROFILE_THRU", segs: squareLoop(), closed: true }];
    const tool = { id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.54 };
    const layer = { layer: "P__PROFILE_THRU", operation: "profile", part: "P", start_depth: 0, cut_depth: 2 };
    const plan = { operation: "profile", kind: "endmill", layer: "P__PROFILE_THRU", tool_id: "EM6.35", allowance_mm: 0, tabs: { count: 3, length_mm: 5, thickness_mm: 3 } };
    // A 2 mm part: the 3 mm peak would leave no separation, so the
    // generator caps it to half the part thickness (1 mm).
    const thin = buildProfile(layer, plan, tool, { name: "P", z_top: 2, top_z: 2 }, 10, loops);
    const thinBottom = thin.find((e) => e.tabs !== null);
    expect(thinBottom).toBeDefined();
    expect(thinBottom!.tabs!.thickness_mm).toBeCloseTo(1, 9);
    // A 9.5 mm part keeps the full 3 mm peak.
    const thick = buildProfile({ ...layer, cut_depth: 9.5 }, plan, tool, { name: "P", z_top: 9.5, top_z: 9.5 }, 15, loops);
    const thickBottom = thick.find((e) => e.tabs !== null);
    expect(thickBottom).toBeDefined();
    expect(thickBottom!.tabs!.thickness_mm).toBeCloseTo(3, 9);
  });

  test("buildProfile bottom pass has no vertical feed at a tab boundary", () => {
    const loops: Loop[] = [{ layer: "P__PROFILE_THRU", segs: squareLoop(), closed: true }];
    const tool = { id: "EM6.35", kind: "endmill", dia_mm: 6.35, feed_mm_s: 30, plunge_mm_s: 10, spindle_rpm: 20000, stepdown_mm: 3, stepover_mm: 2.54 };
    const layer = { layer: "P__PROFILE_THRU", operation: "profile", part: "P", start_depth: 0, cut_depth: 9.5 };
    const plan = { operation: "profile", kind: "endmill", layer: "P__PROFILE_THRU", tool_id: "EM6.35", allowance_mm: 0, tabs: { count: 3, length_mm: 5, thickness_mm: 3 } };
    const entries = buildProfile(layer, plan, tool, { name: "P", z_top: 9.5, top_z: 9.5 }, 15, loops);
    const bottom = entries.find((e) => e.tabs !== null);
    expect(bottom).toBeDefined();
    // The bottom entry's only vertical feeds are the entry plunges
    // at the contour start (the level entry and the tabbed
    // traversal's correction) — they all share one XY, the contour
    // start. No vertical feed sits at a tab boundary, which is
    // elsewhere on the contour.
    const vf = verticalFeeds(bottom!.moves);
    for (const m of vf) {
      expect(Math.hypot(m.x - vf[0].x, m.y - vf[0].y)).toBeLessThan(1e-9);
    }
  });
});
