"""B24: planner cost model — overcut instead of adding a tool, and a
tool change priced at its effective cost.

Run: python test_b24_cost.py (under the repo venv). Exit 0 only
if every check passes.

Checks: tool_change_seconds defaults to 300 s (120 s wall clock +
the stop/swap/re-zero hassle — Brandon, Nov 28, 2026) and is
configurable; a pocket whose narrowest spot is within
max_overcut_mm_per_side (default 1.0 mm/side) of a tool already in
the set is overcut with that tool instead of adding a smaller tool,
and the overcut is reported in the plan (never silent); the
threshold is respected (0 disables overcutting); the tool-set cap
is 3 endmills and the time ranking decides (a 3-endmill plan wins
when it saves more cutting time than its extra change costs).
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from toolplan import (
    format_tool_plan_report,
    manifest_txt,
    plan_tools,
)

PASS = []
FAIL = []


def check(name, fn):
    try:
        fn()
    except Exception as exc:  # noqa: BLE001 - report, don't crash
        FAIL.append(name)
        print(f"FAIL {name}: {exc!r}")
    else:
        PASS.append(name)
        print(f"PASS {name}")


def container_layers():
    """The real container's Bottom part, one part (part_min_dim
    46 mm, so the tool-size cap is 7.67 mm): a facing, the step
    pocket whose rib annulus is 5.03 mm wide, a wide pocket, the
    8x magnet holes (blind, bore — no drill owned), the profile.
    The magnet-hole layer depends on the facing, as in the real
    job, so the cut order is facing -> bore -> pockets -> profile
    (2 changes with 2 tools)."""
    return [
        {"layer": "P01_FACING", "operation": "facing",
         "start_depth": 0, "cut_depth": 0.5,
         "est": {"area_mm2": 2070.0, "min_width_mm": 46.0,
                 "depth_mm": 0.5, "perimeter_mm": 144.513,
                 "corner_radius_mm": None}},
        {"layer": "P01_P01__POCKET_D1.50", "operation": "pocket",
         "start_depth": 1.5, "cut_depth": 1.5,
         "est": {"area_mm2": 1587.0, "min_width_mm": 5.03,
                 "depth_mm": 1.5, "perimeter_mm": 144.513,
                 "corner_radius_mm": 23.0}},
        {"layer": "P01_P01__POCKET_D6.50_START1.50",
         "operation": "pocket", "start_depth": 1.5, "cut_depth": 5.0,
         "est": {"area_mm2": 675.0, "min_width_mm": 30.0,
                 "depth_mm": 5.0, "perimeter_mm": 94.248,
                 "corner_radius_mm": 15.0}},
        {"layer": "P01_P01__DRILL_D2.25_D1.55_START1.50",
         "operation": "drill", "start_depth": 0, "cut_depth": 1.55,
         "diameter": 2.25, "depends_on": "P01_FACING",
         "est": {"hole_dia_mm": 2.25, "hole_count": 8},
         "floor_z": 6.45},
        {"layer": "P01_P01__PROFILE_THRU", "operation": "profile",
         "start_depth": 0, "cut_depth": 9.5,
         "est": {"perimeter_mm": 144.513, "depth_mm": 9.5}},
    ]


def plan_a(layers, cfg=None, part_min_dim=46.0, owned=None):
    result = plan_tools(layers, cfg, part_min_dim=part_min_dim,
                        owned_drills=set() if owned is None else owned)
    assert result["plans"], f"no plan: {result['error']}"
    return result["plans"][0], result


def step_entry(plan):
    return next(e for e in plan["layers"]
                if e["layer"] == "P01_P01__POCKET_D1.50")


def test_change_cost_default_300():
    plan, _ = plan_a(container_layers())
    assert plan["tool_change_seconds"] == 300, plan
    assert plan["tool_changes"] == 2, plan
    assert plan["change_seconds"] == 600, plan
    assert plan["total_seconds"] == plan["cutting_seconds"] + 600, plan


def test_change_cost_configurable():
    plan, _ = plan_a(container_layers(),
                     {"toolplan": {"tool_change_seconds": 120}})
    assert plan["tool_change_seconds"] == 120, plan
    assert plan["change_seconds"] == 240, plan


def test_step_pocket_overcut_with_quarter_inch():
    plan, _ = plan_a(container_layers())
    assert [t["id"] for t in plan["tools"]] == ["EM6.35", "EM1.59"], \
        plan["tools"]
    e = step_entry(plan)
    assert e["tool_id"] == "EM6.35", e
    # (6.35 - 5.03) / 2 = 0.66 mm per side.
    assert abs(e["overcut_mm_per_side"] - 0.66) < 0.005, e
    assert "overcut" in e["note"], e
    assert len(plan["overcuts"]) == 1, plan["overcuts"]
    oc = plan["overcuts"][0]
    assert oc["layer"] == "P01_P01__POCKET_D1.50", oc
    assert oc["tool_id"] == "EM6.35", oc
    assert abs(oc["overcut_mm_per_side"] - 0.66) < 0.005, oc
    assert abs(oc["min_width_mm"] - 5.03) < 0.005, oc


def test_overcut_reported_in_report_and_manifest():
    plan, _ = plan_a(container_layers())
    report = "\n".join(format_tool_plan_report({"plans": [plan]}))
    assert "overcut" in report.lower(), report
    assert "0.66" in report, report
    assert "300 s/change" in report, report
    manifest = manifest_txt(plan, container_layers(), "x.dxf")
    assert "overcut" in manifest.lower(), manifest
    assert "300 s/change" in manifest, manifest


def test_overcut_threshold_respected():
    # 0.5 mm/side does not admit the 0.66 mm/side overcut: the step
    # pocket goes back to the 1/8 in tool and nothing overcuts.
    plan, _ = plan_a(container_layers(),
                     {"toolplan": {"max_overcut_mm_per_side": 0.5}})
    assert step_entry(plan)["tool_id"] == "EM3.17", plan
    assert plan["overcuts"] == [], plan["overcuts"]
    # 0 disables overcutting entirely.
    plan, _ = plan_a(container_layers(),
                     {"toolplan": {"max_overcut_mm_per_side": 0}})
    assert step_entry(plan)["tool_id"] == "EM3.17", plan
    assert plan["overcuts"] == [], plan["overcuts"]


def test_no_plan_overcuts_beyond_threshold():
    result = plan_tools(container_layers(), {},
                        part_min_dim=46.0, owned_drills=set())
    for p in result["plans"]:
        for oc in p["overcuts"]:
            assert oc["overcut_mm_per_side"] <= 1.0 + 1e-9, (p, oc)


def test_three_endmill_plan_wins_when_it_pays():
    # Three pockets at three scales: a huge wide one (wants the
    # 1/2 in tool), a medium one 4.0 mm wide (wants the 3/16 in
    # tool, overcutting 0.38 mm/side — the 1/4 in tool overcuts it
    # by 1.18 mm/side, over the threshold, and the 1/8 in tool
    # would take ~7,800 s), a narrow one 1.0 mm wide (wants the
    # 0.5 mm tool — the 1 mm tool fails clearance and the 1/16 in
    # tool overcuts 0.30 mm/side, over the relative cap 0.25).
    # The 3-endmill plan must beat every 2-endmill plan by far
    # more than its extra 300 s change.
    layers = [
        {"layer": "A_POCKET", "operation": "pocket",
         "start_depth": 0, "cut_depth": 10,
         "est": {"area_mm2": 100000.0, "min_width_mm": 40.0,
                 "depth_mm": 10.0, "perimeter_mm": 1200.0,
                 "corner_radius_mm": None}},
        {"layer": "B_POCKET", "operation": "pocket",
         "start_depth": 0, "cut_depth": 5,
         "est": {"area_mm2": 50000.0, "min_width_mm": 4.0,
                 "depth_mm": 5.0, "perimeter_mm": 800.0,
                 "corner_radius_mm": None}},
        {"layer": "C_POCKET", "operation": "pocket",
         "start_depth": 0, "cut_depth": 2,
         "est": {"area_mm2": 500.0, "min_width_mm": 1.0,
                 "depth_mm": 2.0, "perimeter_mm": 100.0,
                 "corner_radius_mm": None}},
    ]
    # max_plans 200 so the ranking keeps 2-endmill plans for the
    # comparison (the default 3 would be all 3-endmill plans).
    result = plan_tools(layers, {"toolplan": {"max_plans": 200}},
                        part_min_dim=None, owned_drills=set())
    assert result["plans"], f"no plan: {result['error']}"
    plan = result["plans"][0]
    assert {t["id"] for t in plan["tools"]} == \
        {"EM12.70", "EM4.76", "EM0.50"}, plan["tools"]
    assert plan["tool_changes"] == 2, plan
    assert len(result["plans"]) >= 2, result["plans"]
    # The best 2-endmill plan is far slower (the wide pocket on
    # the 3/16 in tool, or the medium pocket on the 0.5 mm tool):
    # the cap is the ranking, not a hard limit.
    two = [p for p in result["plans"] if len(p["tools"]) == 2]
    assert two, result["plans"]
    assert plan["total_seconds"] < min(p["total_seconds"] for p in two) \
        - 300, (plan["total_seconds"],
                [p["total_seconds"] for p in two])


def test_profile_cap_binds_profiles_not_pockets():
    """B24 kookabus fix: the layout is packed for the pre-plan's
    profile tools, so the final plan's profile tools must not
    exceed them (else the BRA-16 spacing re-check fails the run
    — the kookabus final plan picked 12.7 mm profiles against
    gaps packed for 4.76 mm). profile_caps caps PROFILE layers
    only: the pocket may still use the big tool."""
    layers = [
        {"layer": "P01_P01__POCKET", "operation": "pocket",
         "start_depth": 0, "cut_depth": 10,
         "est": {"area_mm2": 100000.0, "min_width_mm": 40.0,
                 "depth_mm": 10.0, "perimeter_mm": 1200.0,
                 "corner_radius_mm": None}},
        {"layer": "P01_P01__PROFILE_THRU", "operation": "profile",
         "start_depth": 0, "cut_depth": 10,
         "est": {"perimeter_mm": 1200.0, "depth_mm": 10.0}},
    ]
    # Control: no cap — the single 1/2 in tool does everything.
    plan, _ = plan_a(layers, part_min_dim=200.0)
    assert [t["id"] for t in plan["tools"]] == ["EM12.70"], plan["tools"]
    prof = next(e for e in plan["layers"]
                if e["operation"] == "profile")
    assert prof["tool_id"] == "EM12.70", prof
    # Capped at the packed 4.76 mm: the profile drops to the 3/16 in
    # tool while the pocket keeps the 1/2 in tool. (The cap is the
    # exact 3/16 in diameter, 4.7625 mm — the 4.76 in the log is
    # the 2-decimal display; a rounded 4.76 would exclude the
    # 4.7625 tool by 0.0025 mm.)
    result = plan_tools(layers, {}, part_min_dim=200.0,
                        owned_drills=set(), profile_caps={"P01_P01": 4.7625})
    assert result["plans"], f"no plan: {result['error']}"
    plan = result["plans"][0]
    assert {t["id"] for t in plan["tools"]} == {"EM12.70", "EM4.76"}, \
        plan["tools"]
    prof = next(e for e in plan["layers"]
                if e["operation"] == "profile")
    assert prof["tool_id"] == "EM4.76", prof
    pock = next(e for e in plan["layers"]
                if e["operation"] == "pocket")
    assert pock["tool_id"] == "EM12.70", pock
    # No ranked plan's profile tool exceeds the cap.
    for p in result["plans"]:
        for e in p["layers"]:
            if e["operation"] == "profile":
                assert e["tool_id"] in ("EM4.76", "EM3.17", "EM1.59",
                                        "EM1.00", "EM0.80", "EM0.50"), (p, e)


def test_narrowest_gap_finds_d35_tab():
    """B24 kookabus fix: the P03 D35.00 pocket is 6 x 3.5 mm by
    bbox, but a 1.5 mm tab hangs off its bottom edge — the planner
    assigned the 1.59 mm tool (it fits the 3.5 mm bbox width) whose
    offset pinches off at the tab, so the generator emits zero rings
    and the toolpaths fail validation. The narrowest-gap helper
    must report the tab (1.5 mm), not the bbox width."""
    from step_to_vcarve import _pocket_narrowest_gap
    # The D35.00 outline, from the job DXF (8 lines).
    segs = [
        ('line', (329.813, 69.563), (331.013, 69.563)),
        ('line', (331.013, 69.563), (331.013, 68.063)),
        ('line', (331.013, 68.063), (332.513, 68.063)),
        ('line', (332.513, 68.063), (332.513, 69.563)),
        ('line', (332.513, 69.563), (335.813, 69.563)),
        ('line', (335.813, 69.563), (335.813, 71.563)),
        ('line', (335.813, 71.563), (329.813, 71.563)),
        ('line', (329.813, 71.563), (329.813, 69.563)),
    ]
    poly = [(329.813, 69.563), (331.013, 69.563), (331.013, 68.063),
            (332.513, 68.063), (332.513, 69.563), (335.813, 69.563),
            (335.813, 71.563), (329.813, 71.563)]
    gap = _pocket_narrowest_gap(segs, poly)
    assert gap is not None and abs(gap - 1.5) < 1e-9, gap
    # Control: a plain 6 x 3.5 rectangle reports its bbox width.
    rect = [
        ('line', (0.0, 0.0), (6.0, 0.0)),
        ('line', (6.0, 0.0), (6.0, 3.5)),
        ('line', (6.0, 3.5), (0.0, 3.5)),
        ('line', (0.0, 3.5), (0.0, 0.0)),
    ]
    rpoly = [(0.0, 0.0), (6.0, 0.0), (6.0, 3.5), (0.0, 3.5)]
    gap = _pocket_narrowest_gap(rect, rpoly)
    assert gap is not None and abs(gap - 3.5) < 1e-9, gap
    # Control: arcs only (a circular pocket) — no line pair, None.
    assert _pocket_narrowest_gap(
        [('arc', (0.0, 0.0), 5.0, 0.0, 6.283, True)], rpoly) is None
    # Guard: a 0.3 mm tab is narrower than any standard tool can
    # cut (even overcut — the 0.50 mm tool needs a >= 1/3 mm gap),
    # so it is a notch the generator fills, not a passage — the
    # helper must NOT report it (the Kookabus D0.60 comb teeth are
    # 0.329 mm and the base cuts that pocket fine). Same shape as
    # D35.00 but with a 0.3 mm tab: the answer is the main body's
    # 2.0 mm, not the tab.
    narrow = [
        ('line', (0.0, 1.0), (2.85, 1.0)),
        ('line', (2.85, 1.0), (2.85, 0.0)),
        ('line', (2.85, 0.0), (3.15, 0.0)),
        ('line', (3.15, 0.0), (3.15, 1.0)),
        ('line', (3.15, 1.0), (6.0, 1.0)),
        ('line', (6.0, 1.0), (6.0, 3.0)),
        ('line', (6.0, 3.0), (0.0, 3.0)),
        ('line', (0.0, 3.0), (0.0, 1.0)),
    ]
    npoly = [(0.0, 1.0), (2.85, 1.0), (2.85, 0.0), (3.15, 0.0),
             (3.15, 1.0), (6.0, 1.0), (6.0, 3.0), (0.0, 3.0)]
    gap = _pocket_narrowest_gap(narrow, npoly)
    assert gap is not None and abs(gap - 2.0) < 1e-9, gap


if __name__ == "__main__":
    check("change cost defaults to 300 s", test_change_cost_default_300)
    check("change cost is configurable", test_change_cost_configurable)
    check("step pocket overcuts with 1/4 in (0.66 mm/side)",
          test_step_pocket_overcut_with_quarter_inch)
    check("overcut reported in report + manifest",
          test_overcut_reported_in_report_and_manifest)
    check("overcut threshold respected (0.5 / 0)",
          test_overcut_threshold_respected)
    check("no plan overcuts beyond the threshold",
          test_no_plan_overcuts_beyond_threshold)
    check("3-endmill plan wins when it pays",
          test_three_endmill_plan_wins_when_it_pays)
    check("profile cap binds profiles, not pockets",
          test_profile_cap_binds_profiles_not_pockets)
    check("narrowest gap finds the D35.00 tab (1.5 mm)",
          test_narrowest_gap_finds_d35_tab)
    print(f"\n{len(PASS)} passed, {len(FAIL)} failed")
    sys.exit(1 if FAIL else 0)
