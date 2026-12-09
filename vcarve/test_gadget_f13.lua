-- F13 gadget test: loads multi_layer_dxf.lua with stubbed VCarve
-- constructors and asserts apply_step_overcut extends a pocket's
-- vectors across the shared edge by the manifest overcut amount and
-- nowhere else. Run from the repo root:
--   lua5.4 vcarve/test_gadget_f13.lua
-- Exit 0 only if every check passes. The gadget file never calls
-- main() itself (VCarve's host does), so loading it only defines
-- functions; the test block appended below runs in the same chunk
-- and can call the locals. VCarve itself cannot run on this VM, so
-- this test + the manifest/DXF evidence is the proof; the live
-- VCarve check (run the stepped part's manifest and confirm the
-- step corner cuts clean) is Brandon's. Case 8 is the V4.26
-- real-part circles case from test/f13_step_circles.step: the
-- shallow blue disc is one full-circle span, and its whole
-- boundary is the deeper annulus pocket's island loop.

local dir = arg[0]:match("^(.*)/[^/]*$") or "."
local fh = assert(io.open(dir .. "/multi_layer_dxf.lua", "r"))
local src = fh:read("*a")
fh:close()

-- Stubs for the VCarve API apply_step_overcut touches. Point2D is a
-- plain table; spans record their geometry (arcs also carry centre /
-- radius / ccw so the test can read them back); Contour records the
-- appended spans in order; CreateCadContour wraps a Contour; the
-- layer stub holds objects in a list.
Point2D = function(x, y) return { x = x, y = y } end

local function dist2(ax, ay, bx, by)
  local dx, dy = ax - bx, ay - by
  return math.sqrt(dx * dx + dy * dy)
end

LineSpan = function(p1, p2)
  return { IsLineType = true, IsArcType = false,
           StartPoint2D = p1, EndPoint2D = p2 }
end

ArcSpan = function(p1, p2, a3, a4)
  local sp = { IsLineType = false, IsArcType = true,
               StartPoint2D = p1, EndPoint2D = p2 }
  if a4 ~= nil then
    -- (start, end, centre, ccw) form.
    sp.centre = a3
    sp.ccw = a4
    sp.radius = dist2(p1.x, p1.y, a3.x, a3.y)
    local a0 = math.atan2(p1.y - a3.y, p1.x - a3.x)
    local a1 = math.atan2(p2.y - a3.y, p2.x - a3.x)
    local sweep
    if a4 then
      sweep = (a1 - a0) % (2 * math.pi)
      if sweep == 0 then sweep = 2 * math.pi end
    else
      sweep = -((a0 - a1) % (2 * math.pi))
      if sweep == 0 then sweep = -2 * math.pi end
    end
    local am = a0 + sweep / 2
    sp.mid = { x = a3.x + sp.radius * math.cos(am),
               y = a3.y + sp.radius * math.sin(am) }
  else
    -- (start, end, pt_on_arc) form: centre is the circumcentre.
    sp.mid = a3
    local d = 2 * (p1.x * (a3.y - p2.y) + a3.x * (p2.y - p1.y)
                   + p2.x * (p1.y - a3.y))
    local ux = ((p1.x * p1.x + p1.y * p1.y) * (a3.y - p2.y)
      + (a3.x * a3.x + a3.y * a3.y) * (p2.y - p1.y)
      + (p2.x * p2.x + p2.y * p2.y) * (p1.y - a3.y)) / d
    local uy = ((p1.x * p1.x + p1.y * p1.y) * (p2.x - a3.x)
      + (a3.x * a3.x + a3.y * a3.y) * (p1.x - p2.x)
      + (p2.x * p2.x + p2.y * p2.y) * (a3.x - p1.x)) / d
    sp.centre = { x = ux, y = uy }
    sp.radius = dist2(p1.x, p1.y, ux, uy)
    local cross = (p1.x - ux) * (a3.y - uy) - (p1.y - uy) * (a3.x - ux)
    sp.ccw = cross > 0
  end
  sp.GetControlPointPosition = function(_, _) return sp.mid end
  return sp
end

Contour = function(_tol)
  local c = { spans = {}, IsOpen = false, IsCCW = true }
  c.AppendPoint = function(_, pt) c.start_pt = pt return true end
  c.AppendSpan = function(_, sp)
    table.insert(c.spans, sp)
    return true
  end
  c.GetHeadPosition = function(_)
    if #c.spans == 0 then return nil end
    return 1
  end
  c.GetNext = function(_, pos)
    if pos > #c.spans then return nil, nil end
    local nxt = pos + 1
    if nxt > #c.spans then nxt = nil end
    return c.spans[pos], nxt
  end
  return c
end

CreateCadContour = function(ctr)
  return { ctr = ctr,
           GetContour = function(self) return self.ctr end }
end

function make_layer(objects)
  local layer = { objects = objects }
  layer.GetHeadPosition = function(_)
    if #layer.objects == 0 then return nil end
    return 1
  end
  layer.GetNext = function(_, pos)
    if pos > #layer.objects then return nil, nil end
    local nxt = pos + 1
    if nxt > #layer.objects then nxt = nil end
    return layer.objects[pos], nxt
  end
  layer.AddObject = function(_, obj, _sheet)
    table.insert(layer.objects, obj)
  end
  layer.RemoveObject = function(_, obj)
    for i, o in ipairs(layer.objects) do
      if o == obj then
        table.remove(layer.objects, i)
        return obj
      end
    end
    return nil
  end
  return layer
end

-- Read a contour's spans back as plain tables.
function read_spans(ctr)
  local out = {}
  local pos = ctr:GetHeadPosition()
  while pos ~= nil do
    local sp
    sp, pos = ctr:GetNext(pos)
    local e = { line = sp.IsLineType,
      x1 = sp.StartPoint2D.x, y1 = sp.StartPoint2D.y,
      x2 = sp.EndPoint2D.x, y2 = sp.EndPoint2D.y }
    if sp.IsArcType then
      e.centre, e.radius, e.ccw, e.mid =
        sp.centre, sp.radius, sp.ccw, sp.mid
    end
    table.insert(out, e)
  end
  return out
end

function has_span(spans, x1, y1, x2, y2, tol)
  tol = tol or 0.001
  for _, s in ipairs(spans) do
    if s.line and math.abs(s.x1 - x1) <= tol and math.abs(s.y1 - y1) <= tol
        and math.abs(s.x2 - x2) <= tol and math.abs(s.y2 - y2) <= tol then
      return true
    end
  end
  return false
end

function bounds(spans)
  local minx, miny, maxx, maxy = 1e9, 1e9, -1e9, -1e9
  for _, s in ipairs(spans) do
    minx = math.min(minx, s.x1, s.x2)
    miny = math.min(miny, s.y1, s.y2)
    maxx = math.max(maxx, s.x1, s.x2)
    maxy = math.max(maxy, s.y1, s.y2)
  end
  return minx, miny, maxx, maxy
end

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
  local function approx(a, b, tol) return math.abs(a - b) <= (tol or 0.001) end

  -- 0. The # overcut line from the real stepped-part manifest
  -- parses to the shape apply_step_overcut takes.
  local oc_layer, oc = parse_overcut_line(
    "POCKET_D3.00|into=POCKET_D6.00|L:-21.825,5.000,1.825,5.000,3.175")
  check("parse: layer + into + one line segment",
        oc_layer == "POCKET_D3.00" and oc ~= nil
          and #oc.into == 1 and oc.into[1] == "POCKET_D6.00"
          and #oc.segs == 1 and oc.segs[1].kind == "L"
          and approx(oc.segs[1].x1, -21.825)
          and approx(oc.segs[1].x2, 1.825)
          and approx(oc.segs[1].ext, 3.175),
        oc_layer)
  local bad_layer, bad_oc = parse_overcut_line("POCKET_D3.00|into=POCKET_D6.00")
  check("parse: a line with no segments parses to nil",
        bad_layer == nil and bad_oc == nil, tostring(bad_layer))

  -- 1. The stepped part: shallow pocket sharing its y=5 edge with
  -- the deeper pocket, plus the untouched control pocket, on one
  -- layer. The manifest overcut covers the middle of the shared
  -- edge only (shortened by one tool radius at each end).
  local function rect_ctr(x0, y0, x1, y1)
    local c = Contour(0.0)
    c:AppendSpan(LineSpan(Point2D(x0, y0), Point2D(x1, y0)))
    c:AppendSpan(LineSpan(Point2D(x1, y0), Point2D(x1, y1)))
    c:AppendSpan(LineSpan(Point2D(x1, y1), Point2D(x0, y1)))
    c:AppendSpan(LineSpan(Point2D(x0, y1), Point2D(x0, y0)))
    return c
  end
  local shallow = rect_ctr(-25, 5, 5, 17)
  local control = rect_ctr(13, 5, 25, 17)
  local layer = make_layer({
    CreateCadContour(shallow), CreateCadContour(control) })
  local changed, diag = apply_step_overcut(layer, oc)
  check("stepped pocket: one contour rebuilt, clean",
        changed == 1 and diag == nil,
        "changed=" .. tostring(changed) .. " diag=" .. tostring(diag))
  -- The rebuilt contour is the one with 8 spans (4 + 2 for the
  -- spliced bulge); the control still has its 4.
  local rebuilt, kept = nil, nil
  for _, obj in ipairs(layer.objects) do
    local sp = read_spans(obj:GetContour())
    if #sp == 8 then rebuilt = sp
    elseif #sp == 4 then kept = sp end
  end
  check("stepped pocket: rebuilt contour has 8 spans",
        rebuilt ~= nil, "no 8-span contour on the layer")
  check("stepped pocket: bulge outer edge at y=1.825 (5 - 3.175)",
        rebuilt ~= nil and has_span(rebuilt, -21.825, 1.825, 1.825, 1.825),
        "outer edge missing")
  check("stepped pocket: bulge sides are vertical at the interval ends",
        rebuilt ~= nil
          and has_span(rebuilt, -21.825, 5, -21.825, 1.825)
          and has_span(rebuilt, 1.825, 1.825, 1.825, 5),
        "side missing")
  check("stepped pocket: unshared shoulders kept on y=5",
        rebuilt ~= nil
          and has_span(rebuilt, -25, 5, -21.825, 5)
          and has_span(rebuilt, 1.825, 5, 5, 5),
        "shoulder missing")
  check("stepped pocket: other three edges intact",
        rebuilt ~= nil
          and has_span(rebuilt, 5, 5, 5, 17)
          and has_span(rebuilt, 5, 17, -25, 17)
          and has_span(rebuilt, -25, 17, -25, 5),
        "edge missing")
  local mnx, mny, mxx, mxy = bounds(rebuilt or {})
  check("stepped pocket: extends nowhere else (x in [-25,5], y >= 1.825)",
        rebuilt ~= nil and approx(mnx, -25) and approx(mxx, 5)
          and approx(mny, 1.825) and approx(mxy, 17),
        string.format("bounds %.3f,%.3f %.3f,%.3f", mnx, mny, mxx, mxy))
  check("control pocket: untouched (same 4 spans)",
        kept ~= nil and has_span(kept, 13, 5, 25, 5)
          and has_span(kept, 25, 5, 25, 17)
          and has_span(kept, 25, 17, 13, 17)
          and has_span(kept, 13, 17, 13, 5),
        "control changed")

  -- 2. Applying twice is a no-op (rough + finish share the layer):
  -- the bulged spans no longer match the manifest segment.
  changed, diag = apply_step_overcut(layer, oc)
  check("second application is a no-op",
        changed == 0 and diag == nil,
        "changed=" .. tostring(changed) .. " diag=" .. tostring(diag))

  -- 3. No overcut: the vector set is unchanged.
  local layer2 = make_layer({ CreateCadContour(rect_ctr(-25, 5, 5, 17)) })
  changed, diag = apply_step_overcut(layer2, { into = {}, segs = {} })
  local sp2 = read_spans(layer2.objects[1]:GetContour())
  check("no overcut input leaves the vectors unchanged",
        changed == 0 and diag == nil and #sp2 == 4,
        "changed=" .. tostring(changed) .. " spans=" .. #sp2)

  -- 4. A segment matching no vector is reported, not fatal.
  changed, diag = apply_step_overcut(layer2,
    { into = { "P-deep" }, segs = { { kind = "L",
      x1 = 100, y1 = 100, x2 = 110, y2 = 100, ext = 3.175 } } })
  check("unmatched segment is reported, nothing rebuilt",
        changed == 0 and diag ~= nil
          and diag:find("matched no vector") ~= nil,
        "changed=" .. tostring(changed) .. " diag=" .. tostring(diag))

  -- 5. Arc overcut (whole-or-nothing): D-shaped pocket, the arc
  -- shared with the crescent above it. The bulge's outer edge is
  -- an arc of the same centre, radius 10 + 3.175.
  local function d_ctr()
    local c = Contour(0.0)
    c:AppendSpan(LineSpan(Point2D(0, 0), Point2D(20, 0)))
    c:AppendSpan(ArcSpan(Point2D(20, 0), Point2D(0, 0),
                         Point2D(10, 10)))
    return c
  end
  local layer3 = make_layer({ CreateCadContour(d_ctr()) })
  changed, diag = apply_step_overcut(layer3,
    { into = { "P-deep" }, segs = { { kind = "A",
      x1 = 20, y1 = 0, x2 = 0, y2 = 0,
      cx = 10, cy = 0, r = 10, ext = 3.175 } } })
  local sp3 = read_spans(layer3.objects[1]:GetContour())
  local arc3 = nil
  for _, s in ipairs(sp3) do if not s.line then arc3 = s end end
  check("arc overcut: one contour rebuilt, clean",
        changed == 1 and diag == nil,
        "changed=" .. tostring(changed) .. " diag=" .. tostring(diag))
  check("arc overcut: outer arc radius 13.175, same centre",
        arc3 ~= nil and approx(arc3.radius, 13.175)
          and approx(arc3.centre.x, 10) and approx(arc3.centre.y, 0),
        arc3 and ("radius=" .. tostring(arc3.radius)))
  check("arc overcut: outer arc mid at (10, 13.175)",
        arc3 ~= nil and approx(arc3.mid.x, 10)
          and approx(arc3.mid.y, 13.175),
        arc3 and ("mid=" .. arc3.mid.x .. "," .. arc3.mid.y))
  check("arc overcut: side lines reach the pushed endpoints",
        has_span(sp3, 20, 0, 23.175, 0)
          and has_span(sp3, -3.175, 0, 0, 0),
        "side missing")
  check("arc overcut: straight edge untouched",
        has_span(sp3, 0, 0, 20, 0), "straight edge changed")
  changed, diag = apply_step_overcut(layer3,
    { into = { "P-deep" }, segs = { { kind = "A",
      x1 = 20, y1 = 0, x2 = 0, y2 = 0,
      cx = 10, cy = 0, r = 10, ext = 3.175 } } })
  check("arc second application is a silent no-op",
        changed == 0 and diag == nil,
        "changed=" .. tostring(changed) .. " diag=" .. tostring(diag))

  -- 6. Arc NOT shared: the same D pocket, only the straight edge
  -- overcut (deeper region below it). The arc stays radius 10 and
  -- the straight edge bulges down to y=-3.175.
  local layer4 = make_layer({ CreateCadContour(d_ctr()) })
  changed, diag = apply_step_overcut(layer4,
    { into = { "P-deep" }, segs = { { kind = "L",
      x1 = 0, y1 = 0, x2 = 20, y2 = 0, ext = 3.175 } } })
  local sp4 = read_spans(layer4.objects[1]:GetContour())
  local arc4 = nil
  for _, s in ipairs(sp4) do if not s.line then arc4 = s end end
  local _, mny4 = bounds(sp4)
  check("arc not shared: line bulges to y=-3.175, arc stays r=10",
        changed == 1 and diag == nil and approx(mny4, -3.175)
          and arc4 ~= nil and approx(arc4.radius, 10),
        "changed=" .. tostring(changed) .. " miny=" .. tostring(mny4)
          .. " radius=" .. tostring(arc4 and arc4.radius))
  -- 7. The real machined case (v31 machined job): POCKET_D5.00's
  -- y=18 edge is shared with the THROUGH_CUT slot above it, and
  -- the pocket's top-left has a notch whose wall is at x=-22. The
  -- TS computes this overcut but drops it — its variable-offset
  -- ring retraces where the interval end (-26.762) lands on the
  -- notch wall's offset (-26.763). The gadget bulges the OUTLINE,
  -- not a ring, so it does not hit that pathology: the bulge sits
  -- inside the through-cut rectangle and the outline stays simple.
  local machined = Contour(0.0)
  machined:AppendSpan(LineSpan(Point2D(-45, 18), Point2D(-45, -20)))
  machined:AppendSpan(LineSpan(Point2D(-45, -20), Point2D(15, -20)))
  machined:AppendSpan(LineSpan(Point2D(15, -20), Point2D(15, 20)))
  machined:AppendSpan(LineSpan(Point2D(15, 20), Point2D(-22, 20)))
  machined:AppendSpan(LineSpan(Point2D(-22, 20), Point2D(-22, 18)))
  machined:AppendSpan(LineSpan(Point2D(-22, 18), Point2D(-45, 18)))
  local layer5 = make_layer({ CreateCadContour(machined) })
  local oc5_layer, oc5 = parse_overcut_line(
    "POCKET_D5.00|into=THROUGH_CUT|L:-26.762,18.000,-40.237,18.000,4.763")
  check("machined: manifest line parses",
        oc5_layer == "POCKET_D5.00" and oc5 ~= nil
          and #oc5.segs == 1 and approx(oc5.segs[1].ext, 4.763),
        oc5_layer)
  changed, diag = apply_step_overcut(layer5, oc5)
  local sp5 = read_spans(layer5.objects[1]:GetContour())
  local mnx5, mny5, mxx5, mxy5 = bounds(sp5)
  check("machined: one contour rebuilt, clean",
        changed == 1 and diag == nil,
        "changed=" .. tostring(changed) .. " diag=" .. tostring(diag))
  check("machined: bulge outer edge at y=22.763 (18 + 4.763)",
        has_span(sp5, -26.762, 22.763, -40.237, 22.763),
        "outer edge missing")
  check("machined: bulge stays inside the through-cut (x in [-48,-22], y <= 26)",
        approx(mnx5, -45) and approx(mxx5, 15)
          and approx(mny5, -20) and approx(mxy5, 22.763),
        string.format("bounds %.3f,%.3f %.3f,%.3f", mnx5, mny5, mxx5, mxy5))
  check("machined: notch wall and top edge intact",
        has_span(sp5, 15, 20, -22, 20)
          and has_span(sp5, -22, 20, -22, 18),
        "notch changed")

  -- 8. The real concentric-circles part
  -- (test/f13_step_circles.step): POCKET_D3.00 carries the shallow
  -- blue disc (centre (-25,0), r=15) and the control pocket
  -- (centre (25,15), r=14). The blue circle is the island loop of
  -- the deeper annulus pocket POCKET_D6.00 (r=15..25), so the
  -- whole full-circle span overcuts. With EM9.53 the extension is
  -- one tool radius, 4.763 mm after manifest rounding, pushing the
  -- blue outline to r=19.763 — still inside the annulus far wall
  -- at r=25. A DXF CIRCLE imports as one closed arc span whose
  -- start and end coincide and whose midpoint is opposite; the
  -- gadget must grow that span, not shrink it or add degenerate
  -- side lines.
  local blue = Contour(0.0)
  blue:AppendSpan(ArcSpan(Point2D(-10, 0), Point2D(-10, 0),
                          Point2D(-25, 0), true))
  local circles_control = Contour(0.0)
  circles_control:AppendSpan(ArcSpan(Point2D(39, 15), Point2D(39, 15),
                                     Point2D(25, 15), true))
  local layer6 = make_layer({
    CreateCadContour(blue), CreateCadContour(circles_control) })
  local oc6_layer, oc6 = parse_overcut_line(
    "POCKET_D3.00|into=POCKET_D6.00|"
      .. "A:-10.000,0.000,-10.000,0.000,-25.000,0.000,15.000,4.763")
  check("circles: real-part manifest line parses",
        oc6_layer == "POCKET_D3.00" and oc6 ~= nil
          and #oc6.into == 1 and oc6.into[1] == "POCKET_D6.00"
          and #oc6.segs == 1 and oc6.segs[1].kind == "A"
          and approx(oc6.segs[1].cx, -25)
          and approx(oc6.segs[1].r, 15)
          and approx(oc6.segs[1].ext, 4.763),
        oc6_layer)
  changed, diag = apply_step_overcut(layer6, oc6)
  check("circles: blue disc rebuilt once, clean",
        changed == 1 and diag == nil,
        "changed=" .. tostring(changed) .. " diag=" .. tostring(diag))
  local blue_spans, control_spans = nil, nil
  for _, obj in ipairs(layer6.objects) do
    local sp = read_spans(obj:GetContour())
    if #sp == 1 and not sp[1].line and approx(sp[1].centre.x, -25) then
      blue_spans = sp
    elseif #sp == 1 and not sp[1].line and approx(sp[1].centre.x, 25) then
      control_spans = sp
    end
  end
  check("circles: blue outline is one full arc at r=19.763",
        blue_spans ~= nil and approx(blue_spans[1].radius, 19.763)
          and approx(blue_spans[1].centre.y, 0)
          and approx(blue_spans[1].x1, -5.237)
          and approx(blue_spans[1].y1, 0)
          and approx(blue_spans[1].x2, -5.237)
          and approx(blue_spans[1].y2, 0)
          and approx(blue_spans[1].mid.x, -44.763)
          and approx(blue_spans[1].mid.y, 0),
        blue_spans and ("radius=" .. tostring(blue_spans[1].radius)
          .. " spans=" .. #blue_spans))
  check("circles: pushed outline stays inside annulus far wall r=25",
        blue_spans ~= nil and blue_spans[1].radius < 25,
        blue_spans and tostring(blue_spans[1].radius))
  check("circles: control pocket untouched at r=14",
        control_spans ~= nil and approx(control_spans[1].radius, 14)
          and approx(control_spans[1].centre.y, 15)
          and approx(control_spans[1].x1, 39)
          and approx(control_spans[1].mid.x, 11),
        control_spans and tostring(control_spans[1].radius))
  changed, diag = apply_step_overcut(layer6, oc6)
  check("circles: second application is a silent no-op",
        changed == 0 and diag == nil,
        "changed=" .. tostring(changed) .. " diag=" .. tostring(diag))
  if #fails > 0 then
    print(#fails .. " failed")
    os.exit(1)
  end
  print("all gadget F13 checks passed")
]]

local chunk, err = load(src .. "\n" .. test, "multi_layer_dxf.lua+test")
if not chunk then
  print("LOAD FAILED: " .. tostring(err))
  os.exit(1)
end
chunk()
