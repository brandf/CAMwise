// The config + library validators — a port of mldxf_config.py
// (V2.3), with the rules intact.
//
// The operator's real setup lives outside the repo, in a home
// directory resolved by resolveHome (MLDXF_HOME wins, else
// %APPDATA%\multi_layer_dxf on Windows, else
// ~/.config/multi_layer_dxf) — never from the current working
// directory. Four files live there (the repo ships
// *.example.json templates; initHome copies them in):
// machine.json, tools.json, clamps.json, preferences.json.
//
// Validation is strict and loud, following the V1 rule: a bad
// config is a hard error, never a silent default. Every loader
// throws CamwiseError("config_error") — or
// "home_not_initialized" when the message names `camwise init`
// (config_error_name, mirroring mldxf.py) — on any invalid
// input, including unknown or misspelled keys (a typo must not
// silently drop a setting), a missing file (which names the
// exact `camwise init` command that creates the home), bad
// JSON, and every cross-check in the Python module.
//
// Two checks are deliberately NOT load-time, because they depend
// on a pairing that can change after load: assertRealTTrack
// (placeholder T-track loads fine but guides must refuse it)
// and checkClampMountable (a clamp with t_track: true but no
// real slot is an error at guide time, not at load). Call them
// at guide time.
//
// Inventory is advisory, not constraining: preferences.json may
// carry inventory_mode: "advisory" — the only value accepted —
// and nothing here hard-fails a plan on an unowned tool.
// tools.json may be empty (an empty file, [], or {"tools": []}),
// meaning "no inventory recorded yet"; a MISSING tools.json is
// still an error with the init hint — missing is not empty.
//
// The --config file is validated with the same rules as
// preferences.json (it is the same file shape —
// config.example.json is the template for both). resolveConfig
// builds the ResolvedConfig the stages run with: code defaults
// + the --config file + CLI flags, with the z_zero precedence
// (--config file → home preferences → "top").

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CamwiseError } from "./errors.ts";
import type {
  ClampEntry,
  ClampMethod,
  ClampsFile,
  CutDirection,
  GrainDirection,
  PartGrain,
  HomePaths,
  Machine,
  MachineSlot,
  Preferences,
  ResolvedConfig,
  RunConfig,
  FlipProbeConfig,
  StockProbeConfig,
  ToolplanConfig,
  ZZero,
} from "./config.ts";
import type { ToolEntry, ToolsFile } from "./tools.ts";
import { isFluteDirection } from "./tools.ts";
import {
  validateHolderDims,
  validateToolCribEntry,
  validateToolOverride,
  type ToolCrib,
} from "./tool_crib.ts";
import { parseThreadSpec } from "./thread_milling.ts";
import {
  validateChiploadOverrides,
  validateMachineLimits,
  validateMaterialClass,
} from "./feeds_speeds.ts";

export const INCH_TO_MM = 25.4;

/** A tool id's diameter is written to two decimals (EM3.17 is
 * the 3.175 mm 1/8 in tool); anything within this of the id is
 * a match. */
export const DIA_TOLERANCE_MM = 0.01;

export const MACHINE_FILENAME = "machine.json";
export const TOOLS_FILENAME = "tools.json";
export const CLAMPS_FILENAME = "clamps.json";
export const PREFERENCES_FILENAME = "preferences.json";

/** Example file (shipped in the repo, next to mldxf_config.py
 * in the main tree — the worktree carries the same files) ->
 * home file. The repo root is passed to initHome; it defaults
 * to the current working directory's repo (the CLI passes its
 * own root). */
export const EXAMPLES: Record<string, string> = {
  "machine.example.json": MACHINE_FILENAME,
  "tools.example.json": TOOLS_FILENAME,
  "clamps.example.json": CLAMPS_FILENAME,
  "preferences.example.json": PREFERENCES_FILENAME,
};

const INIT_HINT = "run 'camwise init' to create it from the shipped examples";

/** The native post-processors (V3.6/V3.8) — the ids `camwise
 * gcode` accepts. The AUTHORITY is the TS registry
 * (ts/posts/index.ts POSTS); this list mirrors it so `camwise
 * machine validate` can reject a typo at save time instead of
 * failing at post time. */
export const KNOWN_POST_PROCESSORS = ["masso-mm", "masso-inch", "grbl", "template"] as const;

/** Map a config validation failure onto the CLI error name
 * (mldxf.py config_error_name): a missing file/home (the
 * message names `camwise init`) is home_not_initialized;
 * anything else is config_error. */
export function configErrorName(message: string): "config_error" | "home_not_initialized" {
  return message.includes("camwise init")
    ? "home_not_initialized"
    : "config_error";
}

/** Throw the config failure as a CamwiseError with the mapped
 * name. */
function configFail(message: string): never {
  throw new CamwiseError(configErrorName(message), message, 1);
}

/** Throw a guide-time refusal as a CamwiseError with the names
 * mldxf_guides.main() maps ConfigError to: a message containing
 * "placeholders" is t_track_placeholder, anything else is
 * clamp_no_slot. (Both refusal messages below contain
 * "placeholders", so both map to t_track_placeholder in
 * practice.) The guides layer used to carry its own copies of
 * these checks; they live here now, so there is one definition
 * (the V4.7/V4.8 merge dedup, Nov 27). */
function guidesErrorName(message: string): "t_track_placeholder" | "clamp_no_slot" {
  return message.includes("placeholders") ? "t_track_placeholder" : "clamp_no_slot";
}

function guidesFail(message: string): never {
  throw new CamwiseError(guidesErrorName(message), message, 1);
}

// ---------------------------------------------------------------- home

/** Return the library home directory (mldxf_config.py
 * resolve_home): MLDXF_HOME wins when set and non-blank; else
 * %APPDATA%\multi_layer_dxf on Windows (falling back to
 * ~/.config/multi_layer_dxf if APPDATA is unset); else
 * ~/.config/multi_layer_dxf. Never the current working
 * directory. */
export function resolveHome(): string {
  const override = process.env.MLDXF_HOME;
  if (override !== undefined && override.trim() !== "") {
    return override.startsWith("~") ? join(homedir(), override.slice(1)) : override;
  }
  if (process.platform === "win32") {
    const appdata = process.env.APPDATA;
    if (appdata !== undefined && appdata.trim() !== "") {
      return join(appdata, "multi_layer_dxf");
    }
  }
  return join(homedir(), ".config", "multi_layer_dxf");
}

/** The home directory layout (resolve_home / init_home). Jobs
 * live under <home>/jobs/; the four libraries are files
 * directly under the home. (HomePaths is defined in config.ts;
 * this function returns it.) */
export function homePaths(home?: string | null): HomePaths {
  const h = home ?? resolveHome();
  return {
    home: h,
    jobsDir: join(h, "jobs"),
    machineFile: join(h, MACHINE_FILENAME),
    toolsFile: join(h, TOOLS_FILENAME),
    clampsFile: join(h, CLAMPS_FILENAME),
    preferencesFile: join(h, PREFERENCES_FILENAME),
  };
}

// ---------------------------------------------------------------- helpers

function isInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

function isNum(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isObj(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Strict key check: unknown keys and missing required keys
 * fail. */
function checkKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  required: ReadonlySet<string>,
  where: string,
): void {
  if (!isObj(obj)) configFail(`${where}: expected an object, got ${typeof obj}`);
  const unknown = Object.keys(obj).filter((k) => !allowed.has(k)).sort();
  if (unknown.length > 0) {
    configFail(
      `${where}: unknown key(s): ${unknown.join(", ")} — check for a typo; unknown keys are rejected, never ignored`,
    );
  }
  const missing = [...required].filter((k) => !(k in obj)).sort();
  if (missing.length > 0) {
    configFail(`${where}: missing required key(s): ${missing.join(", ")}`);
  }
}

function requireStr(obj: Record<string, unknown>, key: string, where: string): string {
  const value = obj[key];
  if (typeof value !== "string" || value.trim() === "") {
    configFail(`${where}: '${key}' must be a non-empty string`);
  }
  return value as string;
}

function requireNum(
  obj: Record<string, unknown>,
  key: string,
  where: string,
  minimum?: number,
  exclusiveMinimum = false,
): number {
  const value = obj[key];
  if (!isNum(value)) {
    configFail(`${where}: '${key}' must be a number, got ${JSON.stringify(value)}`);
  }
  if (minimum !== undefined) {
    if (exclusiveMinimum && !(value > minimum)) {
      configFail(`${where}: '${key}' must be > ${minimum}, got ${value}`);
    }
    if (!exclusiveMinimum && !(value >= minimum)) {
      configFail(`${where}: '${key}' must be >= ${minimum}, got ${value}`);
    }
  }
  return value as number;
}

function requireVersion(
  obj: Record<string, unknown>,
  where: string,
  defaultValue?: number,
): number {
  if (!("version" in obj)) {
    if (defaultValue === undefined) {
      configFail(`${where}: missing required key: 'version'`);
    }
    return defaultValue as number;
  }
  const value = obj["version"];
  if (!isInt(value) || (value as number) < 1) {
    configFail(`${where}: 'version' must be an integer >= 1, got ${JSON.stringify(value)}`);
  }
  return value as number;
}

/** Read and parse a home file, or throw the named errors.
 * Missing file -> home_not_initialized with the init hint.
 * Bad JSON -> config_error carrying the parser's message.
 * Empty file -> null (callers decide whether empty is valid). */
function readJsonFile(home: string, filename: string): unknown {
  const path = join(home, filename);
  if (!existsSync(path)) {
    configFail(
      `${filename} not found in ${home} (expected at ${path}) — ${INIT_HINT}`,
    );
  }
  let text: string;
  try {
    text = readFileSync(path, "utf-8");
  } catch (e) {
    configFail(`${filename}: cannot be read: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (text!.trim() === "") return null;
  try {
    return JSON.parse(text!);
  } catch (e) {
    configFail(`${filename}: invalid JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
}

// ---------------------------------------------------------------- machine

const MACHINE_KEYS = new Set([
  "id", "name", "bed", "t_track", "controller", "default_material", "version", "post_processor",
]);
const BED_KEYS = new Set(["width_mm", "depth_mm"]);
const T_TRACK_KEYS = new Set(["slot_width_mm", "slots", "placeholder", "comment"]);
const SLOT_KEYS_X = new Set(["axis", "at_y_mm", "from_x_mm", "to_x_mm", "placeholder", "comment"]);
const SLOT_KEYS_Y = new Set(["axis", "at_x_mm", "from_y_mm", "to_y_mm", "placeholder", "comment"]);

interface CheckedSlot {
  axis: "x" | "y";
  fixed: number;
  span: [number, number];
  placeholder: boolean;
}

function validateSlot(
  slot: unknown,
  index: number,
  widthMm: number,
  depthMm: number,
  _slotWidthMm: number,
): CheckedSlot {
  const where = `machine.json: t_track.slots[${index}]`;
  if (!isObj(slot)) configFail(`${where}: expected an object`);
  const axis = (slot as Record<string, unknown>)["axis"];
  if (axis !== "x" && axis !== "y") {
    configFail(`${where}: 'axis' must be 'x' or 'y', got ${JSON.stringify(axis)}`);
  }
  const allowed = axis === "x" ? SLOT_KEYS_X : SLOT_KEYS_Y;
  const required =
    axis === "x"
      ? new Set(["axis", "at_y_mm", "from_x_mm", "to_x_mm"])
      : new Set(["axis", "at_x_mm", "from_y_mm", "to_y_mm"]);
  checkKeys(slot as Record<string, unknown>, allowed, required, where);
  if ("placeholder" in slot && typeof slot["placeholder"] !== "boolean") {
    configFail(`${where}: 'placeholder' must be true/false`);
  }
  if ("comment" in slot && typeof slot["comment"] !== "string") {
    configFail(`${where}: 'comment' must be a string`);
  }
  let fixed: number;
  let span: [number, number];
  if (axis === "x") {
    const at = requireNum(slot as Record<string, unknown>, "at_y_mm", where, 0);
    const frm = requireNum(slot as Record<string, unknown>, "from_x_mm", where, 0);
    const to = requireNum(slot as Record<string, unknown>, "to_x_mm", where, 0);
    if (at > depthMm) {
      configFail(`${where}: slot runs at y=${at} mm, outside the bed (depth ${depthMm} mm)`);
    }
    if (frm >= to) {
      configFail(`${where}: 'from_x_mm' (${frm}) must be < 'to_x_mm' (${to})`);
    }
    if (to > widthMm) {
      configFail(`${where}: slot runs to x=${to} mm, outside the bed (width ${widthMm} mm)`);
    }
    fixed = at;
    span = [frm, to];
  } else {
    const at = requireNum(slot as Record<string, unknown>, "at_x_mm", where, 0);
    const frm = requireNum(slot as Record<string, unknown>, "from_y_mm", where, 0);
    const to = requireNum(slot as Record<string, unknown>, "to_y_mm", where, 0);
    if (at > widthMm) {
      configFail(`${where}: slot runs at x=${at} mm, outside the bed (width ${widthMm} mm)`);
    }
    if (frm >= to) {
      configFail(`${where}: 'from_y_mm' (${frm}) must be < 'to_y_mm' (${to})`);
    }
    if (to > depthMm) {
      configFail(`${where}: slot runs to y=${to} mm, outside the bed (depth ${depthMm} mm)`);
    }
    fixed = at;
    span = [frm, to];
  }
  return { axis, fixed, span, placeholder: Boolean((slot as Record<string, unknown>)["placeholder"] ?? false) };
}

function validateTTrack(tTrack: unknown, widthMm: number, depthMm: number): CheckedSlot[] {
  const where = "machine.json: t_track";
  if (!isObj(tTrack)) configFail(`${where}: 't_track' must be an object`);
  checkKeys(tTrack, T_TRACK_KEYS, new Set(["slot_width_mm", "slots"]), where);
  const slotWidth = requireNum(tTrack, "slot_width_mm", where, 0, true);
  if ("placeholder" in tTrack && typeof tTrack["placeholder"] !== "boolean") {
    configFail(`${where}: 'placeholder' must be true/false`);
  }
  if ("comment" in tTrack && typeof tTrack["comment"] !== "string") {
    configFail(`${where}: 'comment' must be a string`);
  }
  const slots = tTrack["slots"];
  if (!Array.isArray(slots)) configFail(`${where}: 'slots' must be a list`);
  const checked = (slots as unknown[]).map((s, i) => validateSlot(s, i, widthMm, depthMm, slotWidth));
  // Two slots on the same axis overlap when their centrelines
  // are closer than one slot width AND their spans overlap.
  // Crossing slots (one x, one y) are a normal grid.
  for (let i = 0; i < checked.length; i++) {
    for (let j = i + 1; j < checked.length; j++) {
      const a = checked[i]!;
      const b = checked[j]!;
      if (a.axis !== b.axis) continue;
      if (Math.abs(a.fixed - b.fixed) >= slotWidth) continue;
      if (a.span[0] < b.span[1] && b.span[0] < a.span[1]) {
        configFail(
          `machine.json: t_track.slots[${i}] and slots[${j}] overlap — two ${a.axis}-axis slots ` +
            `at ${a.fixed} mm and ${b.fixed} mm with slot width ${slotWidth} mm`,
        );
      }
    }
  }
  return checked;
}

/** Load and validate machine.json from the home dir. A
 * placeholder T-track layout loads fine here — see
 * assertRealTTrack for the guide-time refusal. */
export function loadMachine(home?: string | null): Machine {
  const data = readJsonFile(home ?? resolveHome(), MACHINE_FILENAME);
  if (data === null) {
    configFail(`${MACHINE_FILENAME}: empty file — a machine profile is required; ${INIT_HINT}`);
  }
  if (!isObj(data)) configFail(`${MACHINE_FILENAME}: expected an object`);
  checkKeys(
    data,
    MACHINE_KEYS,
    new Set(["id", "name", "bed", "t_track", "controller", "version"]),
    "machine.json",
  );
  requireStr(data, "id", "machine.json");
  requireStr(data, "name", "machine.json");
  requireStr(data, "controller", "machine.json");
  requireVersion(data, "machine.json");
  const bed = data["bed"];
  if (!isObj(bed)) configFail("machine.json: bed: expected an object");
  checkKeys(bed, BED_KEYS, BED_KEYS, "machine.json: bed");
  const width = requireNum(bed, "width_mm", "machine.json: bed", 0, true);
  const depth = requireNum(bed, "depth_mm", "machine.json: bed", 0, true);
  validateTTrack(data["t_track"], width, depth);
  if ("default_material" in data && data["default_material"] !== null) {
    const mat = data["default_material"];
    if (typeof mat === "string") {
      if (!/^\d+(\.\d+)?x\d+(\.\d+)?x\d+(\.\d+)?$/.test(mat.trim())) {
        configFail(
          `machine.json: 'default_material' as a string must be 'WxDxT' in mm, got ${JSON.stringify(mat)}`,
        );
      }
    } else if (isObj(mat)) {
      checkKeys(
        mat,
        new Set(["width_mm", "depth_mm", "thickness_mm"]),
        new Set(["width_mm", "depth_mm", "thickness_mm"]),
        "machine.json: default_material",
      );
      for (const key of ["width_mm", "depth_mm", "thickness_mm"]) {
        requireNum(mat, key, "machine.json: default_material", 0, true);
      }
    } else {
      configFail(
        `machine.json: 'default_material' must be null, a 'WxDxT' string, or an object, got ${JSON.stringify(mat)}`,
      );
    }
  }
  // V3.8: the machine profile names the post. Absent or null =
  // no selection; a present value must name one of the known
  // native posts. An unknown name is a loud validation error
  // here — never a silent fall-through to the default.
  if ("post_processor" in data && data["post_processor"] !== null) {
    const pp = data["post_processor"];
    if (typeof pp !== "string" || !(KNOWN_POST_PROCESSORS as readonly string[]).includes(pp)) {
      configFail(
        `machine.json: 'post_processor' must be one of ${KNOWN_POST_PROCESSORS.join(", ")}, got ${JSON.stringify(pp)}`,
      );
    }
  }
  return data as unknown as Machine;
}

/** Refuse placeholder T-track data — guide-time check (V2.9).
 * Raises when the T-track layout is a placeholder (any slot
 * flagged "placeholder": true, or the t_track object itself
 * flagged so), or when there are no slots at all. The refusal
 * is driven by the `placeholder` flag in the file, not
 * hardcoded: replacing the placeholder slots with measured
 * ones (and dropping the flag) makes the guides usable with no
 * code change. Never guess a slot position. */
export function assertRealTTrack(machine: Machine): void {
  const m = machine as unknown as Record<string, unknown>;
  if (!isObj(m) || !isObj(m["t_track"])) {
    configFail(
      "T-track slots are placeholders — measure your bed and replace the placeholder slots in machine.json with your real measurements",
    );
  }
  const tTrack = m["t_track"] as Record<string, unknown>;
  const slots = tTrack["slots"];
  if (!Array.isArray(slots) || slots.length === 0) {
    guidesFail(
      "T-track slots are placeholders — measure your bed and replace the placeholder slots in machine.json with your real measurements (no slots are defined yet)",
    );
  }
  if (tTrack["placeholder"] === true) {
    guidesFail(
      "T-track slots are placeholders — measure your bed and replace the placeholder slots in machine.json with your real measurements",
    );
  }
  for (let index = 0; index < slots.length; index++) {
    const slot = slots[index];
    if (isObj(slot) && slot["placeholder"] === true) {
      guidesFail(
        "T-track slots are placeholders — measure your bed and replace the placeholder slots in machine.json with " +
          `your real measurements (slot ${index} is a placeholder)`,
      );
    }
  }
}

// ---------------------------------------------------------------- tools

const TOOLS_FILE_KEYS = new Set(["version", "notes", "tools"]);

/** One tools.json entry = one crib entry (v428toolcrib):
 * the validation lives in tool_crib.ts, shared with the crib
 * loader; here the refusal maps to config_error (the legacy
 * loader's name), there to tool_crib_invalid. */
function validateTool(entry: Record<string, unknown>, where: string, keyId?: string): void {
  validateToolCribEntry(entry, where, configFail, keyId);
}

/** Load and validate tools.json from the home dir. Returns a
 * normalized {"version", "tools"} with one entry per owned tool
 * (entries in file order). Accepts the file as a list of
 * entries, as {"version", "tools": [...]}, or as {"version",
 * "tools": {id: entry}} (entries keyed by id). An empty
 * inventory is valid: an empty file, [], {}, or {"tools": []}
 * all mean "no inventory recorded yet". A *missing* file is an
 * error with the init hint — missing is not empty. */
export function loadTools(home?: string | null): ToolsFile {
  const data = readJsonFile(home ?? resolveHome(), TOOLS_FILENAME);
  if (data === null || data === undefined) return { version: 1, tools: [] };
  if (Array.isArray(data) && data.length === 0) return { version: 1, tools: [] };
  if (isObj(data) && Object.keys(data).length === 0) return { version: 1, tools: [] };
  let entries: unknown[];
  let keyed: Record<string, unknown> = {};
  let version = 1;
  if (Array.isArray(data)) {
    entries = data;
  } else if (isObj(data)) {
    checkKeys(data, TOOLS_FILE_KEYS, new Set(["tools"]), TOOLS_FILENAME);
    version = requireVersion(data, TOOLS_FILENAME, 1);
    const tools = data["tools"];
    if (Array.isArray(tools)) {
      entries = tools;
    } else if (isObj(tools)) {
      entries = [];
      keyed = tools;
    } else {
      configFail(`${TOOLS_FILENAME}: 'tools' must be a list of entries or an object keyed by id`);
    }
  } else {
    configFail(
      `${TOOLS_FILENAME}: expected a list of tool entries or an object with a 'tools' key, got ${typeof data}`,
    );
  }
  const seen = new Set<string>();
  const out: ToolEntry[] = [];
  entries!.forEach((entry, index) => {
    const where = `${TOOLS_FILENAME}[${index}]`;
    if (!isObj(entry)) configFail(`${where}: expected an object`);
    validateTool(entry, where);
    if (seen.has(entry["id"] as string)) {
      configFail(`${TOOLS_FILENAME}: duplicate tool id ${JSON.stringify(entry["id"])}`);
    }
    seen.add(entry["id"] as string);
    out.push(entry as unknown as ToolEntry);
  });
  for (const key of Object.keys(keyed).sort()) {
    const raw = keyed[key];
    const where = `${TOOLS_FILENAME}: tools[${JSON.stringify(key)}]`;
    if (!isObj(raw)) configFail(`${where}: expected an object`);
    const entry: Record<string, unknown> = { ...raw };
    if (!("id" in entry)) entry["id"] = key;
    validateTool(entry, where, key);
    if (seen.has(entry["id"] as string)) {
      configFail(`${TOOLS_FILENAME}: duplicate tool id ${JSON.stringify(entry["id"])}`);
    }
    seen.add(entry["id"] as string);
    out.push(entry as unknown as ToolEntry);
  }
  return { version, tools: out };
}

// ---------------------------------------------------------------- clamps

const CLAMP_METHODS = new Set(["t_track_clamp", "tape", "glue", "screw", "pin", "vise"]);
const CLAMP_CONTACT_TYPES = new Set(["top_down", "edge_push", "pin"]);
const CLAMP_KEYS = new Set([
  "id", "method", "footprint_mm", "keep_out_mm", "hold_force_n", "t_track", "count", "notes",
  "type", "lateral_capacity_n", "friction_mu",
]);
const CLAMPS_FILE_KEYS = new Set(["version", "clamps"]);

/** The mechanical contact type of a clamp entry: its explicit
 * `type` when recorded, else inferred from the method (`pin`
 * is a pin; anything else mounts as a top-down hold-down). */
export function clampContactType(entry: ClampEntry): "top_down" | "edge_push" | "pin" {
  const t = (entry as unknown as Record<string, unknown>)["type"];
  if (typeof t === "string") return t as "top_down" | "edge_push" | "pin";
  if (entry.method === "pin") return "pin";
  return "top_down";
}

function validateClamp(entry: Record<string, unknown>, where: string): void {
  checkKeys(
    entry,
    CLAMP_KEYS,
    new Set(["id", "method", "footprint_mm", "keep_out_mm", "t_track", "count"]),
    where,
  );
  requireStr(entry, "id", where);
  const method = entry["method"];
  if (typeof method !== "string" || !CLAMP_METHODS.has(method)) {
    configFail(
      `${where}: 'method' must be one of ${[...CLAMP_METHODS].sort().join(", ")}, got ${JSON.stringify(method)}`,
    );
  }
  const footprint = entry["footprint_mm"];
  if (
    !Array.isArray(footprint) ||
    footprint.length !== 2 ||
    !footprint.every((v) => isNum(v) && (v as number) > 0)
  ) {
    configFail(
      `${where}: 'footprint_mm' must be [width_mm, depth_mm] with both > 0, got ${JSON.stringify(footprint)}`,
    );
  }
  requireNum(entry, "keep_out_mm", where, 0);
  if (typeof entry["t_track"] !== "boolean") {
    configFail(`${where}: 't_track' must be true/false`);
  }
  const count = entry["count"];
  if (!isInt(count) || (count as number) < 0) {
    configFail(`${where}: 'count' must be an integer >= 0, got ${JSON.stringify(count)}`);
  }
  if (method === "t_track_clamp" && entry["t_track"] !== true) {
    configFail(
      `${where}: method is 't_track_clamp' but 't_track' is false — a T-track clamp mounts in a slot`,
    );
  }
  if ("hold_force_n" in entry) {
    requireNum(entry, "hold_force_n", where, 0, true);
  }
  if ("type" in entry && (typeof entry["type"] !== "string" || !CLAMP_CONTACT_TYPES.has(entry["type"]))) {
    configFail(
      `${where}: 'type' must be one of ${[...CLAMP_CONTACT_TYPES].sort().join(", ")}, got ${JSON.stringify(entry["type"])}`,
    );
  }
  if ("lateral_capacity_n" in entry) {
    requireNum(entry, "lateral_capacity_n", where, 0, true);
  }
  if ("friction_mu" in entry) {
    requireNum(entry, "friction_mu", where, 0, true);
    if (!((entry["friction_mu"] as number) <= 1.0)) {
      configFail(
        `${where}: 'friction_mu' must be <= 1.0, got ${JSON.stringify(entry["friction_mu"])}`,
      );
    }
  }
  if ("notes" in entry && typeof entry["notes"] !== "string") {
    configFail(`${where}: 'notes' must be a string`);
  }
}

/** Load and validate clamps.json from the home dir. Returns a
 * normalized {"version", "clamps"}. Accepts a list of entries
 * or {"version", "clamps": [...]}. An empty file means no
 * clamps recorded (valid, like tools); a missing file is an
 * error with the init hint. Note this does NOT check that a
 * `t_track` clamp has a slot to mount in — that is the
 * guide-time checkClampMountable, because the bed may change
 * after load. */
export function loadClamps(home?: string | null): ClampsFile {
  const data = readJsonFile(home ?? resolveHome(), CLAMPS_FILENAME);
  if (data === null || data === undefined) return { version: 1, clamps: [] };
  if (Array.isArray(data) && data.length === 0) return { version: 1, clamps: [] };
  if (isObj(data) && Object.keys(data).length === 0) return { version: 1, clamps: [] };
  let entries: unknown[];
  let version = 1;
  if (Array.isArray(data)) {
    entries = data;
  } else if (isObj(data)) {
    checkKeys(data, CLAMPS_FILE_KEYS, new Set(["clamps"]), CLAMPS_FILENAME);
    version = requireVersion(data, CLAMPS_FILENAME, 1);
    const clamps = data["clamps"];
    if (!Array.isArray(clamps)) {
      configFail(`${CLAMPS_FILENAME}: 'clamps' must be a list of entries`);
    }
    entries = clamps;
  } else {
    configFail(
      `${CLAMPS_FILENAME}: expected a list of clamp entries or an object with a 'clamps' key, got ${typeof data}`,
    );
  }
  const seen = new Set<string>();
  const out: ClampEntry[] = [];
  entries!.forEach((entry, index) => {
    const where = `${CLAMPS_FILENAME}[${index}]`;
    if (!isObj(entry)) configFail(`${where}: expected an object`);
    validateClamp(entry, where);
    if (seen.has(entry["id"] as string)) {
      configFail(`${CLAMPS_FILENAME}: duplicate clamp id ${JSON.stringify(entry["id"])}`);
    }
    seen.add(entry["id"] as string);
    out.push(entry as unknown as ClampEntry);
  });
  return { version, clamps: out };
}

/** Guide-time check: every T-track clamp has a real slot.
 * Raises naming the clamp when a clamp with `t_track: true`
 * has no real (non-placeholder) slot it can mount in —
 * because all slots are placeholders, or there are no slots
 * at all. Non-T-track methods need no slot and are never
 * checked here. */
export function checkClampMountable(clamps: ClampsFile, machine: Machine): void {
  const m = machine as unknown as Record<string, unknown>;
  if (!isObj(m) || !isObj(m["t_track"])) {
    configFail("check_clamp_mountable: expected the loaded machine dict from load_machine()");
  }
  const tTrack = m["t_track"] as Record<string, unknown>;
  const slots = tTrack["slots"];
  let realSlots: unknown[] = Array.isArray(slots)
    ? slots.filter((s) => isObj(s) && (s as Record<string, unknown>)["placeholder"] !== true)
    : [];
  if (tTrack["placeholder"] === true) realSlots = [];
  for (const clamp of clamps.clamps) {
    if (!clamp.t_track) continue;
    if (realSlots.length === 0) {
      guidesFail(
        `clamp ${JSON.stringify(clamp.id)} needs a T-track slot to mount in, but machine ` +
          `${JSON.stringify(machine.id)} has no real T-track slot — its slots are placeholders; ` +
          `measure your bed and replace them in machine.json`,
      );
    }
  }
}

// Re-export the slot type the machine validation uses (kept
// for callers that build machines in tests).
export type { MachineSlot };
export type { ClampMethod };

// ---------------------------------------------------------------- preferences

/** The orient-search penalty keys (orient_search.py
 * DEFAULT_PENALTIES — equivalent minutes; the config file may
 * override any of them, but when the section is present all
 * nine must be there). */
const ORIENT_PEN_KEYS = new Set([
  "flip", "hole_not_from_top", "no_plan", "pocket_not_from_top",
  "post_cnc_3d", "post_decision_needed", "post_drill_press",
  "post_hand_router", "post_router_table",
]);
/** The post-processing methods a post_method_overrides value
 * may name (mldxf_config.py _POST_METHODS). */
const POST_METHODS = new Set([
  "cnc_3d", "router_table", "hand_router", "drill_press", "decision_needed",
]);
/** The operation kinds a config-file `only` list may name. */
const ONLY_VALUES = new Set(["drill", "pocket", "profile"]);
const TOOLPLAN_TABS_KEYS = new Set(["enabled", "count", "length_mm", "thickness_mm"]);
const TOOLPLAN_KEYS = new Set([
  "max_plans", "standard_endmills_in", "standard_endmills_mm", "feed_mm_s",
  "plunge_mm_s", "spindle_rpm", "stepdown_mm", "stepover_pct", "tool_change_seconds",
  "max_overcut_mm_per_side",
  "tabs", "finish_allowance_mm", "finish_corners", "max_corner_radius_mm",
  "max_endmill_ratio", "max_endmill_floor_mm", "through_cut_flute", "tool_overrides",
  "material_class", "chipload_mm", "machine_limits", "holder",
  "adaptive_clearing", "adaptive_engagement_mm", "adaptive_feed_up_max",
  "rest_machining", "rest_threshold_mm3",
]);
const PREF_KEYS = new Set([
  "units", "gadget_mode", "clamp_margin_mm", "pin_diameter_mm", "pin_clearance_mm",
  "web_min_mm", "material", "grain_direction", "part_grain", "cut_direction", "stock_size_mm", "toolplan", "orientation_penalties",
  "orientation_tie_minutes", "inventory_mode", "min_tool_mm", "only", "tol_mm",
  "two_sided", "vcarve", "max_drill_mm", "post_method_overrides", "true_shape_nesting",
  "stock_probe", "flip_probe",
  "two_sided", "vcarve", "max_drill_mm", "post_method_overrides", "true_shape_nesting", "finish_boundary_raster",
  "finish_constant_scallop_mm", "chamfer", "countersink", "roundover", "dogbone_relief", "engraving", "thread_milling", "keyhole", "tslot", "dovetail", "fluting", "ogee", "cove", "bead", "thumbnail", "astragal", "ovolo", "scotia", "cavetto", "tonguegroove", "fingerjoint", "halflap", "rabbet", "bridle",
"finish_constant_scallop_mm", "chamfer", "countersink", "roundover", "dogbone_relief", "engraving", "thread_milling", "keyhole", "tslot", "dovetail", "fluting", "dado", "mortise", "tenon", "biscuit", "pocketscrew", "hingecup", "camlock", "shelfpin", "ventslot", "orringgroove", "kerfbend", "penciltrace", "waterline", "flowline", "peckdrill", "helicalbore", "trochoidalslot", "leadinout", "rampentry", "plungeroughing", "spiralfinish", "flatlandfinish", "commonline", "foldvgroove", "ogee", "cove", "bead", "thumbnail", "astragal", "ovolo", "scotia", "cavetto", "tonguegroove", "fingerjoint", "halflap", "bridle", "spotdrill", "reamerfinish", "rigidtapping", "onionskin",
]);
const VCARVE_KEYS = new Set(["gadget_mode", "material_thickness_from_step", "post_processor", "z_zero", "detect", "inlay"]);
const INLAY_KEYS = new Set(["glue_gap_mm", "start_depth_mm", "plug_stock_mm"]);
const CHAMFER_KEYS = new Set(["fly", "vbit_angle_deg", "vbit_dia_mm", "angle_tolerance_deg"]);
const DOGBONE_KEYS = new Set(["fly", "style", "max_overcut_mm"]);
const THREAD_MILLING_KEYS = new Set([
  "fly", "thread", "tool_dia_mm", "tool_pitch_mm", "tool_reach_mm",
  "thread_depth_mm", "hole_tolerance_mm",
]);
const ENGRAVING_KEYS = new Set(["fly", "vbit_angle_deg", "vbit_dia_mm", "angle_tolerance_deg", "ball_dia_mm", "endmill_dia_mm"]);
const KEYHOLE_KEYS = new Set(["fly", "cutter_dia_mm", "neck_dia_mm", "cutter_height_mm", "neck_length_mm"]);
const TSLOT_KEYS = new Set(["fly", "cutter_dia_mm", "neck_dia_mm", "cutter_height_mm", "neck_length_mm"]);
const DOVETAIL_KEYS = new Set(["fly", "cutter_dia_mm", "angle_deg", "cutter_height_mm"]);
const FLUTING_KEYS = new Set(["fly", "radius_mm"]);
const DADO_KEYS = new Set(["fly", "dia_mm", "shelf_thickness_mm"]);
const MORTISE_KEYS = new Set(["fly", "dia_mm", "tenon_thickness_mm", "tenon_width_mm", "tenon_length_mm"]);
const TENON_KEYS = new Set(["fly", "dia_mm", "mortise_width_mm", "mortise_length_mm", "mortise_depth_mm"]);
const BISCUIT_KEYS = new Set(["fly", "dia_mm", "biscuit_width_mm", "biscuit_length_mm", "biscuit_thickness_mm"]);
const POCKETSCREW_KEYS = new Set(["fly", "dia_mm", "screw_head_dia_mm", "screw_head_height_mm", "screw_shank_dia_mm", "screw_length_mm"]);
const HINGECUP_KEYS = new Set(["fly", "dia_mm", "hinge_cup_dia_mm", "hinge_cup_depth_mm", "hinge_pilot_spacing_mm", "hinge_pilot_dia_mm"]);
const CAMLOCK_KEYS = new Set(["fly", "dia_mm", "cam_dia_mm", "cam_depth_mm", "cam_bolt_dia_mm"]);
const SHELFPIN_KEYS = new Set(["fly", "dia_mm", "pin_dia_mm", "pin_length_mm"]);
const FOLDVGROOVE_KEYS = new Set(["fly", "vbit_angle_deg", "vbit_dia_mm", "angle_tolerance_deg", "fold_angle_deg"]);
const VENTSLOT_KEYS = new Set(["fly", "dia_mm", "required_open_area_mm2"]);
const ORRINGGROOVE_KEYS = new Set(["fly", "dia_mm", "ring_cross_section_mm", "ring_inner_dia_mm"]);
const KERFBEND_KEYS = new Set(["fly", "dia_mm", "bend_radius_mm", "bend_angle_deg"]);
const COMMONLINE_KEYS = new Set(["fly", "dia_mm"]);
const PENCILTRACE_KEYS = new Set(["fly", "ball_dia_mm", "raster_stepover_mm"]);
const WATERLINE_KEYS = new Set(["fly", "ball_dia_mm", "stepdown_mm", "raster_stepover_mm"]);
const FLOWLINE_KEYS = new Set(["fly", "ball_dia_mm", "stepover_mm", "raster_stepover_mm"]);
const PECKDRILL_KEYS = new Set(["fly", "dia_mm", "peck_increment_mm", "retract_mm"]);
const SPOTDRILL_KEYS = new Set(["fly", "dia_mm", "angle_deg", "spot_dia_mm"]);
const REAMERFINISH_KEYS = new Set(["fly", "dia_mm", "drill_dia_mm", "stock_mm"]);
const RIGIDTAPPING_KEYS = new Set(["fly", "thread", "tap_dia_mm", "tap_pitch_mm", "tap_reach_mm", "spindle_rpm", "thread_depth_mm", "hole_tolerance_mm"]);
const HELICALBORE_KEYS = new Set(["fly", "dia_mm", "pitch_mm"]);
const TROCHOIDALSLOT_KEYS = new Set(["fly", "dia_mm", "pitch_mm", "stepdown_mm"]);
const RAMPENTRY_KEYS = new Set(["fly", "dia_mm", "angle_deg", "stepdown_mm", "stepover_mm"]);
const PLUNGEROUGHING_KEYS = new Set(["fly", "dia_mm", "pitch_mm", "wall_allowance_mm", "floor_allowance_mm"]);
const SPIRALFINISH_KEYS = new Set(["fly", "dia_mm", "tool_kind", "stepover_mm", "stepdown_mm"]);
const FLATLANDFINISH_KEYS = new Set(["fly", "dia_mm", "tool_kind", "stepover_mm", "stepdown_mm"]);
const LEADINOUT_KEYS = new Set(["fly", "dia_mm", "radius_mm", "angle_deg", "overlap_mm"]);
const ONIONSKIN_KEYS = new Set(["fly", "dia_mm", "skin_mm"]);
const OGEE_KEYS = new Set(["fly", "dia_mm", "profile_width_mm", "profile_height_mm", "concave_radius_mm", "convex_radius_mm"]);
const COVE_KEYS = new Set(["fly", "dia_mm", "profile_width_mm", "profile_height_mm", "radius_mm"]);
const BEAD_KEYS = new Set(["fly", "dia_mm", "profile_width_mm", "profile_height_mm", "bead_radius_mm", "quirk_radius_mm"]);
const THUMBNAIL_KEYS = new Set(["fly", "dia_mm", "profile_width_mm", "profile_height_mm", "crown_a_mm", "crown_b_mm", "fillet_radius_mm"]);
const ASTRAGAL_KEYS = new Set(["fly", "dia_mm", "profile_width_mm", "profile_height_mm", "bead_radius_mm", "top_quirk_radius_mm", "bottom_quirk_radius_mm"]);
const OVOLO_KEYS = new Set(["fly", "dia_mm", "profile_width_mm", "profile_height_mm", "crown_radius_mm", "top_fillet_radius_mm", "bottom_fillet_radius_mm"]);
const SCOTIA_KEYS = new Set(["fly", "dia_mm", "profile_width_mm", "profile_height_mm", "scoop_radius_mm", "top_fillet_radius_mm", "bottom_fillet_radius_mm"]);
const CAVETTO_KEYS = new Set(["fly", "dia_mm", "profile_width_mm", "profile_height_mm", "arc_radius_mm", "bottom_fillet_radius_mm", "ledge_mm", "top_ledge_mm", "top_band_mm"]);
const TONGUEGROOVE_KEYS = new Set(["fly", "dia_mm", "profile_height_mm", "tongue_thickness_mm", "groove_width_mm", "tongue_protrusion_mm", "groove_depth_mm"]);
const FINGERJOINT_KEYS = new Set(["fly", "dia_mm", "profile_height_mm", "pin_thickness_mm", "socket_width_mm", "pin_protrusion_mm", "socket_depth_mm", "pin_count", "pitch_mm", "pin_centre_offset_mm", "socket_centre_offset_mm"]);
const HALFLAP_KEYS = new Set(["fly", "dia_mm", "profile_height_mm", "lower_thickness_mm", "upper_thickness_mm", "lower_length_mm", "upper_length_mm"]);
const RABBET_KEYS = new Set(["fly", "dia_mm", "profile_height_mm", "top_remaining_mm", "bottom_remaining_mm", "top_width_mm", "bottom_width_mm"]);
const BRIDLE_KEYS = new Set(["fly", "dia_mm", "profile_height_mm", "tenon_thickness_mm", "mortise_width_mm", "tenon_length_mm", "mortise_depth_mm", "tenon_segment_mm", "mortise_segment_mm", "corner_radius_mm"]);
const ROUNDOVER_KEYS = new Set(["fly", "ball_dia_mm", "scallop_mm", "radius_tolerance_mm", "radius_bit_radius_mm", "radius_bit_dia_mm", "prefer"]);
const Z_ZERO_VALUES = new Set(["top", "bottom"]);
const VCARVE_GADGET_MODES = new Set(["full", "check", "dxf", "manifest"]);

function validateOrientationPenalties(value: unknown, where: string): Record<string, number> {
  if (!isObj(value)) configFail(`${where}: 'orientation_penalties' must be an object`);
  checkKeys(value, ORIENT_PEN_KEYS, ORIENT_PEN_KEYS, where);
  const out: Record<string, number> = {};
  for (const key of Object.keys(value)) {
    out[key] = requireNum(value, key, where, 0);
  }
  return out;
}

function validateToolplan(value: unknown, where: string): Record<string, unknown> {
  if (!isObj(value)) configFail(`${where}: 'toolplan' must be an object`);
  checkKeys(value, TOOLPLAN_KEYS, new Set(), where);
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    const v = value[key];
    if (key === "standard_endmills_in" || key === "standard_endmills_mm") {
      if (!Array.isArray(v) || !v.every((x) => isNum(x) && (x as number) > 0)) {
        configFail(`${where}: '${key}' must be a list of positive numbers`);
      }
      out[key] = v;
    } else if (key === "tabs") {
      if (!isObj(v)) configFail(`${where}: 'toolplan.tabs' must be an object`);
      checkKeys(v, TOOLPLAN_TABS_KEYS, TOOLPLAN_TABS_KEYS, `${where}: toolplan.tabs`);
      if (typeof v["enabled"] !== "boolean") {
        configFail(`${where}: 'toolplan.tabs.enabled' must be true/false`);
      }
      const count = v["count"];
      if (!isInt(count) || (count as number) < 1) {
        configFail(`${where}: 'toolplan.tabs.count' must be an integer >= 1, got ${JSON.stringify(count)}`);
      }
      requireNum(v, "length_mm", `${where}: toolplan.tabs`, 0, true);
      requireNum(v, "thickness_mm", `${where}: toolplan.tabs`, 0, true);
      out[key] = v;
    } else if (key === "max_plans") {
      if (!isInt(v) || (v as number) < 1) {
        configFail(`${where}: 'max_plans' must be an integer >= 1, got ${JSON.stringify(v)}`);
      }
      out[key] = v;
    } else if (key === "spindle_rpm") {
      if (!isInt(v) || (v as number) <= 0) {
        configFail(`${where}: 'spindle_rpm' must be a positive integer, got ${JSON.stringify(v)}`);
      }
      out[key] = v;
    } else if (key === "finish_corners") {
      if (typeof v !== "boolean") configFail(`${where}: 'finish_corners' must be true/false`);
      out[key] = v;
    } else if (key === "feed_mm_s" || key === "plunge_mm_s" || key === "max_corner_radius_mm") {
      if (v !== null) requireNum(value, key, where, 0, true);
      out[key] = v;
    } else if (key === "stepdown_mm") {
      requireNum(value, key, where, 0, true);
      out[key] = v;
    } else if (key === "stepover_pct") {
      if (!isNum(v) || !(v > 0 && v <= 100)) {
        configFail(`${where}: 'stepover_pct' must be > 0 and <= 100, got ${JSON.stringify(v)}`);
      }
      out[key] = v;
    } else if (key === "tool_change_seconds" || key === "finish_allowance_mm" || key === "max_endmill_ratio" || key === "max_endmill_floor_mm" || key === "max_overcut_mm_per_side") {
      requireNum(value, key, where, 0);
      out[key] = v;
    } else if (key === "tool_overrides") {
      // Per-tool config overrides (v428toolcrib): id -> feeds
      // block, same shape as a crib entry's feeds. Whether the
      // id names a known tool is checked against the crib at
      // plan time (tool_crib_unknown_tool) — the config file
      // alone does not know the crib.
      if (!isObj(v)) configFail(`${where}: 'tool_overrides' must be an object keyed by tool id`);
      for (const toolId of Object.keys(v)) {
        validateToolOverride(v[toolId], `${where}: tool_overrides[${JSON.stringify(toolId)}]`, configFail);
      }
      out[key] = v;
    } else if (key === "holder") {
      // Global holder override (v428holdercollision): null
      // = crib holder / labelled default; a block records
      // dia and/or exposed length, positive numbers only.
      if (v !== null) validateHolderDims(v, `${where}: toolplan`, configFail);
      out[key] = v;
    } else if (key === "material_class") {
      // Feeds/speeds by material (v428feedsspeeds): a known
      // class or null (planner-default feeds). An unknown
      // material refuses by name, never a silent default.
      validateMaterialClass(v, `${where}: toolplan`, configFail);
      out[key] = v;
    } else if (key === "chipload_mm") {
      validateChiploadOverrides(v, `${where}: toolplan`, configFail);
      out[key] = v;
    } else if (key === "machine_limits") {
      validateMachineLimits(v, `${where}: toolplan`, configFail);
      out[key] = v;
    } else if (key === "adaptive_clearing") {
      // Adaptive clearing flag (v428adaptiveclear): a bool,
      // default off (conventional rings byte-identical).
      if (typeof v !== "boolean") configFail(`${where}: 'adaptive_clearing' must be true/false`);
      out[key] = v;
    } else if (key === "adaptive_engagement_mm") {
      // Radial engagement bound (mm); null = tool stepover.
      // The per-tool upper bound (<= dia) is the generator's
      // adaptive_engagement_invalid refusal.
      if (v !== null) requireNum(value, key, where, 0, true);
      out[key] = v;
    } else if (key === "adaptive_feed_up_max") {
      // Chip-thinning feed-up cap (v428chipthinning): a
      // multiplier >= 1 (1 = feed-up off), null = the x2
      // default. Below 1 would be a feed-DOWN disguised as a
      // cap — refuse by name, never silently clamp.
      if (v !== null && !(isNum(v) && (v as number) >= 1)) {
        configFail(
          `${where}: 'adaptive_feed_up_max' must be a number >= 1 (1 = feed-up off) or null, got ${JSON.stringify(v)}`,
        );
      }
      out[key] = v;
    } else if (key === "rest_machining") {
      // Rest-machining corners flag (v428restcorners; REb
      // default v428restdefault): a bool. True flies rest
      // passes, false is silent byte-identical, absent
      // (default) measures + names over-threshold corner
      // residual without flying (measured adjudication:
      // lib/app/rest_default.test.ts).
      if (typeof v !== "boolean") configFail(`${where}: 'rest_machining' must be true/false`);
      out[key] = v;
    } else if (key === "rest_threshold_mm3") {
      // Named rest threshold (mm3); null = the 25 mm3
      // default. A non-positive threshold would emit/name
      // a rest region everywhere or nowhere — refuse by name.
      if (v !== null) requireNum(value, key, where, 0, true);
      out[key] = v;
    } else if (key === "through_cut_flute") {
      // V4.21d: the flute direction the through-cut tools carry —
      // null is the default (a plain endmill). A value outside the
      // three directions is a hard error, never a silent default.
      if (v !== null && !isFluteDirection(v)) {
        configFail(
          `${where}: 'through_cut_flute' must be null or one of "up-cut", "down-cut", "compression", got ${JSON.stringify(v)}`,
        );
      }
      out[key] = v;
    }
  }
  return out;
}

const STOCK_PROBE_KEYS = new Set([
  "kind", "axes", "corner", "z_zero", "work_offset", "offset_update",
  "feed_mm_min", "approach_mm", "search_mm", "retract_mm", "safe_z_mm",
  "touch_inset_mm", "edge_touch_below_top_mm", "stylus_radius_mm",
  "plate_thickness_mm", "z_touch_mm",
]);
const STOCK_PROBE_CORNERS = new Set([
  "lower_left", "lower_right", "upper_left", "upper_right",
]);

/** Stock-zero probe config (v428stockprobe): false = off; an
 * object opts in with EVERY probe dimension named — a missing
 * or hostile dimension refuses by name (stock_probe_*), never
 * a silent default for hardware nobody measured. Geometry
 * against a specific job's stock/clamps is checked at post
 * time (lib/execution/stock_probe.ts). Exported so the job
 * validator and the post can re-check a stored record with
 * the same rules. */
export function validateStockProbeConfig(
  value: unknown,
  where: string,
): StockProbeConfig | false {
  if (value === false) return false;
  if (!isObj(value)) {
    configFail(
      `${where}: stock_probe_invalid: 'stock_probe' must be false or an object naming the probe hardware, got ${JSON.stringify(value)}`,
    );
  }
  checkKeys(value, STOCK_PROBE_KEYS, new Set(), `${where}: stock_probe`);
  const fail = (code: string, detail: string): never =>
    configFail(`${where}: ${code}: 'stock_probe.${detail}`);
  const kind = value["kind"];
  if (kind !== "stylus" && kind !== "touch_plate") {
    fail("stock_probe_kind_invalid", `kind' must be "stylus" or "touch_plate", got ${JSON.stringify(kind)}`);
  }
  const axes = value["axes"];
  if (
    !Array.isArray(axes) || axes.length === 0 ||
    !axes.every((a) => a === "x" || a === "y" || a === "z") ||
    new Set(axes).size !== axes.length
  ) {
    fail("stock_probe_axes_invalid", `axes' must be a non-empty list drawn from "x"/"y"/"z" with no duplicates, got ${JSON.stringify(axes)}`);
  }
  const axisList = axes as ("x" | "y" | "z")[];
  if (kind === "touch_plate" && axisList.some((a) => a !== "z")) {
    fail(
      "stock_probe_plate_xy_unsupported",
      `kind' is "touch_plate" but axes ${JSON.stringify(axes)} probe x/y — a touch plate probes Z only in this model (plate-edge probing needs plate-edge dimensions); use kind "stylus" for corner touches`,
    );
  }
  const corner = value["corner"];
  if (typeof corner !== "string" || !STOCK_PROBE_CORNERS.has(corner)) {
    fail("stock_probe_corner_invalid", `corner' must be one of ${[...STOCK_PROBE_CORNERS].join("/")}, got ${JSON.stringify(corner)}`);
  }
  const zZero = value["z_zero"];
  if (zZero !== "top" && zZero !== "bottom") {
    fail("stock_probe_z_zero_invalid", `z_zero' must be "top" or "bottom" (the frame the cycle is written for), got ${JSON.stringify(zZero)}`);
  }
  if (value["work_offset"] !== "G54") {
    fail(
      "stock_probe_work_offset_mismatch",
      `work_offset' must be "G54" — the work offset the cutting post emits; probing ${JSON.stringify(value["work_offset"])} would zero an offset the cut never uses`,
    );
  }
  const offsetUpdate = value["offset_update"];
  if (offsetUpdate !== "g10_l20_1" && offsetUpdate !== "operator_dro") {
    fail("stock_probe_offset_update_invalid", `offset_update' must be "g10_l20_1" or "operator_dro", got ${JSON.stringify(offsetUpdate)}`);
  }
  const num = (
    key: string, code: string, min: number, exclusive: boolean, max: number,
  ): number => {
    const v = value[key];
    if (!isNum(v) || (exclusive ? !(v > min) : !(v >= min)) || v > max) {
      fail(code, `${key}' must be a number ${exclusive ? ">" : ">="} ${min} and <= ${max}, got ${JSON.stringify(v)} — probe dimensions are never defaulted`);
    }
    return v as number;
  };
  // Feed bound is the Masso post's published max feed
  // (posts/masso.ts MASSO_LIMITS.maxFeedMmMin); the other caps
  // are sanity bounds on named hardware dims, not defaults.
  num("feed_mm_min", "stock_probe_feed_invalid", 0, true, 10160);
  num("approach_mm", "stock_probe_approach_invalid", 0, true, 500);
  num("search_mm", "stock_probe_search_invalid", 0, true, 500);
  num("retract_mm", "stock_probe_retract_invalid", 0, true, 500);
  num("safe_z_mm", "stock_probe_safe_z_invalid", 0, true, 500);
  if (axisList.includes("x") || axisList.includes("y")) {
    num("touch_inset_mm", "stock_probe_touch_inset_invalid", 0, true, 5000);
    num("edge_touch_below_top_mm", "stock_probe_edge_touch_invalid", 0, true, 500);
    num("stylus_radius_mm", "stock_probe_stylus_radius_invalid", 0, true, 25);
  } else if (value["stylus_radius_mm"] !== undefined) {
    num("stylus_radius_mm", "stock_probe_stylus_radius_invalid", 0, true, 25);
  }
  if (axisList.includes("z")) {
    num("plate_thickness_mm", "stock_probe_plate_thickness_invalid", 0, false, 50);
    const zt = value["z_touch_mm"];
    if (!Array.isArray(zt) || zt.length !== 2 || !zt.every((v) => isNum(v))) {
      fail("stock_probe_z_touch_invalid", `z_touch_mm' must be [x_mm, y_mm] on the stock top, got ${JSON.stringify(zt)}`);
    }
  } else if (value["plate_thickness_mm"] !== undefined) {
    num("plate_thickness_mm", "stock_probe_plate_thickness_invalid", 0, false, 50);
  }
  return value as unknown as StockProbeConfig;
}

const FLIP_PROBE_KEYS = new Set(["tolerance_mm"]);

/** Flip re-register probe config (v428flipprobe): false =
 * off; an object names only the registration tolerance. The
 * probe hardware is stock_probe's, checked at post time. A
 * missing/hostile tolerance refuses by name, never a silent
 * default for how much mis-seating is acceptable. The 10 mm
 * cap is a sanity bound; the binding checks (tolerance below
 * approach/search travel) run against the configured probe
 * in lib/execution/flip_probe.ts. */
export function validateFlipProbeConfig(
  value: unknown,
  where: string,
): FlipProbeConfig | false {
  if (value === false) return false;
  if (!isObj(value)) {
    configFail(
      `${where}: flip_probe_invalid: 'flip_probe' must be false or an object naming tolerance_mm, got ${JSON.stringify(value)}`,
    );
  }
  checkKeys(value, FLIP_PROBE_KEYS, new Set(), `${where}: flip_probe`);
  const tol = value["tolerance_mm"];
  if (!isNum(tol) || !(tol > 0) || tol > 10) {
    configFail(
      `${where}: flip_probe_tolerance_invalid: 'flip_probe.tolerance_mm' must be a number > 0 and <= 10, got ${JSON.stringify(tol)}`,
    );
  }
  return value as unknown as FlipProbeConfig;
}

/** Validate a preferences-shaped dict (preferences.json, or a
 * --config file — same shape, same rules) and return the
 * normalized values. The `where` names the file for the error
 * message. */
export function validatePreferences(raw: unknown, where: string): Preferences {
  if (raw === null || raw === undefined) return {};
  if (!isObj(raw)) configFail(`${where}: expected an object`);
  checkKeys(raw, PREF_KEYS, new Set(), where);
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(raw)) {
    const value = raw[key];
    if (key === "units") {
      if (value !== "mm") configFail(`${where}: 'units' must be 'mm', got ${JSON.stringify(value)}`);
      out[key] = value;
    } else if (key === "gadget_mode") {
      if (value !== "machine" && value !== "tools") {
        configFail(`${where}: 'gadget_mode' must be 'machine' or 'tools', got ${JSON.stringify(value)}`);
      }
      out[key] = value;
    } else if (key === "clamp_margin_mm" || key === "web_min_mm") {
      requireNum(raw, key, where, 0, true);
      out[key] = value;
    } else if (key === "pin_diameter_mm") {
      requireNum(raw, key, where, 0, true);
      out[key] = value;
    } else if (key === "pin_clearance_mm") {
      requireNum(raw, key, where, 0);
      out[key] = value;
    } else if (key === "material") {
      if (value !== null && (typeof value !== "string" || value.trim() === "")) {
        configFail(`${where}: 'material' must be null or a non-empty 'WxDxT' string`);
      }
      if (typeof value === "string" && !/^\d+(\.\d+)?x\d+(\.\d+)?x\d+(\.\d+)?$/.test(value.trim())) {
        configFail(`${where}: 'material' must be a 'WxDxT' string in mm, got ${JSON.stringify(value)}`);
      }
      out[key] = value;
    } else if (key === "grain_direction") {
      // V4.21a: the sheet's grain direction — "x" (grain along
      // the sheet's X axis) or "y" (along Y); null means the
      // sheet's grain is not recorded. A value outside x/y is
      // a hard error, never a silent default: a wrong grain
      // would mis-score every orientation in step (b).
      if (value !== null && value !== "x" && value !== "y") {
        configFail(
          `${where}: 'grain_direction' must be "x" or "y" (grain runs along the sheet's X or Y axis), got ${JSON.stringify(value)}`,
        );
      }
      out[key] = value;
    } else if (key === "part_grain") {
      // Per-part grain constraint (v428grainconstraint):
      // pattern -> "x" | "y" | "none". A hostile value is a
      // hard error named part_grain_invalid, never a silent
      // default: a wrong grain cuts the part cross-grain.
      if (!isObj(value)) {
        configFail(
          `${where}: part_grain_invalid: 'part_grain' must be an object mapping part pattern to "x"/"y"/"none", got ${JSON.stringify(value)}`,
        );
      }
      for (const [pattern, v] of Object.entries(value)) {
        if (pattern === "" || (v !== "x" && v !== "y" && v !== "none")) {
          configFail(
            `${where}: part_grain_invalid: 'part_grain.${pattern}' must be "x", "y", or "none" (sheet axis the part grain runs along, or exempt), got ${JSON.stringify(v)}`,
          );
        }
      }
      out[key] = value;
    } else if (key === "cut_direction") {
      // F11: the per-layer cut direction — "climb" (the
      // generator's convention) or "conventional" (every loop
      // the other way round); null means unconfigured (climb
      // by default, with no key emitted). A value outside
      // climb/conventional is a hard error, never a silent
      // default: a wrong direction would cut every layer
      // against the user's choice.
      if (value !== null && value !== "climb" && value !== "conventional") {
        configFail(
          `${where}: 'cut_direction' must be "climb" or "conventional", got ${JSON.stringify(value)}`,
        );
      }
      out[key] = value;
    } else if (key === "stock_size_mm") {
      if (
        value !== null &&
        (!Array.isArray(value) ||
          value.length !== 3 ||
          !value.every((v) => isNum(v) && (v as number) > 0))
      ) {
        configFail(
          `${where}: 'stock_size_mm' must be null or [width_mm, depth_mm, thickness_mm] with all > 0, got ${JSON.stringify(value)}`,
        );
      }
      out[key] = value;
    } else if (key === "toolplan") {
      out[key] = validateToolplan(value, `${where}: toolplan`);
    } else if (key === "orientation_penalties") {
      out[key] = validateOrientationPenalties(value, `${where}: orientation_penalties`);
    } else if (key === "orientation_tie_minutes") {
      requireNum(raw, key, where, 0);
      out[key] = value;
    } else if (key === "inventory_mode") {
      if (value !== "advisory") {
        configFail(`${where}: 'inventory_mode' must be 'advisory', got ${JSON.stringify(value)}`);
      }
      out[key] = value;
    } else if (key === "min_tool_mm") {
      requireNum(raw, key, where, 0);
      out[key] = value;
    } else if (key === "only") {
      // null means "no filter" (the shipped example carries
      // "only": null); a list must be non-empty and drawn
      // from drill/pocket/profile. The null is copied
      // through: Python's load_preferences returns the file
      // contents as-is, and the config snapshot records the
      // validated contents — dropping the key would make the
      // snapshot differ from Python's (machined: the TS
      // snapshot lacked libraries.preferences.contents.only).
      if (value === null) {
        out[key] = value;
      } else if (
        !Array.isArray(value) ||
        value.length === 0 ||
        !value.every((v) => typeof v === "string" && ONLY_VALUES.has(v))
      ) {
        configFail(
          `${where}: 'only' must be null or a list drawn from drill/pocket/profile, got ${JSON.stringify(value)}`,
        );
      } else {
        out[key] = value;
      }
    } else if (key === "tol_mm") {
      requireNum(raw, key, where, 0, true);
      out[key] = value;
    } else if (key === "two_sided") {
      if (typeof value !== "boolean") configFail(`${where}: 'two_sided' must be true/false`);
      out[key] = value;
    } else if (key === "true_shape_nesting") {
      // True-shape nesting (v428trueshapenest /
      // v428nestdefault tri-state): a non-boolean is refused
      // by name, never truthiness-coerced into a different
      // layout than the shelf one.
      if (typeof value !== "boolean") {
        configFail(
          `${where}: true_shape_nesting_invalid: 'true_shape_nesting' must be true/false, got ${JSON.stringify(value)}`,
        );
      }
      out[key] = value;
    } else if (key === "stock_probe") {
      // Stock-zero probe opt-in (v428stockprobe): false =
      // off; an object names every probe dimension (see
      // validateStockProbeConfig) — hostile/missing dims
      // refuse by name, never defaulted hardware.
      out[key] = validateStockProbeConfig(value, where);
    } else if (key === "flip_probe") {
      out[key] = validateFlipProbeConfig(value, where);
    } else if (key === "finish_boundary_raster") {
      // Boundary-controlled finish raster opt-in
      // (v428boundaryraster): a non-boolean is refused by
      // name, never truthiness-coerced into clipping a
      // finish raster the user did not ask to clip.
      if (typeof value !== "boolean") {
        configFail(
          `${where}: finish_boundary_raster_invalid: 'finish_boundary_raster' must be true/false, got ${JSON.stringify(value)}`,
        );
      }
      out[key] = value;
    } else if (key === "finish_constant_scallop_mm") {
      // Constant-scallop finish opt-in (v428scallop): false
      // = off; a number names the scallop target in
      // [0.001, 0.5] mm. Anything else (including true — a
      // target must be named, never defaulted) refuses by
      // name, never clamped into a spacing not asked for.
      if (value !== false
        && (typeof value !== "number" || !Number.isFinite(value) || value < 0.001 || value > 0.5)) {
        configFail(
          `${where}: finish_constant_scallop_invalid: 'finish_constant_scallop_mm' must be false or a ` +
          `scallop target in [0.001, 0.5] mm, got ${JSON.stringify(value)}`,
        );
      }
      out[key] = value;
    } else if (key === "chamfer" || key === "countersink") {
      // Modeled edge chamfer fly (v428chamferdetect) and
      // modeled hole countersink fly
      // (v428countersinkfly), sibling keys with one
      // validation rule: opt-in only. false = off; an
      // object must name fly true/false, and a config
      // V-bit names BOTH angle and diameter (a
      // half-named bit is invented tool data) — hostile
      // values refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: ${key}_invalid: '${key}' must be false or an object {fly, vbit_angle_deg?, vbit_dia_mm?, angle_tolerance_deg?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, CHAMFER_KEYS, new Set(["fly"]), `${where}: ${key}`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: ${key}_fly_invalid: '${key}.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        const hasAngle = "vbit_angle_deg" in value;
        const hasDia = "vbit_dia_mm" in value;
        if (hasAngle !== hasDia) {
          configFail(
            `${where}: ${key}_vbit_incomplete: '${key}.vbit_angle_deg' and '${key}.vbit_dia_mm' must be named together (a half-named V-bit would invent tool data)`,
          );
        }
        if (hasAngle) {
          const a = value["vbit_angle_deg"];
          if (!isNum(a) || a <= 0 || a >= 180) {
            configFail(
              `${where}: ${key}_vbit_angle_invalid: '${key}.vbit_angle_deg' must be a number in (0, 180), got ${JSON.stringify(a)}`,
            );
          }
          const d = value["vbit_dia_mm"];
          if (!isNum(d) || d <= 0 || d > 1000) {
            configFail(
              `${where}: ${key}_vbit_dia_invalid: '${key}.vbit_dia_mm' must be a number in (0, 1000], got ${JSON.stringify(d)}`,
            );
          }
        }
        if ("angle_tolerance_deg" in value) {
          const t = value["angle_tolerance_deg"];
          if (!isNum(t) || t < 0 || t > 45) {
            configFail(
              `${where}: ${key}_angle_tolerance_invalid: '${key}.angle_tolerance_deg' must be a number in [0, 45], got ${JSON.stringify(t)}`,
            );
          }
        }
      }
      out[key] = value;
    } else if (key === "roundover") {
      // Modeled top outer-edge roundover fly
      // (v428roundoverfly): opt-in only, sibling of
      // chamfer/countersink. false = off; an object must
      // name fly true/false; ball_dia_mm (the recorded
      // ball-nose, never invented), scallop_mm (the cusp
      // target the pass count is priced from) and
      // radius_tolerance_mm (fillet uniformity) are
      // range-checked — hostile values refuse by name,
      // never clamped into a cut not asked for.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: roundover_invalid: 'roundover' must be false or an object {fly, ball_dia_mm?, scallop_mm?, radius_tolerance_mm?, radius_bit_radius_mm?, radius_bit_dia_mm?, prefer?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, ROUNDOVER_KEYS, new Set(["fly"]), `${where}: roundover`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: roundover_fly_invalid: 'roundover.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        if ("ball_dia_mm" in value) {
          const d = value["ball_dia_mm"];
          if (!isNum(d) || d <= 0 || d > 1000) {
            configFail(
              `${where}: roundover_ball_dia_invalid: 'roundover.ball_dia_mm' must be a number in (0, 1000], got ${JSON.stringify(d)}`,
            );
          }
        }
        if ("scallop_mm" in value) {
          const t = value["scallop_mm"];
          if (!isNum(t) || t < 0.001 || t > 0.5) {
            configFail(
              `${where}: roundover_scallop_invalid: 'roundover.scallop_mm' must be a scallop target in [0.001, 0.5] mm, got ${JSON.stringify(t)}`,
            );
          }
        }
        const hasBitR = "radius_bit_radius_mm" in value;
        const hasBitD = "radius_bit_dia_mm" in value;
        if (hasBitR !== hasBitD) {
          configFail(
            `${where}: roundover_radius_bit_incomplete: 'roundover.radius_bit_radius_mm' and ` +
              `'roundover.radius_bit_dia_mm' must be named together (a half-named radius bit would invent tool data)`,
          );
        }
        if (hasBitR) {
          const br = value["radius_bit_radius_mm"];
          const bd = value["radius_bit_dia_mm"];
          if (!isNum(br) || br <= 0 || br > 1000) {
            configFail(
              `${where}: roundover_radius_bit_radius_invalid: 'roundover.radius_bit_radius_mm' must be a number in (0, 1000], got ${JSON.stringify(br)}`,
            );
          }
          if (!isNum(bd) || bd <= 0 || bd > 1000 || (bd as number) <= 2 * (br as number)) {
            configFail(
              `${where}: roundover_radius_bit_dia_invalid: 'roundover.radius_bit_dia_mm' must be a major diameter in (2*radius_bit_radius_mm, 1000] ` +
                `(a positive minor/bearing diameter must remain), got ${JSON.stringify(bd)} for radius ${JSON.stringify(br)}`,
            );
          }
        }
        if ("prefer" in value && value["prefer"] !== "radius-bit" && value["prefer"] !== "ball-nose") {
          configFail(
            `${where}: roundover_prefer_invalid: 'roundover.prefer' must be "radius-bit" or "ball-nose", got ${JSON.stringify(value["prefer"])}`,
          );
        }
        if ("radius_tolerance_mm" in value) {
          const t = value["radius_tolerance_mm"];
          if (!isNum(t) || t < 0 || t > 5) {
            configFail(
              `${where}: roundover_radius_tolerance_invalid: 'roundover.radius_tolerance_mm' must be a number in [0, 5], got ${JSON.stringify(t)}`,
            );
          }
        }
      }
      out[key] = value;
    } else if (key === "dogbone_relief") {
      // Dogbone/T-bone inside-corner relief
      // (v428dogbonerelief): opt-in only, sibling of
      // roundover. false = off; an object must name fly
      // true/false; style is auto/dogbone/t-bone;
      // max_overcut_mm caps wall overcut. No tool data
      // here — relief diameter is the planned tool's, so
      // a tool_dia_mm key refuses as unknown.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: dogbone_relief_invalid: 'dogbone_relief' must be false or an object {fly, style?, max_overcut_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, DOGBONE_KEYS, new Set(["fly"]), `${where}: dogbone_relief`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: dogbone_relief_fly_invalid: 'dogbone_relief.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        if ("style" in value && value["style"] !== "auto" &&
            value["style"] !== "dogbone" && value["style"] !== "t-bone") {
          configFail(
            `${where}: dogbone_relief_style_invalid: 'dogbone_relief.style' must be "auto", "dogbone" or "t-bone", got ${JSON.stringify(value["style"])}`,
          );
        }
        if ("max_overcut_mm" in value) {
          const t = value["max_overcut_mm"];
          if (!isNum(t) || t <= 0 || t > 1000) {
            configFail(
              `${where}: dogbone_relief_max_overcut_invalid: 'dogbone_relief.max_overcut_mm' must be a number in (0, 1000], got ${JSON.stringify(t)}`,
            );
          }
        }
      }
      out[key] = value;
    } else if (key === "thread_milling") {
      // Internal thread milling (v428threadmilling):
      // opt-in only, sibling of dogbone_relief. false =
      // off; an object must name fly true/false and the
      // metric thread spec (pitch always named — a bare
      // major would guess a coarse pitch); a config
      // thread mill names dia + pitch + reach together
      // (a half-named tool invents tool data) — hostile
      // values refuse by name, never clamped.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: thread_milling_invalid: 'thread_milling' must be false or an object {fly, thread, tool_dia_mm?, tool_pitch_mm?, tool_reach_mm?, thread_depth_mm?, hole_tolerance_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, THREAD_MILLING_KEYS, new Set(["fly", "thread"]), `${where}: thread_milling`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: thread_milling_fly_invalid: 'thread_milling.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        if (parseThreadSpec(value["thread"]) === null) {
          configFail(
            `${where}: thread_milling_thread_invalid: 'thread_milling.thread' must be a metric thread spec "M<major>x<pitch>" (e.g. "M6x1.0", pitch always named), got ${JSON.stringify(value["thread"])}`,
          );
        }
        const toolKeys = ["tool_dia_mm", "tool_pitch_mm", "tool_reach_mm"]
          .filter((k) => k in value);
        if (toolKeys.length !== 0 && toolKeys.length !== 3) {
          configFail(
            `${where}: thread_milling_tool_incomplete: 'thread_milling.tool_dia_mm', 'tool_pitch_mm' and 'tool_reach_mm' must be named together (a half-named thread mill would invent tool data)`,
          );
        }
        for (const k of toolKeys) {
          const t = value[k];
          if (!isNum(t) || t <= 0 || t > 1000) {
            configFail(
              `${where}: thread_milling_tool_invalid: 'thread_milling.${k}' must be a number in (0, 1000], got ${JSON.stringify(t)}`,
            );
          }
        }
        if ("thread_depth_mm" in value) {
          const t = value["thread_depth_mm"];
          if (!isNum(t) || t <= 0 || t > 1000) {
            configFail(
              `${where}: thread_milling_depth_invalid: 'thread_milling.thread_depth_mm' must be a number in (0, 1000], got ${JSON.stringify(t)}`,
            );
          }
        }
        if ("hole_tolerance_mm" in value) {
          const t = value["hole_tolerance_mm"];
          if (!isNum(t) || t < 0 || t > 0.5) {
            configFail(
              `${where}: thread_milling_hole_tolerance_invalid: 'thread_milling.hole_tolerance_mm' must be a number in [0, 0.5], got ${JSON.stringify(t)}`,
            );
          }
        }
      }
      out[key] = value;
    } else if (key === "engraving") {
      // Modeled engraving groove fly (v428engraving):
      // opt-in only, sibling of chamfer/dogbone. false =
      // off; an object must name fly true/false; a
      // config V-bit names BOTH angle and diameter (a
      // half-named bit invents tool data); ball/endmill
      // diameters are the recorded tools for U grooves.
      // Hostile values refuse by name, never clamped.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: engraving_invalid: 'engraving' must be false or an object {fly, vbit_angle_deg?, vbit_dia_mm?, angle_tolerance_deg?, ball_dia_mm?, endmill_dia_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, ENGRAVING_KEYS, new Set(["fly"]), `${where}: engraving`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: engraving_fly_invalid: 'engraving.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        const hasAngle = "vbit_angle_deg" in value;
        const hasDia = "vbit_dia_mm" in value;
        if (hasAngle !== hasDia) {
          configFail(
            `${where}: engraving_vbit_incomplete: 'engraving.vbit_angle_deg' and 'engraving.vbit_dia_mm' must be named together (a half-named V-bit would invent tool data)`,
          );
        }
        if (hasAngle) {
          const a = value["vbit_angle_deg"];
          if (!isNum(a) || a <= 0 || a >= 180) {
            configFail(
              `${where}: engraving_vbit_angle_invalid: 'engraving.vbit_angle_deg' must be a number in (0, 180), got ${JSON.stringify(a)}`,
            );
          }
          const d = value["vbit_dia_mm"];
          if (!isNum(d) || d <= 0 || d > 1000) {
            configFail(
              `${where}: engraving_vbit_dia_invalid: 'engraving.vbit_dia_mm' must be a number in (0, 1000], got ${JSON.stringify(d)}`,
            );
          }
        }
        if ("angle_tolerance_deg" in value) {
          const t = value["angle_tolerance_deg"];
          if (!isNum(t) || t < 0 || t > 45) {
            configFail(
              `${where}: engraving_angle_tolerance_invalid: 'engraving.angle_tolerance_deg' must be a number in [0, 45], got ${JSON.stringify(t)}`,
            );
          }
        }
        for (const dk of ["ball_dia_mm", "endmill_dia_mm"] as const) {
          if (dk in value) {
            const d = value[dk];
            if (!isNum(d) || d <= 0 || d > 1000) {
              configFail(
                `${where}: engraving_${dk}_invalid: 'engraving.${dk}' must be a number in (0, 1000], got ${JSON.stringify(d)}`,
              );
            }
          }
        }
      }
      out[key] = value;
    } else if (key === "keyhole" || key === "tslot") {
      // Modeled keyhole slot fly (v428keyholeslot):
      // opt-in only, sibling of engraving. false = off;
      // an object must name fly true/false; a config
      // keyhole bit names cutter + neck + height
      // together (a half-named bit invents tool data),
      // cutter must exceed neck, neck_length_mm is the
      // optional recorded neck length the lip must fit.
      // Hostile values refuse by name, never clamped.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: ${key}_invalid: '${key}' must be false or an object {fly, cutter_dia_mm?, neck_dia_mm?, cutter_height_mm?, neck_length_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, key === "keyhole" ? KEYHOLE_KEYS : TSLOT_KEYS, new Set(["fly"]), `${where}: ${key}`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: ${key}_fly_invalid: '${key}.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        const toolKeys = ["cutter_dia_mm", "neck_dia_mm", "cutter_height_mm"]
          .filter((k) => k in value);
        if (toolKeys.length !== 0 && toolKeys.length !== 3) {
          configFail(
            `${where}: ${key}_tool_incomplete: '${key}.cutter_dia_mm', 'neck_dia_mm' and 'cutter_height_mm' must be named together (a half-named ${key} bit would invent tool data)`,
          );
        }
        for (const k of toolKeys) {
          const t = value[k];
          if (!isNum(t) || t <= 0 || t > 1000) {
            configFail(
              `${where}: ${key}_tool_invalid: '${key}.${k}' must be a number in (0, 1000], got ${JSON.stringify(t)}`,
            );
          }
        }
        if (toolKeys.length === 3 &&
            (value["cutter_dia_mm"] as number) <= (value["neck_dia_mm"] as number)) {
          configFail(
            `${where}: ${key}_tool_invalid: '${key}.cutter_dia_mm' must exceed '${key}.neck_dia_mm' (a ${key} cutter is wider than its neck), got cutter ${JSON.stringify(value["cutter_dia_mm"])} neck ${JSON.stringify(value["neck_dia_mm"])}`,
          );
        }
        if ("neck_length_mm" in value) {
          const t = value["neck_length_mm"];
          if (!isNum(t) || t <= 0 || t > 1000) {
            configFail(
              `${where}: ${key}_neck_length_invalid: '${key}.neck_length_mm' must be a number in (0, 1000], got ${JSON.stringify(t)}`,
            );
          }
        }
      }
      out[key] = value;
    } else if (key === "dovetail") {
      // Modeled dovetail groove fly
      // (v428dovetailgroove): opt-in only, sibling of
      // keyhole/tslot. false = off; an object must name
      // fly true/false; a config dovetail bit names
      // cutter + angle (from vertical) + height
      // together (a half-named bit invents tool data),
      // angle in (0, 45), and the cutter must taper to
      // a positive neck. Hostile values refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: dovetail_invalid: 'dovetail' must be false or an object {fly, cutter_dia_mm?, angle_deg?, cutter_height_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, DOVETAIL_KEYS, new Set(["fly"]), `${where}: dovetail`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: dovetail_fly_invalid: 'dovetail.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        const toolKeys = ["cutter_dia_mm", "angle_deg", "cutter_height_mm"]
          .filter((k) => k in value);
        if (toolKeys.length !== 0 && toolKeys.length !== 3) {
          configFail(
            `${where}: dovetail_tool_incomplete: 'dovetail.cutter_dia_mm', 'angle_deg' and 'cutter_height_mm' must be named together (a half-named dovetail bit would invent tool data)`,
          );
        }
        for (const k of toolKeys) {
          const t = value[k];
          if (!isNum(t) || t <= 0 || t > 1000) {
            configFail(
              `${where}: dovetail_tool_invalid: 'dovetail.${k}' must be a number in (0, 1000], got ${JSON.stringify(t)}`,
            );
          }
        }
        if (toolKeys.length === 3) {
          const angle = value["angle_deg"] as number;
          if (angle >= 45) {
            configFail(
              `${where}: dovetail_tool_invalid: 'dovetail.angle_deg' must be in (0, 45) degrees from vertical, got ${JSON.stringify(angle)}`,
            );
          }
          const neck = (value["cutter_dia_mm"] as number) -
            2 * (value["cutter_height_mm"] as number) *
              Math.tan((angle * Math.PI) / 180);
          if (neck <= 0) {
            configFail(
              `${where}: dovetail_tool_invalid: dovetail cutter D${value["cutter_dia_mm"]} angle ${angle} deg height ${value["cutter_height_mm"]} mm tapers to no neck — record the real bit`,
            );
          }
        }
      }
      out[key] = value;
    } else if (key === "fluting") {
      // Modeled fluting groove fly
      // (v428flutinggroove): opt-in only, sibling of
      // dovetail. false = off; an object must name fly
      // true/false; a config core-box bit names its
      // radius_mm (a ball-nose dia is not a core-box —
      // never silently substituted). Hostile values
      // refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: fluting_invalid: 'fluting' must be false or an object {fly, radius_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, FLUTING_KEYS, new Set(["fly"]), `${where}: fluting`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: fluting_fly_invalid: 'fluting.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        if ("radius_mm" in value) {
          const t = value["radius_mm"];
          if (!isNum(t) || t <= 0 || t > 1000) {
            configFail(
              `${where}: fluting_tool_invalid: 'fluting.radius_mm' must be a number in (0, 1000] (the recorded core-box radius), got ${JSON.stringify(t)}`,
            );
          }
        }
      }
      out[key] = value;
    } else if (key === "dado") {
      // Modeled dado/housing groove fly
      // (v428dadoedge): opt-in only, sibling of
      // fluting. false = off; an object must name fly
      // true/false; a config endmill names dia_mm and
      // the mating shelf names shelf_thickness_mm
      // (tool/shelf data never invented). Hostile
      // values refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: dado_invalid: 'dado' must be false or an object {fly, dia_mm?, shelf_thickness_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, DADO_KEYS, new Set(["fly"]), `${where}: dado`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: dado_fly_invalid: 'dado.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        for (const k of ["dia_mm", "shelf_thickness_mm"] as const) {
          if (k in value) {
            const t = value[k];
            if (!isNum(t) || t <= 0 || t > 1000) {
              configFail(
                `${where}: dado_tool_invalid: 'dado.${k}' must be a number in (0, 1000] (the recorded ${k === "dia_mm" ? "endmill diameter" : "mating shelf thickness"}), got ${JSON.stringify(t)}`,
              );
            }
          }
        }
      }
      out[key] = value;
    } else if (key === "mortise") {
      // Modeled closed mortise fly
      // (v428mortiseedge): opt-in only, sibling of
      // dado. false = off; an object must name fly
      // true/false; a config endmill names dia_mm and
      // the biscuit names length/width/thickness
      // together (tool/biscuit data never invented, a
      // half-named biscuit would guess clearance).
      // Hostile values refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: mortise_invalid: 'mortise' must be false or an object {fly, dia_mm?, tenon_thickness_mm?, tenon_width_mm?, tenon_length_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, MORTISE_KEYS, new Set(["fly"]), `${where}: mortise`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: mortise_fly_invalid: 'mortise.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        for (const k of ["dia_mm", "tenon_thickness_mm", "tenon_width_mm", "tenon_length_mm"] as const) {
          if (k in value) {
            const t = value[k];
            if (!isNum(t) || t <= 0 || t > 1000) {
              configFail(
                `${where}: mortise_tool_invalid: 'mortise.${k}' must be a number in (0, 1000] (the recorded ${k === "dia_mm" ? "endmill diameter" : "biscuit dimension"}), got ${JSON.stringify(t)}`,
              );
            }
          }
        }
        const tenonKeys = ["tenon_thickness_mm", "tenon_width_mm", "tenon_length_mm"]
          .filter((k) => k in value);
        if (tenonKeys.length !== 0 && tenonKeys.length !== 3) {
          configFail(
            `${where}: mortise_tenon_invalid: 'mortise' tenon dims must name tenon_thickness_mm + tenon_width_mm + tenon_length_mm together (got ${tenonKeys.join(", ")}) — a half-named biscuit would guess the mating clearance`,
          );
        }
      }
      out[key] = value;
    } else if (key === "biscuit") {
      // Modeled biscuit slot fly
      // (v428biscuitslot): opt-in only, sibling of
      // dado. false = off; an object must name fly
      // true/false; a config endmill names dia_mm and
      // the mating tenon names thickness/width/length
      // together (tool/tenon data never invented, a
      // half-named tenon would guess clearance).
      // Hostile values refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: biscuit_invalid: 'biscuit' must be false or an object {fly, dia_mm?, biscuit_width_mm?, biscuit_length_mm?, biscuit_thickness_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, BISCUIT_KEYS, new Set(["fly"]), `${where}: biscuit`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: biscuit_fly_invalid: 'biscuit.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        for (const k of ["dia_mm", "biscuit_width_mm", "biscuit_length_mm", "biscuit_thickness_mm"] as const) {
          if (k in value) {
            const t = value[k];
            if (!isNum(t) || t <= 0 || t > 1000) {
              configFail(
                `${where}: biscuit_tool_invalid: 'biscuit.${k}' must be a number in (0, 1000] (the recorded ${k === "dia_mm" ? "endmill diameter" : "mating tenon dimension"}), got ${JSON.stringify(t)}`,
              );
            }
          }
        }
        const biscuitKeys = ["biscuit_width_mm", "biscuit_length_mm", "biscuit_thickness_mm"]
          .filter((k) => k in value);
        if (biscuitKeys.length !== 0 && biscuitKeys.length !== 3) {
          configFail(
            `${where}: biscuit_dims_invalid: 'biscuit' biscuit dims must name biscuit_width_mm + biscuit_length_mm + biscuit_thickness_mm together (got ${biscuitKeys.join(", ")}) — a half-named tenon would guess the mating clearance`,
          );
        }
      }
      out[key] = value;
    } else if (key === "pocketscrew") {
      // Modeled pocket-screw slot fly
      // (v428pocketscrew): opt-in only, sibling of
      // biscuit. false = off; an object must name fly
      // true/false; a config endmill names dia_mm and
      // the recorded screw names head dia/height +
      // shank dia + length together (tool/screw data
      // never invented, a half-named screw would guess
      // clearance). Hostile values refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: pocketscrew_invalid: 'pocketscrew' must be false or an object {fly, dia_mm?, screw_head_dia_mm?, screw_head_height_mm?, screw_shank_dia_mm?, screw_length_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, POCKETSCREW_KEYS, new Set(["fly"]), `${where}: pocketscrew`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: pocketscrew_fly_invalid: 'pocketscrew.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        for (const k of ["dia_mm", "screw_head_dia_mm", "screw_head_height_mm", "screw_shank_dia_mm", "screw_length_mm"] as const) {
          if (k in value) {
            const t = value[k];
            if (!isNum(t) || t <= 0 || t > 1000) {
              configFail(
                `${where}: pocketscrew_tool_invalid: 'pocketscrew.${k}' must be a number in (0, 1000] (the recorded ${k === "dia_mm" ? "endmill diameter" : "screw dimension"}), got ${JSON.stringify(t)}`,
              );
            }
          }
        }
        const screwKeys = ["screw_head_dia_mm", "screw_head_height_mm", "screw_shank_dia_mm", "screw_length_mm"]
          .filter((k) => k in value);
        if (screwKeys.length !== 0 && screwKeys.length !== 4) {
          configFail(
            `${where}: pocketscrew_dims_invalid: 'pocketscrew' screw dims must name screw_head_dia_mm + screw_head_height_mm + screw_shank_dia_mm + screw_length_mm together (got ${screwKeys.join(", ")}) — a half-named screw would guess the mating clearance`,
          );
        }
      }
      out[key] = value;
    } else if (key === "hingecup") {
      // Modeled hinge cup fly (v428hingecup): opt-in
      // only, sibling of biscuit. false = off; an
      // object must name fly true/false; a config
      // endmill names dia_mm and the hinge names cup
      // dia/depth + pilot spacing/dia together
      // (tool/hinge data never invented, a half-named
      // hinge would guess the seat). Hostile values
      // refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: hingecup_invalid: 'hingecup' must be false or an object {fly, dia_mm?, hinge_cup_dia_mm?, hinge_cup_depth_mm?, hinge_pilot_spacing_mm?, hinge_pilot_dia_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, HINGECUP_KEYS, new Set(["fly"]), `${where}: hingecup`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: hingecup_fly_invalid: 'hingecup.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        for (const k of ["dia_mm", "hinge_cup_dia_mm", "hinge_cup_depth_mm", "hinge_pilot_spacing_mm", "hinge_pilot_dia_mm"] as const) {
          if (k in value) {
            const t = value[k];
            if (!isNum(t) || t <= 0 || t > 1000) {
              configFail(
                `${where}: hingecup_tool_invalid: 'hingecup.${k}' must be a number in (0, 1000] (the recorded ${k === "dia_mm" ? "endmill diameter" : "hinge dimension"}), got ${JSON.stringify(t)}`,
              );
            }
          }
        }
        const hingeKeys = ["hinge_cup_dia_mm", "hinge_cup_depth_mm", "hinge_pilot_spacing_mm", "hinge_pilot_dia_mm"]
          .filter((k) => k in value);
        if (hingeKeys.length !== 0 && hingeKeys.length !== 4) {
          configFail(
            `${where}: hingecup_dims_invalid: 'hingecup' hinge dims must name hinge_cup_dia_mm + hinge_cup_depth_mm + hinge_pilot_spacing_mm + hinge_pilot_dia_mm together (got ${hingeKeys.join(", ")}) — a half-named hinge would guess the seat clearance`,
          );
        }
      }
      out[key] = value;
    } else if (key === "camlock") {
      // Modeled cam lock fly (v428camlock): opt-in
      // only, sibling of biscuit. false = off; an
      // object must name fly true/false; a config
      // endmill names dia_mm and the cam names housing
      // dia/depth + bolt spacing/dia together
      // (tool/cam data never invented, a half-named
      // cam would guess the seat). Hostile values
      // refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: camlock_invalid: 'camlock' must be false or an object {fly, dia_mm?, cam_dia_mm?, cam_depth_mm?, cam_bolt_dia_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, CAMLOCK_KEYS, new Set(["fly"]), `${where}: camlock`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: camlock_fly_invalid: 'camlock.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        for (const k of ["dia_mm", "cam_dia_mm", "cam_depth_mm", "cam_bolt_dia_mm"] as const) {
          if (k in value) {
            const t = value[k];
            if (!isNum(t) || t <= 0 || t > 1000) {
              configFail(
                `${where}: camlock_tool_invalid: 'camlock.${k}' must be a number in (0, 1000] (the recorded ${k === "dia_mm" ? "endmill diameter" : "cam dimension"}), got ${JSON.stringify(t)}`,
              );
            }
          }
        }
        const camKeys = ["cam_dia_mm", "cam_depth_mm", "cam_bolt_dia_mm"]
          .filter((k) => k in value);
        if (camKeys.length !== 0 && camKeys.length !== 3) {
          configFail(
            `${where}: camlock_dims_invalid: 'camlock' cam dims must name cam_dia_mm + cam_depth_mm + cam_bolt_dia_mm together (got ${camKeys.join(", ")}) — a half-named cam would guess the seat clearance`,
          );
        }
      }
      out[key] = value;
    } else if (key === "shelfpin") {
      // Modeled shelf-pin fly (v428shelfpin): opt-in
      // only, sibling of hingecup. false = off; an
      // object must name fly true/false; a config tool
      // names dia_mm and the pin names dia/length
      // together (tool/pin data never invented, a
      // half-named pin would guess the fit). Hostile
      // values refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: shelfpin_invalid: 'shelfpin' must be false or an object {fly, dia_mm?, pin_dia_mm?, pin_length_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, SHELFPIN_KEYS, new Set(["fly"]), `${where}: shelfpin`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: shelfpin_fly_invalid: 'shelfpin.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        for (const k of ["dia_mm", "pin_dia_mm", "pin_length_mm"] as const) {
          if (k in value) {
            const t = value[k];
            if (!isNum(t) || t <= 0 || t > 1000) {
              configFail(
                `${where}: shelfpin_tool_invalid: 'shelfpin.${k}' must be a number in (0, 1000] (the recorded ${k === "dia_mm" ? "tool diameter" : "pin dimension"}), got ${JSON.stringify(t)}`,
              );
            }
          }
        }
        const pinKeys = ["pin_dia_mm", "pin_length_mm"]
          .filter((k) => k in value);
        if (pinKeys.length !== 0 && pinKeys.length !== 2) {
          configFail(
            `${where}: shelfpin_dims_invalid: 'shelfpin' pin dims must name pin_dia_mm + pin_length_mm together (got ${pinKeys.join(", ")}) — a half-named pin would guess the fit clearance`,
          );
        }
      }
      out[key] = value;
    } else if (key === "foldvgroove") {
      // Modeled fold V-groove fly (v428foldvgroove):
      // opt-in only, sibling of engraving/shelfpin.
      // false = off; an object must name fly true/false;
      // a config V-bit names BOTH angle and diameter (a
      // half-named bit invents tool data); fold_angle_deg
      // is the optional recorded interior fold corner
      // angle. Hostile values refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: foldvgroove_invalid: 'foldvgroove' must be false or an object {fly, vbit_angle_deg?, vbit_dia_mm?, angle_tolerance_deg?, fold_angle_deg?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, FOLDVGROOVE_KEYS, new Set(["fly"]), `${where}: foldvgroove`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: foldvgroove_fly_invalid: 'foldvgroove.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        const hasAngle = "vbit_angle_deg" in value;
        const hasDia = "vbit_dia_mm" in value;
        if (hasAngle !== hasDia) {
          configFail(
            `${where}: foldvgroove_vbit_incomplete: 'foldvgroove.vbit_angle_deg' and 'foldvgroove.vbit_dia_mm' must be named together (a half-named V-bit would invent tool data)`,
          );
        }
        if (hasAngle) {
          const a = value["vbit_angle_deg"];
          if (!isNum(a) || a <= 0 || a >= 180) {
            configFail(
              `${where}: foldvgroove_vbit_angle_invalid: 'foldvgroove.vbit_angle_deg' must be a number in (0, 180), got ${JSON.stringify(a)}`,
            );
          }
          const d = value["vbit_dia_mm"];
          if (!isNum(d) || d <= 0 || d > 1000) {
            configFail(
              `${where}: foldvgroove_vbit_dia_invalid: 'foldvgroove.vbit_dia_mm' must be a number in (0, 1000], got ${JSON.stringify(d)}`,
            );
          }
        }
        if ("angle_tolerance_deg" in value) {
          const t = value["angle_tolerance_deg"];
          if (!isNum(t) || t <= 0 || t > 15) {
            configFail(
              `${where}: foldvgroove_angle_tolerance_invalid: 'foldvgroove.angle_tolerance_deg' must be a number in (0, 15], got ${JSON.stringify(t)}`,
            );
          }
        }
        if ("fold_angle_deg" in value) {
          const t = value["fold_angle_deg"];
          if (!isNum(t) || t <= 0 || t >= 180) {
            configFail(
              `${where}: foldvgroove_fold_angle_invalid: 'foldvgroove.fold_angle_deg' must be a number in (0, 180) (the recorded interior fold corner angle), got ${JSON.stringify(t)}`,
            );
          }
        }
      }
      out[key] = value;
    } else if (key === "commonline") {
      // Common-line shared-edge fly (v428commonline):
      // opt-in only, sibling of kerfbend. false = off;
      // an object must name fly true/false; dia_mm
      // optionally records the kerf tool diameter
      // (tool data never invented). Hostile values
      // refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: commonline_invalid: 'commonline' must be false or an object {fly, dia_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, COMMONLINE_KEYS, new Set(["fly"]), `${where}: commonline`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: commonline_fly_invalid: 'commonline.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        if ("dia_mm" in value) {
          const t = value["dia_mm"];
          if (!isNum(t) || t <= 0 || t > 25.4) {
            configFail(
              `${where}: commonline_tool_invalid: 'commonline.dia_mm' must be a number in (0, 25.4] (the recorded kerf tool diameter), got ${JSON.stringify(t)}`,
            );
          }
        }
      }
      out[key] = value;
    } else if (key === "peckdrill") {
      // Measured peck drill fly (v428peckdrill):
      // opt-in only, sibling of penciltrace. false =
      // off; an object must name fly true/false; a
      // config drill names dia_mm, the cycle names
      // peck_increment_mm / retract_mm (tool data
      // never invented). Hostile values refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: peckdrill_invalid: 'peckdrill' must be false or an object {fly, dia_mm?, peck_increment_mm?, retract_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, PECKDRILL_KEYS, new Set(["fly"]), `${where}: peckdrill`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: peckdrill_fly_invalid: 'peckdrill.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        for (const k of ["dia_mm", "peck_increment_mm", "retract_mm"] as const) {
          if (k in value) {
            const t = value[k];
            if (!isNum(t) || t <= 0 || t > 1000) {
              configFail(
                `${where}: peckdrill_tool_invalid: 'peckdrill.${k}' must be a number in (0, 1000] (the recorded ${k === "dia_mm" ? "drill diameter" : k === "peck_increment_mm" ? "peck increment" : "retract height"}), got ${JSON.stringify(t)}`,
              );
            }
          }
        }
      }
      out[key] = value;
    } else if (key === "spotdrill") {
      // Spot/center drill fly (v428spotdrill): opt-in
      // only, sibling of peckdrill. false = off; an
      // object must name fly true/false; a config spot
      // drill names dia_mm + angle_deg, the spot names
      // spot_dia_mm (tool data never invented). Hostile
      // values refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: spotdrill_invalid: 'spotdrill' must be false or an object {fly, dia_mm?, angle_deg?, spot_dia_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, SPOTDRILL_KEYS, new Set(["fly"]), `${where}: spotdrill`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: spotdrill_fly_invalid: 'spotdrill.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        for (const k of ["dia_mm", "angle_deg", "spot_dia_mm"] as const) {
          if (k in value) {
            const t = value[k];
            if (!isNum(t) || t <= 0 || t > 1000) {
              configFail(
                `${where}: spotdrill_tool_invalid: 'spotdrill.${k}' must be a number in (0, 1000] (the recorded ${k === "dia_mm" ? "spot drill diameter" : k === "angle_deg" ? "spot drill included angle" : "spot diameter"}), got ${JSON.stringify(t)}`,
              );
            }
          }
        }
      }
      out[key] = value;
    } else if (key === "reamerfinish") {
      // Precision reaming fly (v428reamerfinish):
      // opt-in only, sibling of spotdrill. false = off;
      // an object must name fly true/false; a config
      // reamer names dia_mm, the undersize drill names
      // drill_dia_mm, the radial allowance stock_mm
      // (tool data never invented). Hostile values
      // refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: reamerfinish_invalid: 'reamerfinish' must be false or an object {fly, dia_mm?, drill_dia_mm?, stock_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, REAMERFINISH_KEYS, new Set(["fly"]), `${where}: reamerfinish`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: reamerfinish_fly_invalid: 'reamerfinish.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        for (const k of ["dia_mm", "drill_dia_mm", "stock_mm"] as const) {
          if (k in value) {
            const t = value[k];
            if (!isNum(t) || t <= 0 || t > 1000) {
              configFail(
                `${where}: reamerfinish_tool_invalid: 'reamerfinish.${k}' must be a number in (0, 1000] (the recorded ${k === "dia_mm" ? "reamer diameter" : k === "drill_dia_mm" ? "undersize drill diameter" : "radial stock allowance"}), got ${JSON.stringify(t)}`,
              );
            }
          }
        }
      }
      out[key] = value;
    } else if (key === "rigidtapping") {
      // Rigid tapping fly (v428rigidtapping): opt-in
      // only, sibling of reamerfinish/thread_milling.
      // false = off; an object must name fly true/false
      // and the metric thread spec (pitch always
      // named); a config tap names dia + pitch + reach
      // together (a half-named tap invents tool data);
      // spindle_rpm is the recorded synchronized speed
      // (feed = pitch x spindle, never a table).
      // Hostile values refuse by name, never clamped.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: rigidtapping_invalid: 'rigidtapping' must be false or an object {fly, thread, tap_dia_mm?, tap_pitch_mm?, tap_reach_mm?, spindle_rpm?, thread_depth_mm?, hole_tolerance_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, RIGIDTAPPING_KEYS, new Set(["fly", "thread"]), `${where}: rigidtapping`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: rigidtapping_fly_invalid: 'rigidtapping.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        if (parseThreadSpec(value["thread"]) === null) {
          configFail(
            `${where}: rigidtapping_thread_invalid: 'rigidtapping.thread' must be a metric thread spec "M<major>x<pitch>" (e.g. "M6x1.0", pitch always named), got ${JSON.stringify(value["thread"])}`,
          );
        }
        const tapKeys = ["tap_dia_mm", "tap_pitch_mm", "tap_reach_mm"]
          .filter((k) => k in value);
        if (tapKeys.length !== 0 && tapKeys.length !== 3) {
          configFail(
            `${where}: rigidtapping_tool_incomplete: 'rigidtapping.tap_dia_mm', 'tap_pitch_mm' and 'tap_reach_mm' must be named together (a half-named tap would invent tool data)`,
          );
        }
        for (const k of tapKeys) {
          const t = value[k];
          if (!isNum(t) || t <= 0 || t > 1000) {
            configFail(
              `${where}: rigidtapping_tool_invalid: 'rigidtapping.${k}' must be a number in (0, 1000], got ${JSON.stringify(t)}`,
            );
          }
        }
        if ("spindle_rpm" in value) {
          const t = value["spindle_rpm"];
          if (!isNum(t) || t <= 0 || t > 100000) {
            configFail(
              `${where}: rigidtapping_spindle_invalid: 'rigidtapping.spindle_rpm' must be a number in (0, 100000] (the recorded synchronized spindle speed), got ${JSON.stringify(t)}`,
            );
          }
        }
        if ("thread_depth_mm" in value) {
          const t = value["thread_depth_mm"];
          if (!isNum(t) || t <= 0 || t > 1000) {
            configFail(
              `${where}: rigidtapping_depth_invalid: 'rigidtapping.thread_depth_mm' must be a number in (0, 1000], got ${JSON.stringify(t)}`,
            );
          }
        }
        if ("hole_tolerance_mm" in value) {
          const t = value["hole_tolerance_mm"];
          if (!isNum(t) || t < 0 || t > 0.5) {
            configFail(
              `${where}: rigidtapping_hole_tolerance_invalid: 'rigidtapping.hole_tolerance_mm' must be a number in [0, 0.5], got ${JSON.stringify(t)}`,
            );
          }
        }
      }
      out[key] = value;
    } else if (key === "helicalbore") {
      // Helical bore fly (v428helicalbore): opt-in
      // only, sibling of peckdrill. false = off; an
      // object must name fly true/false; a config
      // endmill names dia_mm, the helix names
      // pitch_mm (tool data never invented). Hostile
      // values refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: helicalbore_invalid: 'helicalbore' must be false or an object {fly, dia_mm?, pitch_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, HELICALBORE_KEYS, new Set(["fly"]), `${where}: helicalbore`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: helicalbore_fly_invalid: 'helicalbore.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        for (const k of ["dia_mm", "pitch_mm"] as const) {
          if (k in value) {
            const t = value[k];
            if (!isNum(t) || t <= 0 || t > 1000) {
              configFail(
                `${where}: helicalbore_tool_invalid: 'helicalbore.${k}' must be a number in (0, 1000] (the recorded ${k === "dia_mm" ? "endmill diameter" : "helix pitch"}), got ${JSON.stringify(t)}`,
              );
            }
          }
        }
      }
      out[key] = value;
    } else if (key === "trochoidalslot") {
      // Trochoidal slot fly (v428trochoidalslot):
      // opt-in only, sibling of peckdrill. false =
      // off; an object must name fly true/false; a
      // config endmill names dia_mm, the loops name
      // pitch_mm / stepdown_mm (tool data never
      // invented). Hostile values refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: trochoidalslot_invalid: 'trochoidalslot' must be false or an object {fly, dia_mm?, pitch_mm?, stepdown_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, TROCHOIDALSLOT_KEYS, new Set(["fly"]), `${where}: trochoidalslot`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: trochoidalslot_fly_invalid: 'trochoidalslot.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        for (const k of ["dia_mm", "pitch_mm", "stepdown_mm"] as const) {
          if (k in value) {
            const t = value[k];
            if (!isNum(t) || t <= 0 || t > 1000) {
              configFail(
                `${where}: trochoidalslot_tool_invalid: 'trochoidalslot.${k}' must be a number in (0, 1000] (the recorded ${k === "dia_mm" ? "endmill diameter" : k === "pitch_mm" ? "loop pitch" : "stepdown"}), got ${JSON.stringify(t)}`,
              );
            }
          }
        }
      }
      out[key] = value;
    } else if (key === "rampentry") {
      // Ramp entry fly (v428rampentry): opt-in only,
      // sibling of trochoidalslot. false = off; an
      // object must name fly true/false; a config
      // endmill names dia_mm, the entry names
      // angle_deg / stepdown_mm / stepover_mm (tool
      // data never invented). Hostile values refuse
      // by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: rampentry_invalid: 'rampentry' must be false or an object {fly, dia_mm?, angle_deg?, stepdown_mm?, stepover_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, RAMPENTRY_KEYS, new Set(["fly"]), `${where}: rampentry`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: rampentry_fly_invalid: 'rampentry.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        for (const k of ["dia_mm", "angle_deg", "stepdown_mm", "stepover_mm"] as const) {
          if (k in value) {
            const t = value[k];
            if (!isNum(t) || t <= 0 || t > 1000) {
              configFail(
                `${where}: rampentry_tool_invalid: 'rampentry.${k}' must be a number in (0, 1000] (the recorded ${k === "dia_mm" ? "endmill diameter" : k === "angle_deg" ? "ramp angle" : k === "stepdown_mm" ? "stepdown" : "stepover"}), got ${JSON.stringify(t)}`,
              );
            }
          }
        }
      }
      out[key] = value;
    } else if (key === "plungeroughing") {
      // Plunge roughing fly (v428plungeroughing):
      // opt-in only, sibling of rampentry. false =
      // off; an object must name fly true/false; a
      // config endmill names dia_mm, the grid names
      // pitch_mm / wall_allowance_mm /
      // floor_allowance_mm (tool data never
      // invented). Hostile values refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: plungeroughing_invalid: 'plungeroughing' must be false or an object {fly, dia_mm?, pitch_mm?, wall_allowance_mm?, floor_allowance_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, PLUNGEROUGHING_KEYS, new Set(["fly"]), `${where}: plungeroughing`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: plungeroughing_fly_invalid: 'plungeroughing.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        for (const k of ["dia_mm", "pitch_mm", "wall_allowance_mm", "floor_allowance_mm"] as const) {
          if (k in value) {
            const t = value[k];
            if (!isNum(t) || t <= 0 || t > 1000) {
              configFail(
                `${where}: plungeroughing_tool_invalid: 'plungeroughing.${k}' must be a number in (0, 1000] (the recorded ${k === "dia_mm" ? "endmill diameter" : k === "pitch_mm" ? "grid pitch" : k === "wall_allowance_mm" ? "wall allowance" : "floor allowance"}), got ${JSON.stringify(t)}`,
              );
            }
          }
        }
      }
      out[key] = value;
    } else if (key === "spiralfinish") {
      // Spiral finish fly (v428spiralfinish): opt-in
      // only, sibling of rampentry. false = off; an
      // object must name fly true/false; a config
      // finishing tool names dia_mm + tool_kind
      // (endmill/ball-nose), the finish names
      // stepover_mm / stepdown_mm (tool data never
      // invented). Hostile values refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: spiralfinish_invalid: 'spiralfinish' must be false or an object {fly, dia_mm?, tool_kind?, stepover_mm?, stepdown_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, SPIRALFINISH_KEYS, new Set(["fly"]), `${where}: spiralfinish`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: spiralfinish_fly_invalid: 'spiralfinish.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        if ("tool_kind" in value &&
            value["tool_kind"] !== "endmill" &&
            value["tool_kind"] !== "ball-nose") {
          configFail(
            `${where}: spiralfinish_tool_invalid: 'spiralfinish.tool_kind' must be "endmill" or "ball-nose" (the recorded finishing tool), got ${JSON.stringify(value["tool_kind"])}`,
          );
        }
        for (const k of ["dia_mm", "stepover_mm", "stepdown_mm"] as const) {
          if (k in value) {
            const tv = value[k];
            if (!isNum(tv) || tv <= 0 || tv > 1000) {
              configFail(
                `${where}: spiralfinish_tool_invalid: 'spiralfinish.${k}' must be a number in (0, 1000] (the recorded ${k === "dia_mm" ? "finishing tool diameter" : k === "stepover_mm" ? "finishing stepover" : "stepdown"}), got ${JSON.stringify(tv)}`,
              );
            }
          }
        }
      }
      out[key] = value;
    } else if (key === "flatlandfinish") {
      // Flatland finish fly (v428flatlandfinish):
      // opt-in only, sibling of spiralfinish. false = off; an
      // object must name fly true/false; a config
      // finishing tool names dia_mm + tool_kind
      // (endmill/ball-nose), the finish names
      // stepover_mm / stepdown_mm (tool data never
      // invented). Hostile values refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: flatlandfinish_invalid: 'flatlandfinish' must be false or an object {fly, dia_mm?, tool_kind?, stepover_mm?, stepdown_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, FLATLANDFINISH_KEYS, new Set(["fly"]), `${where}: flatlandfinish`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: flatlandfinish_fly_invalid: 'flatlandfinish.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        if ("tool_kind" in value &&
            value["tool_kind"] !== "endmill" &&
            value["tool_kind"] !== "ball-nose") {
          configFail(
            `${where}: flatlandfinish_tool_invalid: 'flatlandfinish.tool_kind' must be "endmill" or "ball-nose" (the recorded finishing tool), got ${JSON.stringify(value["tool_kind"])}`,
          );
        }
        for (const k of ["dia_mm", "stepover_mm", "stepdown_mm"] as const) {
          if (k in value) {
            const tv = value[k];
            if (!isNum(tv) || tv <= 0 || tv > 1000) {
              configFail(
                `${where}: flatlandfinish_tool_invalid: 'flatlandfinish.${k}' must be a number in (0, 1000] (the recorded ${k === "dia_mm" ? "finishing tool diameter" : k === "stepover_mm" ? "finishing stepover" : "stepdown"}), got ${JSON.stringify(tv)}`,
              );
            }
          }
        }
      }
      out[key] = value;
    } else if (key === "leadinout") {
      // Profile lead-in/out fly (v428leadinout):
      // opt-in only, sibling of trochoidalslot. false
      // = off; an object must name fly true/false; a
      // config endmill names dia_mm, the tangent arcs
      // name radius_mm / angle_deg / overlap_mm (tool
      // data never invented). Hostile values refuse
      // by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: leadinout_invalid: 'leadinout' must be false or an object {fly, dia_mm?, radius_mm?, angle_deg?, overlap_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, LEADINOUT_KEYS, new Set(["fly"]), `${where}: leadinout`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: leadinout_fly_invalid: 'leadinout.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        for (const k of ["dia_mm", "radius_mm", "angle_deg", "overlap_mm"] as const) {
          if (k in value) {
            const t = value[k];
            if (!isNum(t) || t <= 0 || t > 1000) {
              configFail(
                `${where}: leadinout_tool_invalid: 'leadinout.${k}' must be a number in (0, 1000] (the recorded ${k === "dia_mm" ? "endmill diameter" : k === "radius_mm" ? "lead arc radius" : k === "angle_deg" ? "lead arc angle" : "overlap"}), got ${JSON.stringify(t)}`,
              );
            }
          }
        }
      }
      out[key] = value;
    } else if (key === "onionskin") {
      // Onion-skin holding fly (v428onionskin):
      // opt-in only, sibling of leadinout. false =
      // off; an object must name fly true/false; a
      // config endmill names dia_mm, the skin names
      // skin_mm (tool/skin data never invented).
      // Hostile values refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: onionskin_invalid: 'onionskin' must be false or an object {fly, dia_mm?, skin_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, ONIONSKIN_KEYS, new Set(["fly"]), `${where}: onionskin`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: onionskin_fly_invalid: 'onionskin.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        for (const k of ["dia_mm", "skin_mm"] as const) {
          if (k in value) {
            const t = value[k];
            if (!isNum(t) || t <= 0 || t > 1000) {
              configFail(
                `${where}: onionskin_tool_invalid: 'onionskin.${k}' must be a number in (0, 1000] (the recorded ${k === "dia_mm" ? "endmill diameter" : "skin thickness"}), got ${JSON.stringify(t)}`,
              );
            }
          }
        }
      }
      out[key] = value;
    } else if (key === "tenon") {
      // Modeled tenon fly
      // (v428tenonedge): opt-in only, sibling of
      // dado. false = off; an object must name fly
      // true/false; a config endmill names dia_mm and
      // the mating mortise names width/length/depth
      // together (tool/mortise data never invented, a
      // half-named mortise would guess clearance).
      // Hostile values refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: tenon_invalid: 'tenon' must be false or an object {fly, dia_mm?, mortise_width_mm?, mortise_length_mm?, mortise_depth_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, TENON_KEYS, new Set(["fly"]), `${where}: tenon`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: tenon_fly_invalid: 'tenon.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        for (const k of ["dia_mm", "mortise_width_mm", "mortise_length_mm", "mortise_depth_mm"] as const) {
          if (k in value) {
            const t = value[k];
            if (!isNum(t) || t <= 0 || t > 1000) {
              configFail(
                `${where}: tenon_tool_invalid: 'tenon.${k}' must be a number in (0, 1000] (the recorded ${k === "dia_mm" ? "endmill diameter" : "mating mortise dimension"}), got ${JSON.stringify(t)}`,
              );
            }
          }
        }
        const mortiseKeys = ["mortise_width_mm", "mortise_length_mm", "mortise_depth_mm"]
          .filter((k) => k in value);
        if (mortiseKeys.length !== 0 && mortiseKeys.length !== 3) {
          configFail(
            `${where}: tenon_mortise_invalid: 'tenon' mortise dims must name mortise_width_mm + mortise_length_mm + mortise_depth_mm together (got ${mortiseKeys.join(", ")}) — a half-named mortise would guess the mating clearance`,
          );
        }
      }
      out[key] = value;
    } else if (key === "ventslot") {
      // Modeled vent slot fly (v428ventslot): opt-in
      // only, sibling of shelfpin. false = off; an
      // object must name fly true/false; a config tool
      // names dia_mm and the airflow requirement names
      // required_open_area_mm2 (tool/requirement data
      // never invented). Hostile values refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: ventslot_invalid: 'ventslot' must be false or an object {fly, dia_mm?, required_open_area_mm2?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, VENTSLOT_KEYS, new Set(["fly"]), `${where}: ventslot`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: ventslot_fly_invalid: 'ventslot.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        for (const k of ["dia_mm", "required_open_area_mm2"] as const) {
          if (k in value) {
            const t = value[k];
            if (!isNum(t) || t <= 0 || t > 1000000) {
              configFail(
                `${where}: ventslot_tool_invalid: 'ventslot.${k}' must be a number in (0, 1000000] (the recorded ${k === "dia_mm" ? "tool diameter" : "required open area"}), got ${JSON.stringify(t)}`,
              );
            }
          }
        }
      }
      out[key] = value;
    } else if (key === "orringgroove") {
      // Modeled O-ring groove fly (v428orringgroove):
      // opt-in only, sibling of ventslot. false = off;
      // an object must name fly true/false; a config
      // tool names dia_mm and the recorded ring names
      // ring_cross_section_mm + ring_inner_dia_mm
      // together (tool/ring data never invented, a
      // half-named ring would guess the seat squeeze).
      // Hostile values refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: orringgroove_invalid: 'orringgroove' must be false or an object {fly, dia_mm?, ring_cross_section_mm?, ring_inner_dia_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, ORRINGGROOVE_KEYS, new Set(["fly"]), `${where}: orringgroove`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: orringgroove_fly_invalid: 'orringgroove.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        for (const k of ["dia_mm", "ring_cross_section_mm", "ring_inner_dia_mm"] as const) {
          if (k in value) {
            const t = value[k];
            if (!isNum(t) || t <= 0 || t > 1000) {
              configFail(
                `${where}: orringgroove_tool_invalid: 'orringgroove.${k}' must be a number in (0, 1000] (the recorded ${k === "dia_mm" ? "tool diameter" : "ring dimension"}), got ${JSON.stringify(t)}`,
              );
            }
          }
        }
        // A half-named ring is refused by name in
        // the classifier (orringgroove_not_flown),
        // where the measured groove is named too.
      }
      out[key] = value;
    } else if (key === "kerfbend") {
      // Modeled kerf-bend fly (v428kerfbend): opt-in
      // only, sibling of ventslot. false = off; an
      // object must name fly true/false; a config tool
      // names dia_mm and the bend names radius+angle
      // together (tool/bend data never invented, a
      // half-named bend would guess clearance).
      // Hostile values refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: kerfbend_invalid: 'kerfbend' must be false or an object {fly, dia_mm?, bend_radius_mm?, bend_angle_deg?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, KERFBEND_KEYS, new Set(["fly"]), `${where}: kerfbend`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: kerfbend_fly_invalid: 'kerfbend.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        for (const k of ["dia_mm", "bend_radius_mm", "bend_angle_deg"] as const) {
          if (k in value) {
            const t = value[k];
            const cap = k === "bend_angle_deg" ? 180 : 1000;
            if (!isNum(t) || t <= 0 || t > cap) {
              configFail(
                `${where}: kerfbend_tool_invalid: 'kerfbend.${k}' must be a number in (0, ${cap}] (the recorded ${k === "dia_mm" ? "tool diameter" : "bend dimension"}), got ${JSON.stringify(t)}`,
              );
            }
          }
        }
        const bendKeys = ["bend_radius_mm", "bend_angle_deg"]
          .filter((k) => k in value);
        if (bendKeys.length !== 0 && bendKeys.length !== 2) {
          configFail(
            `${where}: kerfbend_bend_invalid: 'kerfbend' bend dims must name bend_radius_mm + bend_angle_deg together (got ${bendKeys.join(", ")}) — a half-named bend would guess the bend clearance`,
          );
        }
      }
      out[key] = value;
    } else if (key === "penciltrace") {
      // Modeled pencil trace fly (v428penciltrace):
      // opt-in only, sibling of kerfbend. false = off;
      // an object must name fly true/false; a config
      // tool names ball_dia_mm and the raster names
      // raster_stepover_mm (tool/stepover data never
      // invented). Hostile values refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: penciltrace_invalid: 'penciltrace' must be false or an object {fly, ball_dia_mm?, raster_stepover_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, PENCILTRACE_KEYS, new Set(["fly"]), `${where}: penciltrace`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: penciltrace_fly_invalid: 'penciltrace.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        for (const k of ["ball_dia_mm", "raster_stepover_mm"] as const) {
          if (k in value) {
            const t = value[k];
            if (!isNum(t) || t <= 0 || t > 1000) {
              configFail(
                `${where}: penciltrace_tool_invalid: 'penciltrace.${k}' must be a number in (0, 1000] (the recorded ${k === "ball_dia_mm" ? "ball-nose diameter" : "raster stepover"}), got ${JSON.stringify(t)}`,
              );
            }
          }
        }
      }
      out[key] = value;
    } else if (key === "tenon") {
      // Modeled tenon fly
      // (v428tenonedge): opt-in only, sibling of
      // dado. false = off; an object must name fly
      // true/false; a config endmill names dia_mm and
      // the mating mortise names width/length/depth
      // together (tool/mortise data never invented, a
      // half-named mortise would guess clearance).
      // Hostile values refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: tenon_invalid: 'tenon' must be false or an object {fly, dia_mm?, mortise_width_mm?, mortise_length_mm?, mortise_depth_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, TENON_KEYS, new Set(["fly"]), `${where}: tenon`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: tenon_fly_invalid: 'tenon.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        for (const k of ["dia_mm", "mortise_width_mm", "mortise_length_mm", "mortise_depth_mm"] as const) {
          if (k in value) {
            const t = value[k];
            if (!isNum(t) || t <= 0 || t > 1000) {
              configFail(
                `${where}: tenon_tool_invalid: 'tenon.${k}' must be a number in (0, 1000] (the recorded ${k === "dia_mm" ? "endmill diameter" : "mating mortise dimension"}), got ${JSON.stringify(t)}`,
              );
            }
          }
        }
        const mortiseKeys = ["mortise_width_mm", "mortise_length_mm", "mortise_depth_mm"]
          .filter((k) => k in value);
        if (mortiseKeys.length !== 0 && mortiseKeys.length !== 3) {
          configFail(
            `${where}: tenon_mortise_invalid: 'tenon' mortise dims must name mortise_width_mm + mortise_length_mm + mortise_depth_mm together (got ${mortiseKeys.join(", ")}) — a half-named mortise would guess the mating clearance`,
          );
        }
      }
      out[key] = value;
    } else if (key === "waterline") {
      // Modeled waterline fly (v428waterline): opt-in
      // only, sibling of penciltrace. false = off; an
      // object must name fly true/false; a config tool
      // names ball_dia_mm, the contour levels name
      // stepdown_mm and the raster names
      // raster_stepover_mm (tool/stepdown/stepover data
      // never invented). Hostile values refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: waterline_invalid: 'waterline' must be false or an object {fly, ball_dia_mm?, stepdown_mm?, raster_stepover_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, WATERLINE_KEYS, new Set(["fly"]), `${where}: waterline`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: waterline_fly_invalid: 'waterline.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        for (const k of ["ball_dia_mm", "stepdown_mm", "raster_stepover_mm"] as const) {
          if (k in value) {
            const t = value[k];
            if (!isNum(t) || t <= 0 || t > 1000) {
              configFail(
                `${where}: waterline_tool_invalid: 'waterline.${k}' must be a number in (0, 1000] (the recorded ${k === "ball_dia_mm" ? "ball-nose diameter" : k === "stepdown_mm" ? "Z stepdown" : "raster stepover"}), got ${JSON.stringify(t)}`,
              );
            }
          }
        }
      }
      out[key] = value;
    } else if (key === "flowline") {
      // Modeled flowline fly (v428flowline): opt-in
      // only, sibling of waterline. false = off; an
      // object must name fly true/false; a config tool
      // names ball_dia_mm, the flow passes name
      // stepover_mm and the raster names
      // raster_stepover_mm (tool/stepover data never
      // invented). Hostile values refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: flowline_invalid: 'flowline' must be false or an object {fly, ball_dia_mm?, stepover_mm?, raster_stepover_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, FLOWLINE_KEYS, new Set(["fly"]), `${where}: flowline`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: flowline_fly_invalid: 'flowline.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        for (const k of ["ball_dia_mm", "stepover_mm", "raster_stepover_mm"] as const) {
          if (k in value) {
            const t = value[k];
            if (!isNum(t) || t <= 0 || t > 1000) {
              configFail(
                `${where}: flowline_tool_invalid: 'flowline.${k}' must be a number in (0, 1000] (the recorded ${k === "ball_dia_mm" ? "ball-nose diameter" : k === "stepover_mm" ? "arc stepover" : "raster stepover"}), got ${JSON.stringify(t)}`,
              );
            }
          }
        }
      }
      out[key] = value;
    } else if (key === "ogee") {
      // Modeled ogee edge fly (v428ogeeedge): opt-in
      // only, sibling of fluting. false = off; an object
      // must name fly true/false; a config ogee bit names
      // dia + profile width/height + concave/convex radii
      // together (a half-named form bit would invent tool
      // data; a ball-nose/roundover dia is not an ogee
      // bit — never silently substituted). Hostile values
      // refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: ogee_invalid: 'ogee' must be false or an object {fly, dia_mm?, profile_width_mm?, profile_height_mm?, concave_radius_mm?, convex_radius_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, OGEE_KEYS, new Set(["fly"]), `${where}: ogee`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: ogee_fly_invalid: 'ogee.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        const toolKeys = [
          "dia_mm", "profile_width_mm", "profile_height_mm",
          "concave_radius_mm", "convex_radius_mm",
        ] as const;
        const named = toolKeys.filter((k) => k in value);
        if (named.length > 0 && named.length < toolKeys.length) {
          configFail(
            `${where}: ogee_tool_incomplete: 'ogee.dia_mm', 'profile_width_mm', 'profile_height_mm', 'concave_radius_mm' and 'convex_radius_mm' must be named together (a half-named ogee bit would invent tool data)`,
          );
        }
        for (const k of named) {
          const t = value[k];
          if (!isNum(t) || t <= 0 || t > 1000) {
            configFail(
              `${where}: ogee_tool_invalid: 'ogee.${k}' must be a number in (0, 1000] (the recorded ogee bit), got ${JSON.stringify(t)}`,
            );
          }
        }
        if (named.length === toolKeys.length &&
            (value["dia_mm"] as number) / 2 <=
              (value["profile_width_mm"] as number)) {
          configFail(
            `${where}: ogee_tool_invalid: ogee bit dia ${value["dia_mm"]} mm leaves no bearing radius against profile width ${value["profile_width_mm"]} mm — record the real bit`,
          );
        }
      }
      out[key] = value;
    } else if (key === "cove") {
      // Modeled cove edge fly (v428coveedge): opt-in
      // only, sibling of ogee. false = off; an object
      // must name fly true/false; a config cove bit names
      // dia + profile width/height + radius together (a
      // half-named form bit would invent tool data; a
      // ball-nose/roundover/ogee/core-box dia is not a
      // cove bit — never silently substituted). Hostile
      // values refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: cove_invalid: 'cove' must be false or an object {fly, dia_mm?, profile_width_mm?, profile_height_mm?, radius_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, COVE_KEYS, new Set(["fly"]), `${where}: cove`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: cove_fly_invalid: 'cove.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        const toolKeys = [
          "dia_mm", "profile_width_mm", "profile_height_mm",
          "radius_mm",
        ] as const;
        const named = toolKeys.filter((k) => k in value);
        if (named.length > 0 && named.length < toolKeys.length) {
          configFail(
            `${where}: cove_tool_incomplete: 'cove.dia_mm', 'profile_width_mm', 'profile_height_mm' and 'radius_mm' must be named together (a half-named cove bit would invent tool data)`,
          );
        }
        for (const k of named) {
          const t = value[k];
          if (!isNum(t) || t <= 0 || t > 1000) {
            configFail(
              `${where}: cove_tool_invalid: 'cove.${k}' must be a number in (0, 1000] (the recorded cove bit), got ${JSON.stringify(t)}`,
            );
          }
        }
        if (named.length === toolKeys.length &&
            (value["dia_mm"] as number) / 2 <=
              (value["profile_width_mm"] as number)) {
          configFail(
            `${where}: cove_tool_invalid: cove bit dia ${value["dia_mm"]} mm leaves no bearing radius against profile width ${value["profile_width_mm"]} mm — record the real bit`,
          );
        }
      }
      out[key] = value;
    } else if (key === "bead") {
      // Modeled bead edge fly (v428beadedge): opt-in
      // only, sibling of ogee. false = off; an object
      // must name fly true/false; a config bead bit names
      // dia + profile width/height + bead/quirk radii
      // together, quirk_radius_mm 0 for a plain bead
      // bit with no quirk groove (a
      // half-named form bit would invent tool data; a
      // ball-nose/roundover/cove/ogee/core-box dia is not a
      // bead bit — never silently substituted). Hostile
      // values refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: bead_invalid: 'bead' must be false or an object {fly, dia_mm?, profile_width_mm?, profile_height_mm?, bead_radius_mm?, quirk_radius_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, BEAD_KEYS, new Set(["fly"]), `${where}: bead`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: bead_fly_invalid: 'bead.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        const toolKeys = [
          "dia_mm", "profile_width_mm", "profile_height_mm",
          "bead_radius_mm", "quirk_radius_mm",
        ] as const;
        const named = toolKeys.filter((k) => k in value);
        if (named.length > 0 && named.length < toolKeys.length) {
          configFail(
            `${where}: bead_tool_incomplete: 'bead.dia_mm', 'profile_width_mm', 'profile_height_mm', 'bead_radius_mm' and 'quirk_radius_mm' must be named together (a half-named bead bit would invent tool data)`,
          );
        }
        for (const k of named) {
          const t = value[k];
          if (!isNum(t) || t < (k === "quirk_radius_mm" ? 0 : 0) ||
              (k !== "quirk_radius_mm" && t <= 0) || t > 1000) {
            configFail(
              `${where}: bead_tool_invalid: 'bead.${k}' must be a number in (0, 1000] (quirk_radius_mm may be 0 — the recorded bead bit), got ${JSON.stringify(t)}`,
            );
          }
        }
        if (named.length === toolKeys.length &&
            (value["dia_mm"] as number) / 2 <=
              (value["profile_width_mm"] as number)) {
          configFail(
            `${where}: bead_tool_invalid: bead bit dia ${value["dia_mm"]} mm leaves no bearing radius against profile width ${value["profile_width_mm"]} mm — record the real bit`,
          );
        }
      }
      out[key] = value;
    } else if (key === "thumbnail") {
      // Modeled thumbnail edge fly (v428thumbnailedge):
      // opt-in only, sibling of bead. false = off; an
      // object must name fly true/false; a config
      // thumbnail bit names dia + profile width/height
      // + crown semi-axes + fillet radius together (a
      // half-named form bit would invent tool data; a
      // ball-nose/roundover/bead/cove/ogee/core-box dia
      // is not a thumbnail bit — never silently
      // substituted). Hostile values refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: thumbnail_invalid: 'thumbnail' must be false or an object {fly, dia_mm?, profile_width_mm?, profile_height_mm?, crown_a_mm?, crown_b_mm?, fillet_radius_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, THUMBNAIL_KEYS, new Set(["fly"]), `${where}: thumbnail`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: thumbnail_fly_invalid: 'thumbnail.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        const toolKeys = [
          "dia_mm", "profile_width_mm", "profile_height_mm",
          "crown_a_mm", "crown_b_mm", "fillet_radius_mm",
        ] as const;
        const named = toolKeys.filter((k) => k in value);
        if (named.length > 0 && named.length < toolKeys.length) {
          configFail(
            `${where}: thumbnail_tool_incomplete: 'thumbnail.dia_mm', 'profile_width_mm', 'profile_height_mm', 'crown_a_mm', 'crown_b_mm' and 'fillet_radius_mm' must be named together (a half-named thumbnail bit would invent tool data)`,
          );
        }
        for (const k of named) {
          const t = value[k];
          if (!isNum(t) || t <= 0 || t > 1000) {
            configFail(
              `${where}: thumbnail_tool_invalid: 'thumbnail.${k}' must be a number in (0, 1000] (the recorded thumbnail bit), got ${JSON.stringify(t)}`,
            );
          }
        }
        if (named.length === toolKeys.length &&
            (value["dia_mm"] as number) / 2 <=
              (value["profile_width_mm"] as number)) {
          configFail(
            `${where}: thumbnail_tool_invalid: thumbnail bit dia ${value["dia_mm"]} mm leaves no bearing radius against profile width ${value["profile_width_mm"]} mm — record the real bit`,
          );
        }
      }
      out[key] = value;
    } else if (key === "astragal") {
      // Modeled astragal edge fly (v428astragaledge):
      // opt-in only, sibling of bead/thumbnail. false = off; an
      // object must name fly true/false; a config
      // astragal bit names dia + profile width/height
      // + half-round radius + both quirk radii together (a
      // half-named form bit would invent tool data; a
      // ball-nose/roundover/bead/cove/ogee/core-box dia
      // is not an astragal bit — never silently
      // substituted). Hostile values refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: astragal_invalid: 'astragal' must be false or an object {fly, dia_mm?, profile_width_mm?, profile_height_mm?, bead_radius_mm?, top_quirk_radius_mm?, bottom_quirk_radius_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, ASTRAGAL_KEYS, new Set(["fly"]), `${where}: astragal`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: astragal_fly_invalid: 'astragal.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        const toolKeys = [
          "dia_mm", "profile_width_mm", "profile_height_mm",
          "bead_radius_mm", "top_quirk_radius_mm", "bottom_quirk_radius_mm",
        ] as const;
        const named = toolKeys.filter((k) => k in value);
        if (named.length > 0 && named.length < toolKeys.length) {
          configFail(
            `${where}: astragal_tool_incomplete: 'astragal.dia_mm', 'profile_width_mm', 'profile_height_mm', 'bead_radius_mm', 'top_quirk_radius_mm' and 'bottom_quirk_radius_mm' must be named together (a half-named astragal bit would invent tool data)`,
          );
        }
        for (const k of named) {
          const t = value[k];
          if (!isNum(t) || t <= 0 || t > 1000) {
            configFail(
              `${where}: astragal_tool_invalid: 'astragal.${k}' must be a number in (0, 1000] (the recorded astragal bit), got ${JSON.stringify(t)}`,
            );
          }
        }
        if (named.length === toolKeys.length &&
            (value["dia_mm"] as number) / 2 <=
              (value["profile_width_mm"] as number)) {
          configFail(
            `${where}: astragal_tool_invalid: astragal bit dia ${value["dia_mm"]} mm leaves no bearing radius against profile width ${value["profile_width_mm"]} mm — record the real bit`,
          );
        }
      }
      out[key] = value;
    } else if (key === "ovolo") {
      // Modeled ovolo edge fly (v428ovoloedge):
      // opt-in only, sibling of bead/thumbnail. false = off; an
      // object must name fly true/false; a config
      // ovolo bit names dia + profile width/height
      // + crown radius + both fillet radii together (a
      // half-named form bit would invent tool data; a
      // ball-nose/roundover/bead/cove/ogee/core-box dia
      // is not an ovolo bit — never silently
      // substituted). Hostile values refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: ovolo_invalid: 'ovolo' must be false or an object {fly, dia_mm?, profile_width_mm?, profile_height_mm?, crown_radius_mm?, top_fillet_radius_mm?, bottom_fillet_radius_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, OVOLO_KEYS, new Set(["fly"]), `${where}: ovolo`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: ovolo_fly_invalid: 'ovolo.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        const toolKeys = [
          "dia_mm", "profile_width_mm", "profile_height_mm",
          "crown_radius_mm", "top_fillet_radius_mm", "bottom_fillet_radius_mm",
        ] as const;
        const named = toolKeys.filter((k) => k in value);
        if (named.length > 0 && named.length < toolKeys.length) {
          configFail(
            `${where}: ovolo_tool_incomplete: 'ovolo.dia_mm', 'profile_width_mm', 'profile_height_mm', 'crown_radius_mm', 'top_fillet_radius_mm' and 'bottom_fillet_radius_mm' must be named together (a half-named ovolo bit would invent tool data)`,
          );
        }
        for (const k of named) {
          const t = value[k];
          if (!isNum(t) || t <= 0 || t > 1000) {
            configFail(
              `${where}: ovolo_tool_invalid: 'ovolo.${k}' must be a number in (0, 1000] (the recorded ovolo bit), got ${JSON.stringify(t)}`,
            );
          }
        }
        if (named.length === toolKeys.length &&
            (value["dia_mm"] as number) / 2 <=
              (value["profile_width_mm"] as number)) {
          configFail(
            `${where}: ovolo_tool_invalid: ovolo bit dia ${value["dia_mm"]} mm leaves no bearing radius against profile width ${value["profile_width_mm"]} mm — record the real bit`,
          );
        }
      }
      out[key] = value;
    } else if (key === "scotia") {
      // Modeled scotia edge fly (v428scotiaedge):
      // opt-in only, sibling of bead/thumbnail. false = off; an
      // object must name fly true/false; a config
      // scotia bit names dia + profile width/height
      // + scoop radius + both fillet radii together (a
      // half-named form bit would invent tool data; a
      // ball-nose/roundover/bead/cove/ogee/core-box dia
      // is not a scotia bit — never silently
      // substituted). Hostile values refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: scotia_invalid: 'scotia' must be false or an object {fly, dia_mm?, profile_width_mm?, profile_height_mm?, scoop_radius_mm?, top_fillet_radius_mm?, bottom_fillet_radius_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, SCOTIA_KEYS, new Set(["fly"]), `${where}: scotia`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: scotia_fly_invalid: 'scotia.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        const toolKeys = [
          "dia_mm", "profile_width_mm", "profile_height_mm",
          "scoop_radius_mm", "top_fillet_radius_mm", "bottom_fillet_radius_mm",
        ] as const;
        const named = toolKeys.filter((k) => k in value);
        if (named.length > 0 && named.length < toolKeys.length) {
          configFail(
            `${where}: scotia_tool_incomplete: 'scotia.dia_mm', 'profile_width_mm', 'profile_height_mm', 'scoop_radius_mm', 'top_fillet_radius_mm' and 'bottom_fillet_radius_mm' must be named together (a half-named scotia bit would invent tool data)`,
          );
        }
        for (const k of named) {
          const t = value[k];
          if (!isNum(t) || t <= 0 || t > 1000) {
            configFail(
              `${where}: scotia_tool_invalid: 'scotia.${k}' must be a number in (0, 1000] (the recorded scotia bit), got ${JSON.stringify(t)}`,
            );
          }
        }
        if (named.length === toolKeys.length &&
            (value["dia_mm"] as number) / 2 <=
              (value["profile_width_mm"] as number)) {
          configFail(
            `${where}: scotia_tool_invalid: scotia bit dia ${value["dia_mm"]} mm leaves no bearing radius against profile width ${value["profile_width_mm"]} mm — record the real bit`,
          );
        }
      }
      out[key] = value;
    } else if (key === "cavetto") {
      // Modeled cavetto edge fly (v428cavettoedge):
      // opt-in only, sibling of bead/thumbnail. false = off; an
      // object must name fly true/false; a config
      // cavetto bit names dia + profile width/height
      // + arc radius + bottom fillet radius + ledge/top-ledge/top-band together (a
      // half-named form bit would invent tool data; a
      // ball-nose/roundover/bead/cove/ogee/scotia/core-box dia
      // is not a cavetto bit — never silently
      // substituted). Hostile values refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: cavetto_invalid: 'cavetto' must be false or an object {fly, dia_mm?, profile_width_mm?, profile_height_mm?, arc_radius_mm?, bottom_fillet_radius_mm?, ledge_mm?, top_ledge_mm?, top_band_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, CAVETTO_KEYS, new Set(["fly"]), `${where}: cavetto`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: cavetto_fly_invalid: 'cavetto.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        const toolKeys = [
          "dia_mm", "profile_width_mm", "profile_height_mm",
          "arc_radius_mm", "bottom_fillet_radius_mm", "ledge_mm",
          "top_ledge_mm", "top_band_mm",
        ] as const;
        const named = toolKeys.filter((k) => k in value);
        if (named.length > 0 && named.length < toolKeys.length) {
          configFail(
            `${where}: cavetto_tool_incomplete: 'cavetto.dia_mm', 'profile_width_mm', 'profile_height_mm', 'arc_radius_mm', 'bottom_fillet_radius_mm', 'ledge_mm', 'top_ledge_mm' and 'top_band_mm' must be named together (a half-named cavetto bit would invent tool data)`,
          );
        }
        for (const k of named) {
          const t = value[k];
          if (!isNum(t) || t <= 0 || t > 1000) {
            configFail(
              `${where}: cavetto_tool_invalid: 'cavetto.${k}' must be a number in (0, 1000] (the recorded cavetto bit), got ${JSON.stringify(t)}`,
            );
          }
        }
        if (named.length === toolKeys.length &&
            (value["dia_mm"] as number) / 2 <=
              (value["profile_width_mm"] as number)) {
          configFail(
            `${where}: cavetto_tool_invalid: cavetto bit dia ${value["dia_mm"]} mm leaves no bearing radius against profile width ${value["profile_width_mm"]} mm — record the real bit`,
          );
        }
      }
      out[key] = value;
    } else if (key === "tonguegroove") {
      // Modeled tongue-and-groove joint fly
      // (v428tonguegrooveedge): opt-in only. false =
      // off; an object must name fly true/false; a
      // config tonguegroove bit set names dia +
      // profile height + tongue thickness + groove
      // width + tongue protrusion + groove depth
      // together (a half-named bit set would invent
      // tool data; a scotia/cove/bead/core-box dia is
      // not a tonguegroove bit set — never silently
      // substituted). Hostile values refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: tonguegroove_invalid: 'tonguegroove' must be false or an object {fly, dia_mm?, profile_height_mm?, tongue_thickness_mm?, groove_width_mm?, tongue_protrusion_mm?, groove_depth_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, TONGUEGROOVE_KEYS, new Set(["fly"]), `${where}: tonguegroove`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: tonguegroove_fly_invalid: 'tonguegroove.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        const toolKeys = [
          "dia_mm", "profile_height_mm",
          "tongue_thickness_mm", "groove_width_mm",
          "tongue_protrusion_mm", "groove_depth_mm",
        ] as const;
        const named = toolKeys.filter((k) => k in value);
        if (named.length > 0 && named.length < toolKeys.length) {
          configFail(
            `${where}: tonguegroove_tool_incomplete: 'tonguegroove.dia_mm', 'profile_height_mm', 'tongue_thickness_mm', 'groove_width_mm', 'tongue_protrusion_mm' and 'groove_depth_mm' must be named together (a half-named tonguegroove bit set would invent tool data)`,
          );
        }
        for (const k of named) {
          const t = value[k];
          if (!isNum(t) || t <= 0 || t > 1000) {
            configFail(
              `${where}: tonguegroove_tool_invalid: 'tonguegroove.${k}' must be a number in (0, 1000] (the recorded tonguegroove bit set), got ${JSON.stringify(t)}`,
            );
          }
        }
        if (named.length === toolKeys.length &&
            (value["dia_mm"] as number) / 2 <=
              Math.max(value["tongue_protrusion_mm"] as number,
                value["groove_depth_mm"] as number)) {
          configFail(
            `${where}: tonguegroove_tool_invalid: tonguegroove bit dia ${value["dia_mm"]} mm leaves no bearing radius against tongue protrusion ${value["tongue_protrusion_mm"]} mm / groove depth ${value["groove_depth_mm"]} mm — record the real bit set`,
          );
        }
      }
      out[key] = value;
    } else if (key === "fingerjoint") {
      // Modeled finger/box joint fly
      // (v428fingerjointedge): opt-in only. false =
      // off; an object must name fly true/false; a
      // config fingerjoint bit set names dia +
      // profile height + tongue thickness + groove
      // width + pin protrusion + socket depth
      // together (a half-named bit set would invent
      // tool data; a tonguegroove/scotia/cove/bead/core-box dia is
      // not a fingerjoint bit set — never silently
      // substituted). Hostile values refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: fingerjoint_invalid: 'fingerjoint' must be false or an object {fly, dia_mm?, profile_height_mm?, pin_thickness_mm?, socket_width_mm?, pin_protrusion_mm?, socket_depth_mm?, pin_count?, pitch_mm?, pin_centre_offset_mm?, socket_centre_offset_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, FINGERJOINT_KEYS, new Set(["fly"]), `${where}: fingerjoint`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: fingerjoint_fly_invalid: 'fingerjoint.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        const toolKeys = [
          "dia_mm", "profile_height_mm",
          "pin_thickness_mm", "socket_width_mm",
          "pin_protrusion_mm", "socket_depth_mm",
          "pin_count", "pitch_mm",
          "pin_centre_offset_mm", "socket_centre_offset_mm",
        ] as const;
        const named = toolKeys.filter((k) => k in value);
        if (named.length > 0 && named.length < toolKeys.length) {
          configFail(
            `${where}: fingerjoint_tool_incomplete: 'fingerjoint.dia_mm', 'profile_height_mm', 'pin_thickness_mm', 'socket_width_mm', 'pin_protrusion_mm', 'socket_depth_mm', 'pin_count', 'pitch_mm', 'pin_centre_offset_mm' and 'socket_centre_offset_mm' must be named together (a half-named fingerjoint bit set would invent tool data)`,
          );
        }
        for (const k of named) {
          const t = value[k];
          if (!isNum(t) || t <= 0 || t > 1000) {
            configFail(
              `${where}: fingerjoint_tool_invalid: 'fingerjoint.${k}' must be a number in (0, 1000] (the recorded fingerjoint bit set), got ${JSON.stringify(t)}`,
            );
          }
        }
        if (named.length === toolKeys.length &&
            (!Number.isInteger(value["pin_count"]) ||
              (value["pin_count"] as number) < 2)) {
          configFail(
            `${where}: fingerjoint_tool_invalid: 'fingerjoint.pin_count' must be an integer >= 2 (a single band is a tongue-and-groove joint, not a finger joint), got ${JSON.stringify(value["pin_count"])}`,
          );
        }
        if (named.length === toolKeys.length &&
            (value["dia_mm"] as number) / 2 <=
              Math.max(value["pin_protrusion_mm"] as number,
                value["socket_depth_mm"] as number)) {
          configFail(
            `${where}: fingerjoint_tool_invalid: fingerjoint bit dia ${value["dia_mm"]} mm leaves no bearing radius against pin protrusion ${value["pin_protrusion_mm"]} mm / socket depth ${value["socket_depth_mm"]} mm — record the real bit set`,
          );
        }
      }
      out[key] = value;
    } else if (key === "halflap") {
      // Modeled half-lap joint fly
      // (v428halflapedge): opt-in only. false =
      // off; an object must name fly true/false; a
      // config halflap bit set names dia + profile
      // height + lower/upper thickness + lower/upper
      // length together (a half-named bit set would
      // invent tool data; a tonguegroove/fingerjoint/
      // scotia/cove/bead/core-box dia is not a
      // halflap bit set — never silently substituted).
      // Hostile values refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: halflap_invalid: 'halflap' must be false or an object {fly, dia_mm?, profile_height_mm?, lower_thickness_mm?, upper_thickness_mm?, lower_length_mm?, upper_length_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, HALFLAP_KEYS, new Set(["fly"]), `${where}: halflap`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: halflap_fly_invalid: 'halflap.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        const toolKeys = [
          "dia_mm", "profile_height_mm",
          "lower_thickness_mm", "upper_thickness_mm",
          "lower_length_mm", "upper_length_mm",
        ] as const;
        const named = toolKeys.filter((k) => k in value);
        if (named.length > 0 && named.length < toolKeys.length) {
          configFail(
            `${where}: halflap_tool_incomplete: 'halflap.dia_mm', 'profile_height_mm', 'lower_thickness_mm', 'upper_thickness_mm', 'lower_length_mm' and 'upper_length_mm' must be named together (a half-named halflap bit set would invent tool data)`,
          );
        }
        for (const k of named) {
          const t = value[k];
          if (!isNum(t) || t <= 0 || t > 1000) {
            configFail(
              `${where}: halflap_tool_invalid: 'halflap.${k}' must be a number in (0, 1000] (the recorded halflap bit set), got ${JSON.stringify(t)}`,
            );
          }
        }
        if (named.length === toolKeys.length &&
            (value["dia_mm"] as number) / 2 <=
              Math.max(value["lower_length_mm"] as number,
                value["upper_length_mm"] as number)) {
          configFail(
            `${where}: halflap_tool_invalid: halflap bit dia ${value["dia_mm"]} mm leaves no bearing radius against lower length ${value["lower_length_mm"]} mm / upper length ${value["upper_length_mm"]} mm — record the real bit set`,
          );
        }
      }
      out[key] = value;
    } else if (key === "rabbet") {
      // Modeled rabbet joint fly
      // (v428rabbetedge): opt-in only. false =
      // off; an object must name fly true/false; a
      // config rabbet bit set names dia + profile
      // height + top/bottom thickness + top/bottom
      // length together (a half-named bit set would
      // invent tool data; a halflap/tonguegroove/fingerjoint/
      // scotia/cove/bead/core-box dia is not a
      // rabbet bit set — never silently substituted).
      // Hostile values refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: rabbet_invalid: 'rabbet' must be false or an object {fly, dia_mm?, profile_height_mm?, top_remaining_mm?, bottom_remaining_mm?, top_width_mm?, bottom_width_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, RABBET_KEYS, new Set(["fly"]), `${where}: rabbet`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: rabbet_fly_invalid: 'rabbet.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        const toolKeys = [
          "dia_mm", "profile_height_mm",
          "top_remaining_mm", "bottom_remaining_mm",
          "top_width_mm", "bottom_width_mm",
        ] as const;
        const named = toolKeys.filter((k) => k in value);
        if (named.length > 0 && named.length < toolKeys.length) {
          configFail(
            `${where}: rabbet_tool_incomplete: 'rabbet.dia_mm', 'profile_height_mm', 'top_remaining_mm', 'bottom_remaining_mm', 'top_width_mm' and 'bottom_width_mm' must be named together (a half-named rabbet bit set would invent tool data)`,
          );
        }
        for (const k of named) {
          const t = value[k];
          if (!isNum(t) || t <= 0 || t > 1000) {
            configFail(
              `${where}: rabbet_tool_invalid: 'rabbet.${k}' must be a number in (0, 1000] (the recorded rabbet bit set), got ${JSON.stringify(t)}`,
            );
          }
        }
        if (named.length === toolKeys.length &&
            (value["dia_mm"] as number) / 2 <=
              Math.max(value["top_width_mm"] as number,
                value["bottom_width_mm"] as number)) {
          configFail(
            `${where}: rabbet_tool_invalid: rabbet bit dia ${value["dia_mm"]} mm leaves no bearing radius against top width ${value["top_width_mm"]} mm / bottom width ${value["bottom_width_mm"]} mm — record the real bit set`,
          );
        }
      }
      out[key] = value;
    } else if (key === "bridle") {
      // Modeled bridle joint fly
      // (v428bridleedge): opt-in only. false =
      // off; an object must name fly true/false; a
      // config bridle bit set names dia + profile
      // height + tenon/mortise thickness/width +
      // length/depth + segment widths + corner
      // radius together (a half-named bit set would
      // invent tool data; a tonguegroove/fingerjoint/
      // halflap/scotia/cove/bead/core-box dia is not
      // a bridle bit set — never silently
      // substituted). Hostile values refuse by name.
      if (value !== false) {
        if (!isObj(value)) {
          configFail(
            `${where}: bridle_invalid: 'bridle' must be false or an object {fly, dia_mm?, profile_height_mm?, tenon_thickness_mm?, mortise_width_mm?, tenon_length_mm?, mortise_depth_mm?, tenon_segment_mm?, mortise_segment_mm?, corner_radius_mm?}, got ${JSON.stringify(value)}`,
          );
        }
        checkKeys(value, BRIDLE_KEYS, new Set(["fly"]), `${where}: bridle`);
        if (typeof value["fly"] !== "boolean") {
          configFail(
            `${where}: bridle_fly_invalid: 'bridle.fly' must be true/false, got ${JSON.stringify(value["fly"])}`,
          );
        }
        const toolKeys = [
          "dia_mm", "profile_height_mm",
          "tenon_thickness_mm", "mortise_width_mm",
          "tenon_length_mm", "mortise_depth_mm",
          "tenon_segment_mm", "mortise_segment_mm",
          "corner_radius_mm",
        ] as const;
        const named = toolKeys.filter((k) => k in value);
        if (named.length > 0 && named.length < toolKeys.length) {
          configFail(
            `${where}: bridle_tool_incomplete: 'bridle.dia_mm', 'profile_height_mm', 'tenon_thickness_mm', 'mortise_width_mm', 'tenon_length_mm', 'mortise_depth_mm', 'tenon_segment_mm', 'mortise_segment_mm' and 'corner_radius_mm' must be named together (a half-named bridle bit set would invent tool data)`,
          );
        }
        for (const k of named) {
          const t = value[k];
          if (!isNum(t) || t <= 0 || t > 1000) {
            configFail(
              `${where}: bridle_tool_invalid: 'bridle.${k}' must be a number in (0, 1000] (the recorded bridle bit set), got ${JSON.stringify(t)}`,
            );
          }
        }
        if (named.length === toolKeys.length &&
            (Math.abs((value["dia_mm"] as number) / 2 -
                (value["corner_radius_mm"] as number)) > 0.05 ||
              (value["dia_mm"] as number) >=
                Math.min(value["tenon_segment_mm"] as number,
                  value["mortise_segment_mm"] as number) ||
              (value["dia_mm"] as number) / 2 >
                Math.min(value["tenon_length_mm"] as number,
                  value["mortise_depth_mm"] as number) + 0.05)) {
          configFail(
            `${where}: bridle_tool_invalid: bridle bit dia ${value["dia_mm"]} mm does not fit corner radius ${value["corner_radius_mm"]} mm / tenon segment ${value["tenon_segment_mm"]} mm / mortise segment ${value["mortise_segment_mm"]} mm / tenon length ${value["tenon_length_mm"]} mm / mortise depth ${value["mortise_depth_mm"]} mm (dia/2 must equal the corner radius and dia must fit the segment) — record the real bit set`,
          );
        }
      }
      out[key] = value;
    } else if (key === "vcarve") {
      if (!isObj(value)) configFail(`${where}: 'vcarve' must be an object`);
      checkKeys(value, VCARVE_KEYS, new Set(), `${where}: vcarve`);
      if (
        "gadget_mode" in value &&
        (typeof value["gadget_mode"] !== "string" || !VCARVE_GADGET_MODES.has(value["gadget_mode"]))
      ) {
        configFail(
          `${where}: 'vcarve.gadget_mode' must be one of ${[...VCARVE_GADGET_MODES].sort().join("/")}, got ${JSON.stringify(value["gadget_mode"])}`,
        );
      }
      if ("material_thickness_from_step" in value && typeof value["material_thickness_from_step"] !== "boolean") {
        configFail(
          `${where}: 'vcarve.material_thickness_from_step' must be true/false, got ${JSON.stringify(value["material_thickness_from_step"])}`,
        );
      }
      if ("post_processor" in value && typeof value["post_processor"] !== "string") {
        configFail(
          `${where}: 'vcarve.post_processor' must be a string, got ${JSON.stringify(value["post_processor"])}`,
        );
      }
      if ("detect" in value && typeof value["detect"] !== "boolean") {
        configFail(
          `${where}: 'vcarve.detect' must be true/false, got ${JSON.stringify(value["detect"])}`,
        );
      }
      if ("inlay" in value && value["inlay"] !== false) {
        // V-carve inlay pair (v428inlaypair): opt-in object
        // with all three named parameters — a missing or
        // hostile parameter refuses by name, never a default.
        const inlay = value["inlay"];
        if (!isObj(inlay)) {
          configFail(
            `${where}: 'vcarve.inlay' must be false or an object {glue_gap_mm, start_depth_mm, plug_stock_mm}, got ${JSON.stringify(inlay)}`,
          );
        }
        checkKeys(inlay, INLAY_KEYS, INLAY_KEYS, `${where}: vcarve.inlay`);
        const glue = inlay["glue_gap_mm"];
        if (!isNum(glue) || glue < 0) {
          configFail(
            `${where}: inlay_pair_glue_gap_negative: 'vcarve.inlay.glue_gap_mm' must be a number >= 0, got ${JSON.stringify(glue)}`,
          );
        }
        const start = inlay["start_depth_mm"];
        if (!isNum(start) || start < 0) {
          configFail(
            `${where}: inlay_pair_start_depth_negative: 'vcarve.inlay.start_depth_mm' must be a number >= 0, got ${JSON.stringify(start)}`,
          );
        }
        const plug = inlay["plug_stock_mm"];
        if (!isNum(plug) || plug <= 0) {
          configFail(
            `${where}: inlay_pair_plug_stock_invalid: 'vcarve.inlay.plug_stock_mm' must be a number > 0, got ${JSON.stringify(plug)}`,
          );
        }
      }
      if ("z_zero" in value && (typeof value["z_zero"] !== "string" || !Z_ZERO_VALUES.has(value["z_zero"]))) {
        configFail(
          `${where}: 'vcarve.z_zero' must be 'top' or 'bottom', got ${JSON.stringify(value["z_zero"])}`,
        );
      }
      out[key] = value;
    } else if (key === "max_drill_mm") {
      requireNum(raw, key, where, 0, true);
      out[key] = value;
    } else if (key === "post_method_overrides") {
      if (!isObj(value)) configFail(`${where}: 'post_method_overrides' must be an object`);
      for (const k of Object.keys(value)) {
        if (typeof value[k] !== "string" || !POST_METHODS.has(value[k] as string)) {
          configFail(
            `${where}: 'post_method_overrides.${k}' maps to ${JSON.stringify(value[k])}, expected one of ${[...POST_METHODS].sort().join(", ")}`,
          );
        }
      }
      out[key] = value;
    }
  }
  return out as unknown as Preferences;
}

/** Load and validate preferences.json from the home dir. A
 * missing file is valid here — preferences are optional
 * (loadPreferences returns {}), unlike the three other
 * libraries: nothing falls back to a default *file*; the
 * defaults live in code. An empty file is also {}. */
export function loadPreferences(home?: string | null): Preferences {
  const h = home ?? resolveHome();
  const path = join(h, PREFERENCES_FILENAME);
  if (!existsSync(path)) return {};
  const data = readJsonFile(h, PREFERENCES_FILENAME);
  if (data === null || data === undefined) return {};
  return validatePreferences(data, PREFERENCES_FILENAME);
}

/** Create the home directory and copy the four shipped
 * example files into it. Refuses to overwrite an existing
 * home (the caller maps that to home_already_initialized) —
 * the user's library is theirs; never clobber it. The repo
 * root is where the *.example.json files live (the CLI passes
 * its own root; tests pass a fixture dir). */
export function initHome(home: string, repoRoot: string): void {
  if (existsSync(join(home, MACHINE_FILENAME))) {
    throw new CamwiseError(
      "home_already_initialized",
      `home directory ${home} already exists (machine.json present) — refusing to overwrite it; ` +
        `edit the files in place, or move the directory aside first`,
      1,
    );
  }
  mkdirSync(home, { recursive: true });
  mkdirSync(join(home, "jobs"), { recursive: true });
  for (const [exampleName, targetName] of Object.entries(EXAMPLES)) {
    const src = join(repoRoot, exampleName);
    if (!existsSync(src)) {
      throw new CamwiseError(
        "config_error",
        `shipped example file not found: ${src} — cannot initialise the home`,
        1,
      );
    }
    copyFileSync(src, join(home, targetName));
  }
}

// ---------------------------------------------------------------- --config

/** Load a --config file (the same shape as preferences.json,
 * validated with the same rules) and return the run config the
 * stages use. A missing file is a hard error
 * (config_file_not_found), never silent defaults. The raw
 * parsed JSON is returned alongside, for the config snapshot
 * (the snapshot records the file verbatim). */
export function loadRunConfigFile(path: string): { config: RunConfig; raw: Record<string, unknown> } {
  if (!existsSync(path)) {
    throw new CamwiseError(
      "config_file_not_found",
      `config file not found: ${path} — the --config path must name an existing file; no defaults are substituted`,
      1,
    );
  }
  let text: string;
  try {
    text = readFileSync(path, "utf-8");
  } catch (e) {
    throw new CamwiseError(
      "config_error",
      `config file cannot be read: ${path}: ${e instanceof Error ? e.message : String(e)}`,
      1,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    throw new CamwiseError(
      "config_error",
      `config file ${path}: invalid JSON: ${e instanceof Error ? e.message : String(e)}`,
      1,
    );
  }
  const where = `config file ${path}`;
  const validated = validatePreferences(parsed, where) as unknown as Record<string, unknown>;
  const config: RunConfig = {};
  if (typeof validated["clamp_margin_mm"] === "number") config.clamp_margin_mm = validated["clamp_margin_mm"];
  if (typeof validated["material"] === "string") config.material = validated["material"];
  if (typeof validated["grain_direction"] === "string") {
    config.grain_direction = validated["grain_direction"] as GrainDirection;
  }
  if (isObj(validated["part_grain"])) {
    config.part_grain = validated["part_grain"] as Record<string, PartGrain>;
  }
  if (typeof validated["cut_direction"] === "string") {
    config.cut_direction = validated["cut_direction"] as CutDirection;
  }
  if (typeof validated["min_tool_mm"] === "number") config.min_tool_mm = validated["min_tool_mm"];
  if (Array.isArray(validated["only"])) config.only = (validated["only"] as string[]).join(",");
  if (isObj(validated["orientation_penalties"])) {
    config.orientation_penalties = validated["orientation_penalties"] as RunConfig["orientation_penalties"];
  }
  if (typeof validated["orientation_tie_minutes"] === "number") {
    config.orientation_tie_minutes = validated["orientation_tie_minutes"];
  }
  if (typeof validated["pin_clearance_mm"] === "number") config.pin_clearance_mm = validated["pin_clearance_mm"];
  if (typeof validated["pin_diameter_mm"] === "number") config.pin_diameter_mm = validated["pin_diameter_mm"];
  if (typeof validated["tol_mm"] === "number") config.tol_mm = validated["tol_mm"];
  if (isObj(validated["toolplan"])) config.toolplan = validated["toolplan"] as RunConfig["toolplan"];
  if (typeof validated["two_sided"] === "boolean") config.two_sided = validated["two_sided"];
  if (typeof validated["true_shape_nesting"] === "boolean") {
    config.true_shape_nesting = validated["true_shape_nesting"];
  }
  if (validated["stock_probe"] !== undefined) {
    config.stock_probe = validated["stock_probe"] as StockProbeConfig | false;
  }
  if (validated["flip_probe"] !== undefined) {
    config.flip_probe = validated["flip_probe"] as FlipProbeConfig | false;
  }
  if (typeof validated["finish_boundary_raster"] === "boolean") {
    config.finish_boundary_raster = validated["finish_boundary_raster"];
  }
  if (validated["finish_constant_scallop_mm"] !== undefined) {
    config.finish_constant_scallop_mm =
      validated["finish_constant_scallop_mm"] as number | false;
  }
  if (isObj(validated["vcarve"])) config.vcarve = validated["vcarve"] as RunConfig["vcarve"];
  if (validated["chamfer"] !== undefined) {
    config.chamfer = validated["chamfer"] as RunConfig["chamfer"];
  }
  if (validated["countersink"] !== undefined) {
    config.countersink = validated["countersink"] as RunConfig["countersink"];
  }
  if (validated["roundover"] !== undefined) {
    config.roundover = validated["roundover"] as RunConfig["roundover"];
  }
  if (validated["dogbone_relief"] !== undefined) {
    config.dogbone_relief = validated["dogbone_relief"] as RunConfig["dogbone_relief"];
  }
  if (validated["thread_milling"] !== undefined) {
    config.thread_milling = validated["thread_milling"] as RunConfig["thread_milling"];
  }
  if (validated["engraving"] !== undefined) {
    config.engraving = validated["engraving"] as RunConfig["engraving"];
  }
  if (validated["keyhole"] !== undefined) {
    config.keyhole = validated["keyhole"] as RunConfig["keyhole"];
  }
  if (validated["tslot"] !== undefined) {
    config.tslot = validated["tslot"] as RunConfig["tslot"];
  }
  if (validated["dovetail"] !== undefined) {
    config.dovetail = validated["dovetail"] as RunConfig["dovetail"];
  }
  if (validated["fluting"] !== undefined) {
    config.fluting = validated["fluting"] as RunConfig["fluting"];
  }
  if (validated["dado"] !== undefined) {
    config.dado = validated["dado"] as RunConfig["dado"];
  }
  if (validated["mortise"] !== undefined) {
    config.mortise = validated["mortise"] as RunConfig["mortise"];
  }
  if (validated["tenon"] !== undefined) {
    config.tenon = validated["tenon"] as RunConfig["tenon"];
  }
  if (validated["biscuit"] !== undefined) {
    config.biscuit = validated["biscuit"] as RunConfig["biscuit"];
  }
  if (validated["pocketscrew"] !== undefined) {
    config.pocketscrew = validated["pocketscrew"] as RunConfig["pocketscrew"];
  }
  if (validated["hingecup"] !== undefined) {
    config.hingecup = validated["hingecup"] as RunConfig["hingecup"];
  }
  if (validated["camlock"] !== undefined) {
    config.camlock = validated["camlock"] as RunConfig["camlock"];
  }
  if (validated["shelfpin"] !== undefined) {
    config.shelfpin = validated["shelfpin"] as RunConfig["shelfpin"];
  }
  if (validated["foldvgroove"] !== undefined) {
    config.foldvgroove = validated["foldvgroove"] as RunConfig["foldvgroove"];
  }
  if (validated["ventslot"] !== undefined) {
    config.ventslot = validated["ventslot"] as RunConfig["ventslot"];
  }
  if (validated["orringgroove"] !== undefined) {
    config.orringgroove =
      validated["orringgroove"] as RunConfig["orringgroove"];
  }
  if (validated["kerfbend"] !== undefined) {
    config.kerfbend = validated["kerfbend"] as RunConfig["kerfbend"];
  }
  if (validated["commonline"] !== undefined) {
    config.commonline = validated["commonline"] as RunConfig["commonline"];
  }
  if (validated["penciltrace"] !== undefined) {
    config.penciltrace = validated["penciltrace"] as RunConfig["penciltrace"];
  }
  if (validated["waterline"] !== undefined) {
    config.waterline = validated["waterline"] as RunConfig["waterline"];
  }
  if (validated["flowline"] !== undefined) {
    config.flowline = validated["flowline"] as RunConfig["flowline"];
  }
  if (validated["peckdrill"] !== undefined) {
    config.peckdrill = validated["peckdrill"] as RunConfig["peckdrill"];
  }
  if (validated["spotdrill"] !== undefined) {
    config.spotdrill = validated["spotdrill"] as RunConfig["spotdrill"];
  }
  if (validated["reamerfinish"] !== undefined) {
    config.reamerfinish = validated["reamerfinish"] as RunConfig["reamerfinish"];
  }
  if (validated["rigidtapping"] !== undefined) {
    config.rigidtapping = validated["rigidtapping"] as RunConfig["rigidtapping"];
  }
  if (validated["helicalbore"] !== undefined) {
    config.helicalbore = validated["helicalbore"] as RunConfig["helicalbore"];
  }
  if (validated["trochoidalslot"] !== undefined) {
    config.trochoidalslot = validated["trochoidalslot"] as RunConfig["trochoidalslot"];
  }
  if (validated["rampentry"] !== undefined) {
    config.rampentry = validated["rampentry"] as RunConfig["rampentry"];
  }
  if (validated["plungeroughing"] !== undefined) {
    config.plungeroughing = validated["plungeroughing"] as RunConfig["plungeroughing"];
  }
  if (validated["spiralfinish"] !== undefined) {
    config.spiralfinish = validated["spiralfinish"] as RunConfig["spiralfinish"];
  }
  if (validated["flatlandfinish"] !== undefined) {
    config.flatlandfinish = validated["flatlandfinish"] as RunConfig["flatlandfinish"];
  }
  if (validated["leadinout"] !== undefined) {
    config.leadinout = validated["leadinout"] as RunConfig["leadinout"];
  }
  if (validated["onionskin"] !== undefined) {
    config.onionskin = validated["onionskin"] as RunConfig["onionskin"];
  }
  if (validated["ogee"] !== undefined) {
    config.ogee = validated["ogee"] as RunConfig["ogee"];
  }
  if (validated["cove"] !== undefined) {
    config.cove = validated["cove"] as RunConfig["cove"];
  }
  if (validated["bead"] !== undefined) {
    config.bead = validated["bead"] as RunConfig["bead"];
  }
  if (validated["thumbnail"] !== undefined) {
    config.thumbnail = validated["thumbnail"] as RunConfig["thumbnail"];
  }
  if (validated["astragal"] !== undefined) {
    config.astragal = validated["astragal"] as RunConfig["astragal"];
  }
  if (validated["ovolo"] !== undefined) {
    config.ovolo = validated["ovolo"] as RunConfig["ovolo"];
  }
  if (validated["scotia"] !== undefined) {
    config.scotia = validated["scotia"] as RunConfig["scotia"];
  }
  if (validated["cavetto"] !== undefined) {
    config.cavetto = validated["cavetto"] as RunConfig["cavetto"];
  }
  if (validated["tonguegroove"] !== undefined) {
    config.tonguegroove =
      validated["tonguegroove"] as RunConfig["tonguegroove"];
  }
  if (validated["fingerjoint"] !== undefined) {
    config.fingerjoint =
      validated["fingerjoint"] as RunConfig["fingerjoint"];
  }
  if (validated["halflap"] !== undefined) {
    config.halflap =
      validated["halflap"] as RunConfig["halflap"];
  }
  if (validated["rabbet"] !== undefined) {
    config.rabbet =
      validated["rabbet"] as RunConfig["rabbet"];
  }
  if (validated["bridle"] !== undefined) {
    config.bridle =
      validated["bridle"] as RunConfig["bridle"];
  }
  if (typeof validated["web_min_mm"] === "number") config.web_min_mm = validated["web_min_mm"];
  if (typeof validated["max_drill_mm"] === "number") config.max_drill_mm = validated["max_drill_mm"];
  if (isObj(validated["post_method_overrides"])) {
    config.post_method_overrides = validated["post_method_overrides"] as Record<string, string>;
  }
  // stock_size_mm is carried on RunConfig (validated above);
  // resolveConfig converts it to the "WxDxT" material string.
  if (Array.isArray(validated["stock_size_mm"])) {
    config.stock_size_mm = validated["stock_size_mm"] as [number, number, number];
  }
  return { config, raw: parsed as Record<string, unknown> };
}

/** The code defaults — the values the stages run with when no
 * --config file and no CLI flag says otherwise. (The parity
 * runners carry their own copies of these until the V4.9
 * cleanup moves them onto this one.) */
export const DEFAULT_RESOLVED_CONFIG: ResolvedConfig = {
  clamp_margin_mm: 15,
  material: null,
  grain_direction: null,
  cut_direction: null,
  min_tool_mm: 0,
  only: null,
  orientation_penalties: {
    flip: 25.0,
    hole_not_from_top: 0.5,
    no_plan: 60.0,
    pocket_not_from_top: 5.0,
    post_cnc_3d: 30.0,
    post_decision_needed: 5.0,
    post_drill_press: 3.0,
    post_hand_router: 3.0,
    post_router_table: 2.0,
  },
  orientation_tie_minutes: 0.5,
  pin_clearance_mm: 3,
  pin_diameter_mm: 6,
  tol_mm: 0.01,
  toolplan: {
    max_plans: 3,
    standard_endmills_in: [0.5, 0.375, 0.25, 0.1875, 0.125, 0.0625],
    standard_endmills_mm: [1.0, 0.8, 0.5],
    feed_mm_s: null,
    plunge_mm_s: null,
    spindle_rpm: 20000,
    stepdown_mm: 3.0,
    stepover_pct: 40,
    tool_change_seconds: 300,
    max_overcut_mm_per_side: 1.0,
    tabs: { enabled: true, count: 4, length_mm: 5.0, thickness_mm: 3.0 },
    finish_allowance_mm: 0.5,
    finish_corners: true,
    max_corner_radius_mm: null,
    max_endmill_ratio: 1 / 6,
    max_endmill_floor_mm: 6.35,
    through_cut_flute: null,
  },
  web_min_mm: 5,
  z_zero: "top",
  z_zero_source: "default",
  max_drill_mm: 20.0,
  post_method_overrides: {},
};

export interface ResolveConfigInput {
  /** The --config file's run config, or null. */
  configFile?: RunConfig | null;
  /** The home preferences.json (for the z_zero fallback only). */
  preferences?: Preferences | null;
  /** The tool crib the run plans from (v428toolcrib),
   * loaded by the caller from the home tools.json (or the
   * snapshot on a rerun). Absent = default crib downstream. */
  toolCrib?: ToolCrib | null;
  /** CLI flags — they win over the config file. */
  cli?: {
    material?: string | null;
    minTool?: number;
    only?: string | null;
  };
}

/** Resolve a run config: code defaults + the --config file +
 * CLI flags. z_zero precedence: the --config file, then home
 * preferences.json, then "top" (default). material: the CLI
 * --material, then the config file's material, then its
 * stock_size_mm as "WxDxT", else null. only: the CLI --only,
 * then the config file's only list (comma-joined), else null.
 * min_tool_mm: the CLI --min-tool when > 0, then the config
 * file's, else 0. toolplan / orientation_penalties / tabs merge
 * over the defaults (a partial section overrides only the keys
 * it names). */
export function resolveConfig(input: ResolveConfigInput = {}): ResolvedConfig {
  const file = input.configFile ?? null;
  const prefs = input.preferences ?? null;
  const cli = input.cli ?? {};
  const base = structuredClone(DEFAULT_RESOLVED_CONFIG);

  if (file?.clamp_margin_mm !== undefined) base.clamp_margin_mm = file.clamp_margin_mm;
  if (file?.web_min_mm !== undefined) base.web_min_mm = file.web_min_mm;
  if (file?.pin_diameter_mm !== undefined) base.pin_diameter_mm = file.pin_diameter_mm;
  if (file?.pin_clearance_mm !== undefined) base.pin_clearance_mm = file.pin_clearance_mm;
  if (file?.tol_mm !== undefined) base.tol_mm = file.tol_mm;
  if (file?.min_tool_mm !== undefined) base.min_tool_mm = file.min_tool_mm;
  // Grain direction: the config file's value, or null (no
  // default — a default grain would be wrong). There is no
  // home-preferences fallback: grain is per sheet, not per
  // shop, and no CLI flag overrides it.
  if (file?.grain_direction !== undefined) base.grain_direction = file.grain_direction;
  // Cut direction (F11): the config file's value, or null
  // (null = unconfigured = climb by default, with no key
  // emitted). Same rule as grain: no home-preferences
  // fallback — the direction is per job, not per shop — and
  // no CLI flag overrides it.
  if (file?.cut_direction !== undefined) base.cut_direction = file.cut_direction;
  // Part grain (v428grainconstraint): config file only, like
  // grain_direction — no home fallback. Absent carries no
  // key, so an unconstrained run is byte-identical.
  if (file?.part_grain !== undefined) base.part_grain = { ...file.part_grain };
  if (cli.minTool !== undefined && cli.minTool !== null && cli.minTool > 0) base.min_tool_mm = cli.minTool;
  if (file?.orientation_tie_minutes !== undefined) base.orientation_tie_minutes = file.orientation_tie_minutes;
  if (file?.max_drill_mm !== undefined) base.max_drill_mm = file.max_drill_mm;
  if (file?.post_method_overrides !== undefined) base.post_method_overrides = { ...file.post_method_overrides };

  if (file?.orientation_penalties) {
    base.orientation_penalties = { ...base.orientation_penalties, ...file.orientation_penalties };
  }
  if (file?.toolplan) {
    const tp = file.toolplan;
    const prevTabs = base.toolplan.tabs;
    base.toolplan = { ...base.toolplan, ...tp };
    if (tp.tabs) base.toolplan.tabs = { ...prevTabs, ...tp.tabs };
  }
  // Crib provenance (v428toolcrib): which toolplan keys the
  // config file actually set — an explicit config
  // spindle/stepdown/stepover wins over the crib, a merged
  // code default does not. The crib itself rides along for
  // toolplanSettings.
  base.toolplan.explicit_keys = file?.toolplan ? Object.keys(file.toolplan) : [];
  if (input.toolCrib) base.tool_crib = input.toolCrib;

  // Material: CLI wins, then the config file's material string,
  // then its stock_size_mm as "WxDxT".
  if (cli.material !== undefined && cli.material !== null && cli.material !== "") {
    base.material = cli.material;
  } else if (file?.material !== undefined && file.material !== null && file.material !== "") {
    base.material = file.material;
  } else {
    const stock = file?.stock_size_mm;
    if (Array.isArray(stock) && stock.length === 3) {
      base.material = `${stock[0]}x${stock[1]}x${stock[2]}`;
    }
  }

  if (cli.only !== undefined && cli.only !== null && cli.only !== "") {
    base.only = cli.only;
  } else if (file?.only !== undefined && file.only !== null && file.only !== "") {
    base.only = file.only;
  }

  // z_zero precedence: --config file -> home preferences -> top.
  const fileZ = file?.vcarve?.z_zero;
  if (fileZ === "top" || fileZ === "bottom") {
    base.z_zero = fileZ;
    base.z_zero_source = "config file";
  } else {
    const prefZ = prefs?.vcarve?.z_zero;
    if (prefZ === "top" || prefZ === "bottom") {
      base.z_zero = prefZ;
      base.z_zero_source = "home preferences";
    } else {
      base.z_zero = "top";
      base.z_zero_source = "default";
    }
  }
  // V-carve detection opt-out (v428vcarvedetect): the config
  // file wins over home preferences (the z_zero precedence);
  // absent in both carries no key — detection is on.
  const fileDetect = file?.vcarve?.detect;
  if (typeof fileDetect === "boolean") {
    base.vcarve_detect = fileDetect;
  } else if (typeof prefs?.vcarve?.detect === "boolean") {
    base.vcarve_detect = prefs.vcarve.detect;
  }
  // V-carve inlay pair (v428inlaypair): opt-in only — the
  // config file wins over home preferences (an explicit
  // false in the file turns a preferences pair off); absent
  // in both, or false, carries no key.
  // True-shape nesting (v428trueshapenest, default
  // adjudication v428nestdefault): tri-state — the config
  // file wins over home preferences either way (an explicit
  // false in the file turns a preferences opt-in off, an
  // explicit true turns a preferences opt-out on); absent
  // in both carries no key, which layout() reads as
  // adjudicate-by-default (record only when nesting wins,
  // so no-win jobs stay byte-identical to explicit false).
  const fileNesting = file?.true_shape_nesting;
  if (typeof fileNesting === "boolean") {
    base.true_shape_nesting = fileNesting;
  } else if (typeof prefs?.true_shape_nesting === "boolean") {
    base.true_shape_nesting = prefs.true_shape_nesting;
  }
  // Stock-zero probe (v428stockprobe): opt-in only — the
  // config file wins over home preferences (an explicit
  // false in the file turns a preferences probe off); absent
  // in both, or false, carries no key (no probe program,
  // byte-identical outputs). The shop's probe dims may live
  // in preferences; a job may override or disable them.
  const fileProbe = file?.stock_probe;
  if (fileProbe !== undefined && fileProbe !== false) {
    base.stock_probe = structuredClone(fileProbe);
  } else if (
    fileProbe === undefined &&
    prefs?.stock_probe !== undefined &&
    prefs.stock_probe !== false
  ) {
    base.stock_probe = structuredClone(prefs.stock_probe);
  }
  // Flip re-register probe (v428flipprobe): opt-in only,
  // config file wins home preferences (explicit false off);
  // absent in both carries no key (byte-identical outputs).
  const fileFlip = file?.flip_probe;
  if (fileFlip !== undefined && fileFlip !== false) {
    base.flip_probe = structuredClone(fileFlip);
  } else if (
    fileFlip === undefined &&
    prefs?.flip_probe !== undefined &&
    prefs.flip_probe !== false
  ) {
    base.flip_probe = structuredClone(prefs.flip_probe);
  }
  // Boundary-controlled finish raster (v428boundaryraster):
  // opt-in only — the config file wins over home preferences
  // (an explicit false in the file turns a preferences
  // opt-in off); absent in both, or false, carries no key
  // (whole-patch raster byte-identical). Default stays OFF.
  const fileBoundary = file?.finish_boundary_raster;
  if (fileBoundary === true) {
    base.finish_boundary_raster = true;
  } else if (fileBoundary === undefined && prefs?.finish_boundary_raster === true) {
    base.finish_boundary_raster = true;
  }
  // Constant-scallop finish (v428scallop): opt-in only —
  // the config file wins over home preferences (an explicit
  // false in the file turns a preferences target off);
  // absent in both, or false, carries no key (fixed-stepover
  // raster byte-identical). Default stays OFF.
  const fileScallop = file?.finish_constant_scallop_mm;
  if (typeof fileScallop === "number") {
    base.finish_constant_scallop_mm = fileScallop;
  } else if (fileScallop === undefined && typeof prefs?.finish_constant_scallop_mm === "number") {
    base.finish_constant_scallop_mm = prefs.finish_constant_scallop_mm;
  }
  // Modeled edge chamfer fly (v428chamferdetect): opt-in
  // only — config file wins over preferences (explicit
  // false / fly=false turns a preferences opt-in off);
  // absent in both carries no key (byte-identical).
  const fileChamfer = file?.chamfer;
  if (fileChamfer !== undefined) {
    if (fileChamfer !== false && fileChamfer.fly) {
      base.chamfer_fly = { ...fileChamfer };
    }
  } else if (
    prefs?.chamfer !== undefined &&
    prefs.chamfer !== false &&
    prefs.chamfer.fly
  ) {
    base.chamfer_fly = { ...prefs.chamfer };
  }
  // Modeled hole countersink fly (v428countersinkfly):
  // same opt-in resolution as chamfer — config file
  // wins over preferences, absent carries no key.
  const fileCountersink = file?.countersink;
  if (fileCountersink !== undefined) {
    if (fileCountersink !== false && fileCountersink.fly) {
      base.countersink_fly = { ...fileCountersink };
    }
  } else if (
    prefs?.countersink !== undefined &&
    prefs.countersink !== false &&
    prefs.countersink.fly
  ) {
    base.countersink_fly = { ...prefs.countersink };
  }
  // Modeled top outer-edge roundover fly
  // (v428roundoverfly): same opt-in resolution as
  // chamfer — config file wins over preferences, absent
  // carries no key.
  const fileRoundover = file?.roundover;
  if (fileRoundover !== undefined) {
    if (fileRoundover !== false && fileRoundover.fly) {
      base.roundover_fly = { ...fileRoundover };
    }
  } else if (
    prefs?.roundover !== undefined &&
    prefs.roundover !== false &&
    prefs.roundover.fly
  ) {
    base.roundover_fly = { ...prefs.roundover };
  }
  // Dogbone/T-bone relief (v428dogbonerelief): same
  // opt-in resolution as roundover — config file wins
  // over preferences, absent carries no key.
  const fileDogbone = file?.dogbone_relief;
  if (fileDogbone !== undefined) {
    if (fileDogbone !== false && fileDogbone.fly) {
      base.dogbone_relief = { ...fileDogbone };
    }
  } else if (
    prefs?.dogbone_relief !== undefined &&
    prefs.dogbone_relief !== false &&
    prefs.dogbone_relief.fly
  ) {
    base.dogbone_relief = { ...prefs.dogbone_relief };
  }
  // Internal thread milling (v428threadmilling): same
  // opt-in resolution as dogbone_relief — config file
  // wins over preferences, absent carries no key.
  const fileThread = file?.thread_milling;
  if (fileThread !== undefined) {
    if (fileThread !== false && fileThread.fly) {
      base.thread_milling = { ...fileThread };
    }
  } else if (
    prefs?.thread_milling !== undefined &&
    prefs.thread_milling !== false &&
    prefs.thread_milling.fly
  ) {
    base.thread_milling = { ...prefs.thread_milling };
  }
  // Modeled engraving groove fly (v428engraving): same
  // opt-in resolution as dogbone — config file wins
  // over preferences, absent carries no key.
  const fileEngraving = file?.engraving;
  if (fileEngraving !== undefined) {
    if (fileEngraving !== false && fileEngraving.fly) {
      base.engraving_fly = { ...fileEngraving };
    }
  } else if (
    prefs?.engraving !== undefined &&
    prefs.engraving !== false &&
    prefs.engraving.fly
  ) {
    base.engraving_fly = { ...prefs.engraving };
  }
  // Modeled keyhole slot fly (v428keyholeslot): same
  // opt-in resolution as engraving — config file wins
  // over preferences, absent carries no key.
  const fileKeyhole = file?.keyhole;
  if (fileKeyhole !== undefined) {
    if (fileKeyhole !== false && fileKeyhole.fly) {
      base.keyhole_fly = { ...fileKeyhole };
    }
  } else if (
    prefs?.keyhole !== undefined &&
    prefs.keyhole !== false &&
    prefs.keyhole.fly
  ) {
    base.keyhole_fly = { ...prefs.keyhole };
  }
  // Modeled T-slot groove fly (v428tslotgroove): same
  // opt-in resolution as keyhole — config file wins
  // over preferences, absent carries no key.
  const fileTslot = file?.tslot;
  if (fileTslot !== undefined) {
    if (fileTslot !== false && fileTslot.fly) {
      base.tslot_fly = { ...fileTslot };
    }
  } else if (
    prefs?.tslot !== undefined &&
    prefs.tslot !== false &&
    prefs.tslot.fly
  ) {
    base.tslot_fly = { ...prefs.tslot };
  }
  // Modeled dovetail groove fly (v428dovetailgroove):
  // same opt-in resolution as tslot — config file wins
  // over preferences, absent carries no key.
  const fileDovetail = file?.dovetail;
  if (fileDovetail !== undefined) {
    if (fileDovetail !== false && fileDovetail.fly) {
      base.dovetail_fly = { ...fileDovetail };
    }
  } else if (
    prefs?.dovetail !== undefined &&
    prefs.dovetail !== false &&
    prefs.dovetail.fly
  ) {
    base.dovetail_fly = { ...prefs.dovetail };
  }
  // Modeled fluting groove fly (v428flutinggroove):
  // same opt-in resolution as dovetail — config file
  // wins over preferences, absent carries no key.
  const fileFluting = file?.fluting;
  if (fileFluting !== undefined) {
    if (fileFluting !== false && fileFluting.fly) {
      base.fluting_fly = { ...fileFluting };
    }
  } else if (
    prefs?.fluting !== undefined &&
    prefs.fluting !== false &&
    prefs.fluting.fly
  ) {
    base.fluting_fly = { ...prefs.fluting };
  }
  // Modeled dado groove fly (v428dadoedge): same
  // opt-in resolution as fluting — config file wins
  // over preferences, absent carries no key.
  const fileDado = file?.dado;
  if (fileDado !== undefined) {
    if (fileDado !== false && fileDado.fly) {
      base.dado_fly = { ...fileDado };
    }
  } else if (
    prefs?.dado !== undefined &&
    prefs.dado !== false &&
    prefs.dado.fly
  ) {
    base.dado_fly = { ...prefs.dado };
  }
  // Modeled closed mortise fly (v428mortiseedge):
  // same opt-in resolution as dado — config file wins
  // over preferences, absent carries no key.
  const fileMortise = file?.mortise;
  if (fileMortise !== undefined) {
    if (fileMortise !== false && fileMortise.fly) {
      base.mortise_fly = { ...fileMortise };
    }
  } else if (
    prefs?.mortise !== undefined &&
    prefs.mortise !== false &&
    prefs.mortise.fly
  ) {
    base.mortise_fly = { ...prefs.mortise };
  }
  // Modeled tenon fly (v428tenonedge): same opt-in
  // resolution as mortise — config file wins over
  // preferences, absent carries no key.
  const fileTenon = file?.tenon;
  if (fileTenon !== undefined) {
    if (fileTenon !== false && fileTenon.fly) {
      base.tenon_fly = { ...fileTenon };
    }
  } else if (
    prefs?.tenon !== undefined &&
    prefs.tenon !== false &&
    prefs.tenon.fly
  ) {
    base.tenon_fly = { ...prefs.tenon };
  }
  // Modeled closed biscuit fly (v428biscuitslot):
  // same opt-in resolution as dado — config file wins
  // over preferences, absent carries no key.
  const fileBiscuit = file?.biscuit;
  if (fileBiscuit !== undefined) {
    if (fileBiscuit !== false && fileBiscuit.fly) {
      base.biscuit_fly = { ...fileBiscuit };
    }
  } else if (
    prefs?.biscuit !== undefined &&
    prefs.biscuit !== false &&
    prefs.biscuit.fly
  ) {
    base.biscuit_fly = { ...prefs.biscuit };
  }
  // Modeled pocket-screw slot fly (v428pocketscrew):
  // same opt-in resolution as biscuit — config file
  // wins over preferences, absent carries no key.
  const filePocketScrew = file?.pocketscrew;
  if (filePocketScrew !== undefined) {
    if (filePocketScrew !== false && filePocketScrew.fly) {
      base.pocketscrew_fly = { ...filePocketScrew };
    }
  } else if (
    prefs?.pocketscrew !== undefined &&
    prefs.pocketscrew !== false &&
    prefs.pocketscrew.fly
  ) {
    base.pocketscrew_fly = { ...prefs.pocketscrew };
  }
  // Modeled hinge cup fly (v428hingecup): same
  // opt-in resolution as biscuit — config file wins
  // over preferences, absent carries no key.
  const fileHingecup = file?.hingecup;
  if (fileHingecup !== undefined) {
    if (fileHingecup !== false && fileHingecup.fly) {
      base.hingecup_fly = { ...fileHingecup };
    }
  } else if (
    prefs?.hingecup !== undefined &&
    prefs.hingecup !== false &&
    prefs.hingecup.fly
  ) {
    base.hingecup_fly = { ...prefs.hingecup };
  }
  // Modeled cam lock fly (v428camlock): same
  // opt-in resolution as biscuit — config file wins
  // over preferences, absent carries no key.
  const fileCamlock = file?.camlock;
  if (fileCamlock !== undefined) {
    if (fileCamlock !== false && fileCamlock.fly) {
      base.camlock_fly = { ...fileCamlock };
    }
  } else if (
    prefs?.camlock !== undefined &&
    prefs.camlock !== false &&
    prefs.camlock.fly
  ) {
    base.camlock_fly = { ...prefs.camlock };
  }
  // Modeled shelf-pin fly (v428shelfpin): same
  // opt-in resolution as hingecup — config file wins
  // over preferences, absent carries no key.
  const fileShelfpin = file?.shelfpin;
  if (fileShelfpin !== undefined) {
    if (fileShelfpin !== false && fileShelfpin.fly) {
      base.shelfpin_fly = { ...fileShelfpin };
    }
  } else if (
    prefs?.shelfpin !== undefined &&
    prefs.shelfpin !== false &&
    prefs.shelfpin.fly
  ) {
    base.shelfpin_fly = { ...prefs.shelfpin };
  }
  // Modeled fold V-groove fly (v428foldvgroove): same
  // opt-in resolution as shelfpin — config file wins
  // over preferences, absent carries no key.
  const fileFoldvgroove = file?.foldvgroove;
  if (fileFoldvgroove !== undefined) {
    if (fileFoldvgroove !== false && fileFoldvgroove.fly) {
      base.foldvgroove_fly = { ...fileFoldvgroove };
    }
  } else if (
    prefs?.foldvgroove !== undefined &&
    prefs.foldvgroove !== false &&
    prefs.foldvgroove.fly
  ) {
    base.foldvgroove_fly = { ...prefs.foldvgroove };
  }
  // Modeled vent slot fly (v428ventslot): same
  // opt-in resolution as shelfpin — config file wins
  // over preferences, absent carries no key.
  const fileVentslot = file?.ventslot;
  if (fileVentslot !== undefined) {
    if (fileVentslot !== false && fileVentslot.fly) {
      base.ventslot_fly = { ...fileVentslot };
    }
  } else if (
    prefs?.ventslot !== undefined &&
    prefs.ventslot !== false &&
    prefs.ventslot.fly
  ) {
    base.ventslot_fly = { ...prefs.ventslot };
  }
  // Modeled O-ring groove fly (v428orringgroove):
  // same opt-in resolution as ventslot — config file
  // wins over preferences, absent carries no key.
  const fileOrringgroove = file?.orringgroove;
  if (fileOrringgroove !== undefined) {
    if (fileOrringgroove !== false && fileOrringgroove.fly) {
      base.orringgroove_fly = { ...fileOrringgroove };
    }
  } else if (
    prefs?.orringgroove !== undefined &&
    prefs.orringgroove !== false &&
    prefs.orringgroove.fly
  ) {
    base.orringgroove_fly = { ...prefs.orringgroove };
  }
  // Modeled kerf-bend fly (v428kerfbend): same
  // opt-in resolution as ventslot — config file wins
  // over preferences, absent carries no key.
  const fileKerfbend = file?.kerfbend;
  if (fileKerfbend !== undefined) {
    if (fileKerfbend !== false && fileKerfbend.fly) {
      base.kerfbend_fly = { ...fileKerfbend };
    }
  } else if (
    prefs?.kerfbend !== undefined &&
    prefs.kerfbend !== false &&
    prefs.kerfbend.fly
  ) {
    base.kerfbend_fly = { ...prefs.kerfbend };
  }
  // Common-line shared-edge fly (v428commonline):
  // same opt-in resolution as kerfbend — config file
  // wins over preferences, absent carries no key.
  const fileCommonline = file?.commonline;
  if (fileCommonline !== undefined) {
    if (fileCommonline !== false && fileCommonline.fly) {
      base.commonline_fly = { ...fileCommonline };
    }
  } else if (
    prefs?.commonline !== undefined &&
    prefs.commonline !== false &&
    prefs.commonline.fly
  ) {
    base.commonline_fly = { ...prefs.commonline };
  }
  // Modeled pencil trace fly (v428penciltrace):
  // same opt-in resolution as kerfbend — config file
  // wins over preferences, absent carries no key.
  const filePenciltrace = file?.penciltrace;
  if (filePenciltrace !== undefined) {
    if (filePenciltrace !== false && filePenciltrace.fly) {
      base.penciltrace_fly = { ...filePenciltrace };
    }
  } else if (
    prefs?.penciltrace !== undefined &&
    prefs.penciltrace !== false &&
    prefs.penciltrace.fly
  ) {
    base.penciltrace_fly = { ...prefs.penciltrace };
  }
  // Modeled waterline fly (v428waterline): same
  // opt-in resolution as penciltrace — config file
  // wins over preferences, absent carries no key.
  const fileWaterline = file?.waterline;
  if (fileWaterline !== undefined) {
    if (fileWaterline !== false && fileWaterline.fly) {
      base.waterline_fly = { ...fileWaterline };
    }
  } else if (
    prefs?.waterline !== undefined &&
    prefs.waterline !== false &&
    prefs.waterline.fly
  ) {
    base.waterline_fly = { ...prefs.waterline };
  }
  // Modeled flowline fly (v428flowline): same
  // opt-in resolution as penciltrace — config file
  // wins over preferences, absent carries no key.
  const fileFlowline = file?.flowline;
  if (fileFlowline !== undefined) {
    if (fileFlowline !== false && fileFlowline.fly) {
      base.flowline_fly = { ...fileFlowline };
    }
  } else if (
    prefs?.flowline !== undefined &&
    prefs.flowline !== false &&
    prefs.flowline.fly
  ) {
    base.flowline_fly = { ...prefs.flowline };
  }
  // Measured peck drill fly (v428peckdrill): same
  // opt-in resolution as penciltrace — config file
  // wins over preferences, absent carries no key.
  const filePeckdrill = file?.peckdrill;
  if (filePeckdrill !== undefined) {
    if (filePeckdrill !== false && filePeckdrill.fly) {
      base.peckdrill_fly = { ...filePeckdrill };
    }
  } else if (
    prefs?.peckdrill !== undefined &&
    prefs.peckdrill !== false &&
    prefs.peckdrill.fly
  ) {
    base.peckdrill_fly = { ...prefs.peckdrill };
  }
  // Spot drill fly (v428spotdrill): same opt-in
  // resolution as peckdrill — config file wins over
  // preferences, absent carries no key.
  const fileSpotdrill = file?.spotdrill;
  if (fileSpotdrill !== undefined) {
    if (fileSpotdrill !== false && fileSpotdrill.fly) {
      base.spotdrill_fly = { ...fileSpotdrill };
    }
  } else if (
    prefs?.spotdrill !== undefined &&
    prefs.spotdrill !== false &&
    prefs.spotdrill.fly
  ) {
    base.spotdrill_fly = { ...prefs.spotdrill };
  }
  // Reamer finish fly (v428reamerfinish): same
  // opt-in resolution as spotdrill — config file
  // wins over preferences, absent carries no key.
  const fileReamerfinish = file?.reamerfinish;
  if (fileReamerfinish !== undefined) {
    if (fileReamerfinish !== false && fileReamerfinish.fly) {
      base.reamerfinish_fly = { ...fileReamerfinish };
    }
  } else if (
    prefs?.reamerfinish !== undefined &&
    prefs.reamerfinish !== false &&
    prefs.reamerfinish.fly
  ) {
    base.reamerfinish_fly = { ...prefs.reamerfinish };
  }
  // Rigid tapping fly (v428rigidtapping): same
  // opt-in resolution as reamerfinish — config file
  // wins over preferences, absent carries no key.
  const fileRigidtapping = file?.rigidtapping;
  if (fileRigidtapping !== undefined) {
    if (fileRigidtapping !== false && fileRigidtapping.fly) {
      base.rigidtapping_fly = { ...fileRigidtapping };
    }
  } else if (
    prefs?.rigidtapping !== undefined &&
    prefs.rigidtapping !== false &&
    prefs.rigidtapping.fly
  ) {
    base.rigidtapping_fly = { ...prefs.rigidtapping };
  }
  // Helical bore fly (v428helicalbore): same opt-in
  // resolution as peckdrill — config file wins over
  // preferences, absent carries no key.
  const fileHelicalbore = file?.helicalbore;
  if (fileHelicalbore !== undefined) {
    if (fileHelicalbore !== false && fileHelicalbore.fly) {
      base.helicalbore_fly = { ...fileHelicalbore };
    }
  } else if (
    prefs?.helicalbore !== undefined &&
    prefs.helicalbore !== false &&
    prefs.helicalbore.fly
  ) {
    base.helicalbore_fly = { ...prefs.helicalbore };
  }
  // Trochoidal slot fly (v428trochoidalslot): same
  // opt-in resolution as peckdrill — config file
  // wins over preferences, absent carries no key.
  const fileTrochoidalslot = file?.trochoidalslot;
  if (fileTrochoidalslot !== undefined) {
    if (fileTrochoidalslot !== false && fileTrochoidalslot.fly) {
      base.trochoidalslot_fly = { ...fileTrochoidalslot };
    }
  } else if (
    prefs?.trochoidalslot !== undefined &&
    prefs.trochoidalslot !== false &&
    prefs.trochoidalslot.fly
  ) {
    base.trochoidalslot_fly = { ...prefs.trochoidalslot };
  }
  // Ramp entry fly (v428rampentry): same opt-in
  // resolution as trochoidalslot — config file wins
  // over preferences, absent carries no key.
  const fileRampentry = file?.rampentry;
  if (fileRampentry !== undefined) {
    if (fileRampentry !== false && fileRampentry.fly) {
      base.rampentry_fly = { ...fileRampentry };
    }
  } else if (
    prefs?.rampentry !== undefined &&
    prefs.rampentry !== false &&
    prefs.rampentry.fly
  ) {
    base.rampentry_fly = { ...prefs.rampentry };
  }
  // Plunge roughing fly (v428plungeroughing): same
  // opt-in resolution as rampentry — config file
  // wins over preferences, absent carries no key.
  const filePlungeroughing = file?.plungeroughing;
  if (filePlungeroughing !== undefined) {
    if (filePlungeroughing !== false && filePlungeroughing.fly) {
      base.plungeroughing_fly = { ...filePlungeroughing };
    }
  } else if (
    prefs?.plungeroughing !== undefined &&
    prefs.plungeroughing !== false &&
    prefs.plungeroughing.fly
  ) {
    base.plungeroughing_fly = { ...prefs.plungeroughing };
  }
  // Spiral finish fly (v428spiralfinish): same
  // opt-in resolution as rampentry — config file
  // wins over preferences, absent carries no key.
  const fileSpiralfinish = file?.spiralfinish;
  if (fileSpiralfinish !== undefined) {
    if (fileSpiralfinish !== false && fileSpiralfinish.fly) {
      base.spiralfinish_fly = { ...fileSpiralfinish };
    }
  } else if (
    prefs?.spiralfinish !== undefined &&
    prefs.spiralfinish !== false &&
    prefs.spiralfinish.fly
  ) {
    base.spiralfinish_fly = { ...prefs.spiralfinish };
  }
  // Flatland finish fly (v428flatlandfinish):
  // same opt-in resolution as spiralfinish — config file
  // wins over preferences, absent carries no key.
  const fileFlatlandfinish = file?.flatlandfinish;
  if (fileFlatlandfinish !== undefined) {
    if (fileFlatlandfinish !== false && fileFlatlandfinish.fly) {
      base.flatlandfinish_fly = { ...fileFlatlandfinish };
    }
  } else if (
    prefs?.flatlandfinish !== undefined &&
    prefs.flatlandfinish !== false &&
    prefs.flatlandfinish.fly
  ) {
    base.flatlandfinish_fly = { ...prefs.flatlandfinish };
  }
  // Profile lead-in/out fly (v428leadinout): same
  // opt-in resolution as trochoidalslot — config
  // file wins over preferences, absent no key.
  const fileLeadinout = file?.leadinout;
  if (fileLeadinout !== undefined) {
    if (fileLeadinout !== false && fileLeadinout.fly) {
      base.leadinout_fly = { ...fileLeadinout };
    }
  } else if (
    prefs?.leadinout !== undefined &&
    prefs.leadinout !== false &&
    prefs.leadinout.fly
  ) {
    base.leadinout_fly = { ...prefs.leadinout };
  }
  // Onion-skin holding fly (v428onionskin): same
  // opt-in resolution as leadinout — config file
  // wins over preferences, absent no key.
  const fileOnionskin = file?.onionskin;
  if (fileOnionskin !== undefined) {
    if (fileOnionskin !== false && fileOnionskin.fly) {
      base.onionskin_fly = { ...fileOnionskin };
    }
  } else if (
    prefs?.onionskin !== undefined &&
    prefs.onionskin !== false &&
    prefs.onionskin.fly
  ) {
    base.onionskin_fly = { ...prefs.onionskin };
  }
  // Modeled ogee edge fly (v428ogeeedge): same opt-in
  // resolution as fluting — config file wins over
  // preferences, absent carries no key.
  const fileOgee = file?.ogee;
  if (fileOgee !== undefined) {
    if (fileOgee !== false && fileOgee.fly) {
      base.ogee_fly = { ...fileOgee };
    }
  } else if (
    prefs?.ogee !== undefined &&
    prefs.ogee !== false &&
    prefs.ogee.fly
  ) {
    base.ogee_fly = { ...prefs.ogee };
  }
  // Modeled cove edge fly (v428coveedge): same opt-in
  // resolution as ogee — config file wins over
  // preferences, absent carries no key.
  const fileCove = file?.cove;
  if (fileCove !== undefined) {
    if (fileCove !== false && fileCove.fly) {
      base.cove_fly = { ...fileCove };
    }
  } else if (
    prefs?.cove !== undefined &&
    prefs.cove !== false &&
    prefs.cove.fly
  ) {
    base.cove_fly = { ...prefs.cove };
  }
  // Modeled bead edge fly (v428beadedge): same opt-in
  // resolution as cove — config file wins over
  // preferences, absent carries no key.
  const fileBead = file?.bead;
  if (fileBead !== undefined) {
    if (fileBead !== false && fileBead.fly) {
      base.bead_fly = { ...fileBead };
    }
  } else if (
    prefs?.bead !== undefined &&
    prefs.bead !== false &&
    prefs.bead.fly
  ) {
    base.bead_fly = { ...prefs.bead };
  }
  // Modeled thumbnail edge fly (v428thumbnailedge):
  // same opt-in resolution as bead — config file wins
  // over preferences, absent carries no key.
  const fileThumbnail = file?.thumbnail;
  if (fileThumbnail !== undefined) {
    if (fileThumbnail !== false && fileThumbnail.fly) {
      base.thumbnail_fly = { ...fileThumbnail };
    }
  } else if (
    prefs?.thumbnail !== undefined &&
    prefs.thumbnail !== false &&
    prefs.thumbnail.fly
  ) {
    base.thumbnail_fly = { ...prefs.thumbnail };
  }
  // Modeled astragal edge fly (v428astragaledge):
  // same opt-in resolution as bead — config file wins
  // over preferences, absent carries no key.
  const fileAstragal = file?.astragal;
  if (fileAstragal !== undefined) {
    if (fileAstragal !== false && fileAstragal.fly) {
      base.astragal_fly = { ...fileAstragal };
    }
  } else if (
    prefs?.astragal !== undefined &&
    prefs.astragal !== false &&
    prefs.astragal.fly
  ) {
    base.astragal_fly = { ...prefs.astragal };
  }
  // Modeled ovolo edge fly (v428ovoloedge):
  // same opt-in resolution as bead — config file wins
  // over preferences, absent carries no key.
  const fileOvolo = file?.ovolo;
  if (fileOvolo !== undefined) {
    if (fileOvolo !== false && fileOvolo.fly) {
      base.ovolo_fly = { ...fileOvolo };
    }
  } else if (
    prefs?.ovolo !== undefined &&
    prefs.ovolo !== false &&
    prefs.ovolo.fly
  ) {
    base.ovolo_fly = { ...prefs.ovolo };
  }
  // Modeled scotia edge fly (v428scotiaedge):
  // same opt-in resolution as bead — config file wins
  // over preferences, absent carries no key.
  const fileScotia = file?.scotia;
  if (fileScotia !== undefined) {
    if (fileScotia !== false && fileScotia.fly) {
      base.scotia_fly = { ...fileScotia };
    }
  } else if (
    prefs?.scotia !== undefined &&
    prefs.scotia !== false &&
    prefs.scotia.fly
  ) {
    base.scotia_fly = { ...prefs.scotia };
  }
  // Modeled cavetto edge fly (v428cavettoedge):
  // same opt-in resolution as bead — config file wins
  // over preferences, absent carries no key.
  const fileCavetto = file?.cavetto;
  if (fileCavetto !== undefined) {
    if (fileCavetto !== false && fileCavetto.fly) {
      base.cavetto_fly = { ...fileCavetto };
    }
  } else if (
    prefs?.cavetto !== undefined &&
    prefs.cavetto !== false &&
    prefs.cavetto.fly
  ) {
    base.cavetto_fly = { ...prefs.cavetto };
  }
  // Modeled tongue-and-groove joint fly (v428tonguegrooveedge):
  // same opt-in resolution as bead — config file wins
  // over preferences, absent carries no key.
  const fileTonguegroove = file?.tonguegroove;
  if (fileTonguegroove !== undefined) {
    if (fileTonguegroove !== false && fileTonguegroove.fly) {
      base.tonguegroove_fly = { ...fileTonguegroove };
    }
  } else if (
    prefs?.tonguegroove !== undefined &&
    prefs.tonguegroove !== false &&
    prefs.tonguegroove.fly
  ) {
    base.tonguegroove_fly = { ...prefs.tonguegroove };
  }
  // Modeled finger/box joint fly (v428fingerjointedge):
  // same opt-in resolution as bead — config file wins
  // over preferences, absent carries no key.
  const fileFingerjoint = file?.fingerjoint;
  if (fileFingerjoint !== undefined) {
    if (fileFingerjoint !== false && fileFingerjoint.fly) {
      base.fingerjoint_fly = { ...fileFingerjoint };
    }
  } else if (
    prefs?.fingerjoint !== undefined &&
    prefs.fingerjoint !== false &&
    prefs.fingerjoint.fly
  ) {
    base.fingerjoint_fly = { ...prefs.fingerjoint };
  }
  // Modeled half-lap joint fly (v428halflapedge):
  // same opt-in resolution as fingerjoint — config
  // file wins over preferences, absent no key.
  const fileHalflap = file?.halflap;
  if (fileHalflap !== undefined) {
    if (fileHalflap !== false && fileHalflap.fly) {
      base.halflap_fly = { ...fileHalflap };
    }
  } else if (
    prefs?.halflap !== undefined &&
    prefs.halflap !== false &&
    prefs.halflap.fly
  ) {
    base.halflap_fly = { ...prefs.halflap };
  }
  // Modeled rabbet joint fly (v428rabbetedge):
  // same opt-in resolution as fingerjoint — config
  // file wins over preferences, absent no key.
  const fileRabbet = file?.rabbet;
  if (fileRabbet !== undefined) {
    if (fileRabbet !== false && fileRabbet.fly) {
      base.rabbet_fly = { ...fileRabbet };
    }
  } else if (
    prefs?.rabbet !== undefined &&
    prefs.rabbet !== false &&
    prefs.rabbet.fly
  ) {
    base.rabbet_fly = { ...prefs.rabbet };
  }
  // Modeled bridle joint fly (v428bridleedge):
  // same opt-in resolution as halflap — config
  // file wins over preferences, absent no key.
  const fileBridle = file?.bridle;
  if (fileBridle !== undefined) {
    if (fileBridle !== false && fileBridle.fly) {
      base.bridle_fly = { ...fileBridle };
    }
  } else if (
    prefs?.bridle !== undefined &&
    prefs.bridle !== false &&
    prefs.bridle.fly
  ) {
    base.bridle_fly = { ...prefs.bridle };
  }
  const fileInlay = file?.vcarve?.inlay;
  if (fileInlay !== undefined && fileInlay !== false) {
    base.vcarve_inlay = { ...fileInlay };
  } else if (
    fileInlay === undefined &&
    prefs?.vcarve?.inlay !== undefined &&
    prefs.vcarve.inlay !== false
  ) {
    base.vcarve_inlay = { ...prefs.vcarve.inlay };
  }
  return base;
}

/** Compute the effective z_zero and its source from a --config
 * file and home preferences (mldxf_config.py
 * effective_z_zero) — the same rule resolveConfig applies,
 * exposed for the job snapshot (the job records both). */
export function effectiveZZero(
  configFile?: RunConfig | null,
  preferences?: Preferences | null,
): { zZero: ZZero; source: string } {
  const fileZ = configFile?.vcarve?.z_zero;
  if (fileZ === "top" || fileZ === "bottom") return { zZero: fileZ, source: "config file" };
  const prefZ = preferences?.vcarve?.z_zero;
  if (prefZ === "top" || prefZ === "bottom") return { zZero: prefZ, source: "home preferences" };
  return { zZero: "top", source: "default" };
}

/** The effective grain direction from a --config file (the
 * same rule resolveConfig applies, exposed for the job
 * snapshot): the file's grain_direction when it names an
 * axis, else null — no home fallback, no default. */
export function effectiveGrainDirection(
  configFile?: RunConfig | null,
): GrainDirection | null {
  const g = configFile?.grain_direction;
  if (g === "x" || g === "y") return g;
  return null;
}

/** The effective cut direction from a --config file (F11,
 * the same rule resolveConfig applies, exposed for the job
 * snapshot): the file's cut_direction when it names a
 * direction, else null — no home fallback, no default. */
/** The effective per-part grain constraint from a --config
 * file (v428grainconstraint, the same rule resolveConfig
 * applies, exposed for the job snapshot): the file's
 * part_grain when it names at least one pattern, else null
 * — no home fallback, no default. */
export function effectivePartGrain(
  configFile?: RunConfig | null,
): Record<string, PartGrain> | null {
  const g = configFile?.part_grain;
  if (g !== undefined && g !== null && typeof g === "object" && Object.keys(g).length > 0) {
    return { ...g };
  }
  return null;
}

export function effectiveCutDirection(
  configFile?: RunConfig | null,
): CutDirection | null {
  const c = configFile?.cut_direction;
  if (c === "climb" || c === "conventional") return c;
  return null;
}

/** The effective stock-probe config from a --config file and
 * home preferences (v428stockprobe, the same rule
 * resolveConfig applies, exposed for the job snapshot): the
 * file's object wins, an explicit false in the file turns a
 * preferences probe off, else the preferences object; null
 * when neither opts in — no default probe hardware. The
 * snapshot contents are re-validated here because the
 * snapshot path reads raw file JSON, not the validated
 * RunConfig. */
export function effectiveStockProbe(
  configFile?: RunConfig | null,
  preferences?: Preferences | null,
): StockProbeConfig | null {
  const fileProbe = (configFile as { stock_probe?: unknown } | null)?.stock_probe;
  if (fileProbe !== undefined) {
    const validated = validateStockProbeConfig(fileProbe, "config file");
    return validated === false ? null : structuredClone(validated);
  }
  const prefProbe = (preferences as { stock_probe?: unknown } | null)?.stock_probe;
  if (prefProbe !== undefined) {
    const validated = validateStockProbeConfig(prefProbe, "home preferences");
    return validated === false ? null : structuredClone(validated);
  }
  return null;
}

/** The effective flip-probe config (v428flipprobe, same rule
 * as effectiveStockProbe): file wins, explicit false off,
 * else preferences; null when neither opts in. */
export function effectiveFlipProbe(
  configFile?: RunConfig | null,
  preferences?: Preferences | null,
): FlipProbeConfig | null {
  const fileFlip = (configFile as { flip_probe?: unknown } | null)?.flip_probe;
  if (fileFlip !== undefined) {
    const validated = validateFlipProbeConfig(fileFlip, "config file");
    return validated === false ? null : structuredClone(validated);
  }
  const prefFlip = (preferences as { flip_probe?: unknown } | null)?.flip_probe;
  if (prefFlip !== undefined) {
    const validated = validateFlipProbeConfig(prefFlip, "home preferences");
    return validated === false ? null : structuredClone(validated);
  }
  return null;
}
