"""B23: 3D (ramped) tabs, 3 mm peak — planner side.

Run: python test_b23_tabs.py (under the repo venv). Exit 0 only
if every check passes.

Checks: tabs_for_layer returns the 3 mm peak for a thick part and
caps it at half the part thickness for thin parts; manifest_txt
carries the peak plus the 3D flag on the `# tabs:` line and the
floor_z in field 9 of the layer line.
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from toolplan import manifest_txt, settings, tabs_for_layer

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


def profile_layer(perim, part_z_top):
    layer = {"operation": "profile", "est": {"perimeter_mm": perim}}
    if part_z_top is not None:
        layer["part_z_top"] = part_z_top
    return layer


def test_thick_part_keeps_3mm_peak():
    st = settings({})
    tabs = tabs_for_layer(profile_layer(120, 9.5), st)
    assert tabs is not None
    assert tabs["count"] == 3, tabs
    assert tabs["length_mm"] == 5.0, tabs
    assert tabs["thickness_mm"] == 3.0, tabs


def test_thin_part_caps_peak():
    st = settings({})
    # A 2 mm part: a 3 mm tab would leave no separation, so the
    # peak caps at half the part thickness (1 mm).
    tabs = tabs_for_layer(profile_layer(120, 2.0), st)
    assert tabs is not None
    assert tabs["thickness_mm"] == 1.0, tabs
    # A 1 mm part caps to 0.5 mm.
    tabs = tabs_for_layer(profile_layer(120, 1.0), st)
    assert tabs is not None
    assert tabs["thickness_mm"] == 0.5, tabs


def test_unknown_part_keeps_configured_peak():
    st = settings({})
    tabs = tabs_for_layer(profile_layer(120, None), st)
    assert tabs is not None
    assert tabs["thickness_mm"] == 3.0, tabs


def test_manifest_carries_peak_3d_flag_and_floor():
    st = settings({})
    layers = [{
        "layer": "P__PROFILE_THRU", "operation": "profile",
        "start_depth": 0, "cut_depth": 9.5, "part": "P",
        "part_z_top": 9.5, "est": {"perimeter_mm": 120},
        "floor_z": 0.0,
    }]
    plan = {
        "id": "A", "total_seconds": 60, "tool_changes": 0,
        "cutting_seconds": 60, "change_seconds": 0,
        "tools": [{"id": "EM6.35", "kind": "endmill", "dia_mm": 6.35,
                   "tool_number": 1, "feed_mm_s": 30, "plunge_mm_s": 10,
                   "spindle_rpm": 20000, "stepdown_mm": 3,
                   "stepover_mm": 2.54}],
        "layers": [{"layer": "P__PROFILE_THRU", "tool_id": "EM6.35",
                    "allowance_mm": 0.0, "kind": "endmill"}],
    }
    txt = manifest_txt(plan, layers, "test.dxf", st=st)
    assert "# tabs: P__PROFILE_THRU|3|5.0|3.0|1" in txt, txt
    layer_line = [ln for ln in txt.splitlines()
                  if ln.startswith("P__PROFILE_THRU|")][0]
    fields = layer_line.split("|")
    assert fields[8] == "0.000", layer_line


if __name__ == "__main__":
    check("thick part keeps 3 mm peak", test_thick_part_keeps_3mm_peak)
    check("thin part caps peak", test_thin_part_caps_peak)
    check("unknown part keeps configured peak", test_unknown_part_keeps_configured_peak)
    check("manifest carries peak, 3D flag, floor", test_manifest_carries_peak_3d_flag_and_floor)
    print(f"\n{len(PASS)} passed, {len(FAIL)} failed")
    sys.exit(1 if FAIL else 0)
