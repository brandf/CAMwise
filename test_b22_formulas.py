"""B22: VCarve `z` formulas instead of hardcoded depths — contract test.

Run: python test_b22_formulas.py (under the repo venv). Exit 0 only
if every check passes. Self-contained: the layer lines below are the
real container job's lines (from the B21 --auto run,
/tmp/b21_auto/manifest.txt — the run log records the same values
from the live manifest).

This pins the CONTRACT the gadget consumes: every layer line carries
field 9 (floor_z, the floor's height above the stock bottom), and the
gadget's formula rule — pockets and blind holes start at
z - (floor + cut), facing cuts z - floor, through holes cut z —
implies the SAME floor at every stock thickness (10 / 12.7 /
19.05 mm). The Lua emission itself is covered by the gadget test
(vcarve/test_gadget_b22.lua, run under lua5.4); the live VCarve
check (change the material thickness in VCarve Pro V12.5 and confirm
the floors stay put) is Brandon's.
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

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


STOCKS = (10.0, 12.7, 19.05)

# The container job's layer lines (B21 --auto run): every line
# carries field 9.
LINES = [
    "P01_P01__FACING|facing|0.000|0.500|P01_P01|EM3.17|0.0|endmill|9.500",
    "P02_P02__FACING|facing|0.000|2.000|P02_P02|EM3.17|0.0|endmill|8.000",
    "P01_P01__POCKET_D1.50|pocket|0.000|1.500|P01_P01|EM3.17|0.0|endmill|8.000",
    "P01_P01__POCKET_D6.50_START1.50|pocket|1.500|5.000|P01_P01|EM3.17|0.0|endmill|3.000",
    "P02_P02__POCKET_D1.50|pocket|0.000|1.500|P02_P02|EM3.17|0.0|endmill|6.500",
    "P02_P02__POCKET_D5.00_START1.50|pocket|1.500|3.500|P02_P02|EM3.17|0.0|endmill|3.000",
    "P01_P01__DRILL_D2.25_D1.55_START1.50|pocket|1.500|1.550|P01_P01|EM1.59|0.0|bore|6.450",
    "P02_P02__DRILL_D2.25_D1.55|pocket|0.000|1.550|P02_P02|EM1.59|0.0|bore|6.450",
    "P01_P01__PROFILE_THRU|profile|0.000|9.500|P01_P01|EM3.17|0.0|endmill|0.000",
    "P02_P02__PROFILE_THRU|profile|0.000|8.000|P02_P02|EM3.17|0.0|endmill|0.000",
    # A through hole (from the V1 container job): CutDepthFormula "z".
    "P01_P01__DRILL_D3.00_THRU|drill|0.000|9.500|P01_P01|D3.00|0.0|drill|0.000",
]


def parse(line):
    f = line.split("|")
    return {"layer": f[0], "operation": f[1], "start": float(f[2]),
            "cut": float(f[3]), "part": f[4], "tool": f[5],
            "kind": f[7] if len(f) > 7 else "",
            "floor_z": float(f[8]) if len(f) > 8 and f[8] != "" else None}


def implied_floor(layer, stock):
    """The floor the gadget's formula rule implies at this stock
    thickness: the mirror of the Lua in create_pocket/create_drill
    (B22). Returns None when the layer carries no floor_z."""
    floor = layer["floor_z"]
    if floor is None:
        return None
    op = layer["operation"]
    if op == "facing":
        # StartDepth 0, CutDepthFormula "z - floor".
        return stock - (stock - floor)
    if op == "pocket" or (op == "drill" and "THRU" not in layer["layer"]):
        # StartDepthFormula "z - (floor + cut)", then cut deep.
        start = stock - (floor + layer["cut"])
        return stock - start - layer["cut"]
    if op == "drill":  # through hole: CutDepthFormula "z" from 0.
        return 0.0
    if op == "profile":  # CutDepthFormula "z" from the surface.
        return 0.0
    return None


def test_every_layer_carries_floor_z():
    layers = [parse(ln) for ln in LINES]
    assert layers, "no layer lines"
    for layer in layers:
        assert layer["floor_z"] is not None, \
            f"{layer['layer']} has no field 9 floor_z"


def test_implied_floors_identical_across_stock():
    for line in LINES:
        layer = parse(line)
        floors = {implied_floor(layer, s) for s in STOCKS}
        assert len(floors) == 1, \
            f"{layer['layer']} floors differ by stock: {floors}"
        assert abs(floors.pop() - layer["floor_z"]) < 1e-9, \
            f"{layer['layer']} implied floor != floor_z"


def test_container_formula_strings():
    layers = {parse(ln)["layer"]: parse(ln) for ln in LINES}
    # P01 step pocket: floor 3.0, cut 5.0 -> StartDepthFormula "z - 8.000".
    L = layers["P01_P01__POCKET_D6.50_START1.50"]
    assert f"z - {L['floor_z'] + L['cut']:.3f}" == "z - 8.000"
    # P01 magnet holes (bored): floor 6.45, cut 1.55 -> "z - 8.000".
    L = layers["P01_P01__DRILL_D2.25_D1.55_START1.50"]
    assert L["kind"] == "bore" and L["tool"] == "EM1.59"
    assert f"z - {L['floor_z'] + L['cut']:.3f}" == "z - 8.000"
    # Facing: CutDepthFormula "z - <part top>".
    assert layers["P01_P01__FACING"]["floor_z"] == 9.5
    assert layers["P02_P02__FACING"]["floor_z"] == 8.0


if __name__ == "__main__":
    check("every layer carries floor_z", test_every_layer_carries_floor_z)
    check("implied floors identical across stock",
          test_implied_floors_identical_across_stock)
    check("container formula strings", test_container_formula_strings)
    print(f"\n{len(PASS)} passed, {len(FAIL)} failed")
    sys.exit(1 if FAIL else 0)
