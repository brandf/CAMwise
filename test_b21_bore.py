"""B21: bore small blind holes instead of drilling them — planner side.

Run: python test_b21_bore.py (under the repo venv). Exit 0 only
if every check passes.

Checks: owned_drill_dias reads the inventory (None = no inventory
recorded, V1); plan_tools drills a blind hole only when its exact
diameter is owned, else bores it with the largest fitting endmill;
through holes stay drills; a blind hole no endmill can bore is a
named missing_tool error, never a silent drill.
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from toolplan import owned_drill_dias, plan_tools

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


def drill_layer(dia, through=False, depth=1.55):
    layer = {"layer": f"P__DRILL_D{dia}_D{depth}", "operation": "drill",
             "start_depth": 0, "cut_depth": depth, "diameter": dia,
             "est": {"hole_dia_mm": dia, "hole_count": 1},
             "floor_z": 6.45}
    if through:
        layer["through"] = True
    return layer


def plan_a_kind(layers, owned):
    result = plan_tools(layers, {}, owned_drills=owned)
    assert result["plans"], f"no plan: {result['error']}"
    entry = result["plans"][0]["layers"][0]
    return result["plans"][0], entry


def test_owned_drill_dias():
    assert owned_drill_dias({}) is None
    assert owned_drill_dias({"tools": {"version": 1, "tools": []}}) is None
    assert owned_drill_dias({"tools": []}) is None
    assert owned_drill_dias({"tools": {"version": 1, "tools": [
        {"id": "EM6.35", "kind": "endmill", "dia_mm": 6.35},
        {"id": "D2.25", "kind": "drill", "dia_mm": 2.25}]}}) == {2.25}
    # A non-empty inventory with no drills owns no drill: every
    # blind hole bores (an empty set, not None/V1).
    assert owned_drill_dias({"tools": {"version": 1, "tools": [
        {"id": "EM6.35", "kind": "endmill", "dia_mm": 6.35}]}}) == set()
    # The id is the fallback when dia_mm is absent.
    assert owned_drill_dias({"tools": {"version": 1, "tools": [
        {"id": "D3.0", "kind": "drill"}]}}) == {3.0}


def test_v1_no_inventory_drills():
    _, entry = plan_a_kind([drill_layer(2.25)], None)
    assert entry["kind"] == "drill", entry
    assert entry["tool_id"] == "D2.25", entry


def test_unowned_blind_hole_bores_with_em159():
    plan, entry = plan_a_kind([drill_layer(2.25)], {6.35})
    assert entry["kind"] == "bore", entry
    # Largest standard endmill <= 0.8 x 2.25 = 1.8 mm is EM1.59.
    assert entry["tool_id"] == "EM1.59", entry
    assert "EM1.59" in [t["id"] for t in plan["tools"]], plan["tools"]


def test_owned_blind_hole_drills():
    _, entry = plan_a_kind([drill_layer(2.25)], {2.25})
    assert entry["kind"] == "drill", entry
    assert entry["tool_id"] == "D2.25", entry


def test_through_hole_stays_drill_without_owned_drill():
    _, entry = plan_a_kind([drill_layer(2.25, through=True)], set())
    assert entry["kind"] == "drill", entry
    assert entry["tool_id"] == "D2.25", entry


def test_unboreable_blind_hole_is_named_missing_tool():
    # A 0.5 mm blind hole: a bore needs an endmill <= 0.4 mm, but
    # the smallest standard endmill is 0.5 mm — it can never be cut.
    result = plan_tools([drill_layer(0.5)], {}, owned_drills=set())
    assert not result["plans"], result
    assert "missing_tool:" in result["error"], result["error"]
    assert "0.50 mm blind hole" in result["error"], result["error"]


if __name__ == "__main__":
    check("owned_drill_dias", test_owned_drill_dias)
    check("V1 (no inventory) drills", test_v1_no_inventory_drills)
    check("unowned blind hole bores with EM1.59", test_unowned_blind_hole_bores_with_em159)
    check("owned blind hole drills", test_owned_blind_hole_drills)
    check("through hole stays drill", test_through_hole_stays_drill_without_owned_drill)
    check("unboreable blind hole is named missing_tool", test_unboreable_blind_hole_is_named_missing_tool)
    print(f"\n{len(PASS)} passed, {len(FAIL)} failed")
    sys.exit(1 if FAIL else 0)
