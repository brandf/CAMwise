-- B22 (+B21 bore ramp) gadget test: loads multi_layer_dxf.lua with stubbed
-- VCarve constructors and asserts the `z` formulas create_pocket /
-- create_drill set, plus the bore ramp. Run from the repo root:
--   lua5.4 vcarve/test_gadget_b22.lua
-- Exit 0 only if every check passes. The gadget file never calls main()
-- itself (VCarve's host does), so loading it only defines functions; the
-- test block appended below runs in the same chunk and can call the locals.
-- The live VCarve check (change the material thickness in VCarve Pro V12.5
-- and confirm the floors stay put; the bore fits the magnets) is Brandon's.

local dir = arg[0]:match("^(.*)/[^/]*$") or "."
local fh = assert(io.open(dir .. "/multi_layer_dxf.lua", "r"))
local src = fh:read("*a")
fh:close()

-- Stubs for the VCarve API the creators touch (globals: the gadget chunk
-- sees them). The parameter-data stubs are plain tables that record every
-- field set; the ToolpathManager stubs capture the data table handed to
-- each Create* call and return a non-nil id (success).
PocketParameterData = setmetatable(
  { PROFILE_LAST = "profile_last" },
  { __call = function() return {} end })
DrillParameterData = setmetatable({}, { __call = function() return {} end })
ProfileParameterData = setmetatable(
  { CLIMB_DIRECTION = "climb" },
  { __call = function() return {} end })
last_pocket = nil
last_drill = nil
ToolpathManager = function()
  return {
    -- mgr:name, tool, nil, data, ... (colon call: self is arg 1)
    CreatePocketingToolpath = function(_, _, _, _, data)
      last_pocket = data
      return 1
    end,
    -- mgr:name, tool, data, ... (colon call: self is arg 1)
    CreateDrillingToolpath = function(_, _, _, data)
      last_drill = data
      return 1
    end,
  }
end
make_pos_data = function() return {} end
GeometrySelector = function() return {} end
-- make_pos_data (a gadget local) reads the material block; stub the
-- globals it uses so the creators can run.
MaterialBlock = function()
  return {
    Thickness = 10,
    MaterialBox = { BLC = { x = 0, y = 0 }, TRC = { z = 10 } },
  }
end
ToolpathPosData = setmetatable({}, { __call = function()
  return { SetHomePosition = function() end }
end })

local test = [[
  local fails = {}
  local function check(name, cond, detail)
    if cond then
      print("PASS " .. name)
    else
      table.insert(fails, name .. " :: " .. tostring(detail))
      print("FAIL " .. name .. " :: " .. tostring(detail))
    end
  end
  local tool = {}
  -- 1. Blind drill: StartDepthFormula "z - (floor + cut)".
  local ok = create_drill("t", "P__DRILL_D2.25_D1.55_START1.50",
                          2.0, 1.55, tool, 2.0, 6.45)
  check("blind drill sets StartDepthFormula",
        ok and last_drill.StartDepthFormula == "z - 8.000",
        last_drill and last_drill.StartDepthFormula)
  check("blind drill keeps numeric CutDepth",
        ok and last_drill.CutDepth == 1.55,
        last_drill and last_drill.CutDepth)
  -- 2. Through drill: CutDepthFormula "z", no StartDepthFormula.
  ok = create_drill("t", "P__DRILL_D3.00_THRU", 0, 9.5, tool, 2.0, 0.0)
  check("through drill sets CutDepthFormula z",
        ok and last_drill.CutDepthFormula == "z",
        last_drill and last_drill.CutDepthFormula)
  check("through drill has no StartDepthFormula",
        ok and last_drill.StartDepthFormula == nil,
        last_drill and last_drill.StartDepthFormula)
  -- 3. Old manifest (no floor_z): baked literals only.
  ok = create_drill("t", "P__DRILL_D2.25_D1.55", 2.0, 1.55, tool, 2.0, nil)
  check("drill without floor_z has no formulas",
        ok and last_drill.StartDepthFormula == nil
          and last_drill.CutDepthFormula == nil,
        "a formula was set")
  -- 4. Pocket: StartDepthFormula "z - (floor + cut)"; no ramp.
  ok = create_pocket("t", "P__POCKET_D6.50_START1.50",
                     2.0, 5.0, tool, 0.0, 3.0, false, nil)
  check("pocket sets StartDepthFormula",
        ok and last_pocket.StartDepthFormula == "z - 8.000",
        last_pocket and last_pocket.StartDepthFormula)
  check("pocket without bore does not ramp",
        ok and last_pocket.DoRamping == false
          and last_pocket.RampDistance == 10.0,
        tostring(last_pocket and last_pocket.DoRamping))
  -- 5. Facing: CutDepthFormula "z - floor", no StartDepthFormula.
  ok = create_pocket("t", "P__FACING", 0, 0.5, tool, 0.0, 9.5, true, nil)
  check("facing sets CutDepthFormula",
        ok and last_pocket.CutDepthFormula == "z - 9.500",
        last_pocket and last_pocket.CutDepthFormula)
  check("facing has no StartDepthFormula",
        ok and last_pocket.StartDepthFormula == nil,
        last_pocket and last_pocket.StartDepthFormula)
  -- 6. Bore (B21): ramps in with the hole diameter.
  ok = create_pocket("t", "P__DRILL_D2.25_D1.55_START1.50",
                     2.0, 1.55, tool, 0.0, 6.45, false, 2.25)
  check("bore sets StartDepthFormula",
        ok and last_pocket.StartDepthFormula == "z - 8.000",
        last_pocket and last_pocket.StartDepthFormula)
  check("bore ramps with the hole diameter",
        ok and last_pocket.DoRamping == true
          and last_pocket.RampDistance == 2.25,
        tostring(last_pocket and last_pocket.RampDistance))
  -- 7. Pocket without floor_z: baked literals only.
  ok = create_pocket("t", "P__POCKET_D6.50", 2.0, 5.0, tool, 0.0,
                     nil, false, nil)
  check("pocket without floor_z has no formulas",
        ok and last_pocket.StartDepthFormula == nil
          and last_pocket.CutDepthFormula == nil,
        "a formula was set")
  if #fails > 0 then
    print(#fails .. " failed")
    os.exit(1)
  end
  print("all gadget B21/B22 checks passed")
]]

local chunk, err = load(src .. "\n" .. test, "multi_layer_dxf.lua+test")
if not chunk then
  print("LOAD FAILED: " .. tostring(err))
  os.exit(1)
end
chunk()
