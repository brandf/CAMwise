// execution/toolpaths_hash.ts — B17 verified-gate: the toolpaths fingerprint.
//
// The fingerprint is sha256 of the toolpaths identity bytes: canonical
// JSON of the toolpaths section minus the derived motion fields
// (mldxf.py _toolpaths_identity_bytes, V3.14). Motion is a deterministic
// function of the moves, so it carries no identity of its own: the
// rerun comparison guards the moves, and a pre-V3.14 job (no motion
// recorded) must still rerun clean against a regenerated section that
// carries it. A regeneration that changes nothing re-derives the same
// fingerprint, so the gate keys on content, not on regenerating.
//
// The canonicalisation (sorted keys, 2-space indent, trailing newline)
// is spelled out here rather than imported from lib/app/assemble.ts:
// lib/execution sits below lib/app in the layer order and must not
// import it. The two spellings must agree byte-for-byte — the gate
// test pins that (lib/app/gcode_verify_gate.test.ts, "identity bytes
// agree across layers").
//
// The gate (simGate, the _sim_gate of mldxf.py): open only when the
// job's sim section carries a fingerprint equal to the sha256 of the
// current toolpaths' identity bytes AND the job carries no failing
// stock validation (Check B). `sim` is written by cmd_sim with its
// fingerprint only on a fully passing sim (Check A and Check B —
// fix M3: a Check B failure strips the fingerprint before
// publishing, so a failed sim can never gate a post open). Closed
// when there is no sim section (sim_missing), when the sim predates
// the fingerprint (sim_stale), when the toolpaths changed since the
// sim ran (sim_stale), or when the recorded sim failed stock
// validation (sim_failed — the defense in depth for jobs published
// with a fingerprint + failing validation before the fix). A sim
// recorded before the fingerprint existed has none and can never gate
// a post open — absence is closed, not skipped (the validator says
// so: validate_job.ts).

import { createHash } from "node:crypto";

/** The derived motion fields, stripped from the identity bytes
 * (V3.14 — see the header). */
export const TOOLPATHS_MOTION_KEYS = [
  "motion_time_s",
  "motion_by_tool",
  "motion_by_operation",
] as const;

/** Sort an object's keys recursively (arrays keep their order;
 * undefined values drop, as JSON.stringify drops them). The same
 * rule as lib/app/assemble.ts's sortDeep, duplicated here for the
 * layer reason in the header. */
function sortDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortDeep);
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v === undefined) continue;
      out[key] = sortDeep(v);
    }
    return out;
  }
  return value;
}

/** Canonical JSON bytes: sorted keys, 2-space indent, trailing
 * newline (the job.json form). */
function canonicalJsonBytes(obj: unknown): string {
  return `${JSON.stringify(sortDeep(obj), null, 2)}\n`;
}

/** Canonical bytes of a toolpaths section minus the derived motion
 * fields (mldxf.py _toolpaths_identity_bytes, V3.14). */
export function toolpathsIdentityBytes(
  section: Record<string, unknown> | null | undefined,
): string {
  const stripped: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(section ?? {})) {
    if (!(TOOLPATHS_MOTION_KEYS as readonly string[]).includes(k)) {
      stripped[k] = v;
    }
  }
  return canonicalJsonBytes(stripped);
}

/** Stream the canonical identity bytes of `root` (already stripped
 * of the motion fields) into `hash`, byte-identical to
 * canonicalJsonBytes(root) but without materialising the sortDeep
 * copy or the whole string, and without recursion (v426hashstream,
 * simverifyspread §4.4: at 650k entries the copy + string added
 * ~515 MB RSS; 25k-deep nesting threw RangeError). Semantics mirror
 * sortDeep + JSON.stringify exactly: sorted keys (integer-like keys
 * first, numeric — the engine's own order on the sortDeep copy),
 * undefined/function/symbol object values dropped, array holes and
 * such values null, NaN/Infinity null, BigInt throws. An own
 * enumerable toJSON is copied by sortDeep and then called by
 * JSON.stringify, whose return value is stringified UNSORTED — the
 * `raw` frame mode replicates that subtree. */
function streamCanonicalJson(
  hash: ReturnType<typeof createHash>,
  root: Record<string, unknown>,
): void {
  let buf = "";
  const emit = (text: string): void => {
    buf += text;
    if (buf.length >= 65536) {
      hash.update(buf, "utf-8");
      buf = "";
    }
  };
  const keyJson = new Map<string, string>();
  const emitKey = (k: string): void => {
    let j = keyJson.get(k);
    if (j === undefined) {
      j = `${JSON.stringify(k)}: `;
      keyJson.set(k, j);
    }
    emit(j);
  };
  let spaces = " ".repeat(1024);
  const indents: string[] = [""];
  const indent = (depth: number): string => {
    let s = indents[depth];
    if (s === undefined) {
      const n = depth * 2;
      while (spaces.length < n) spaces += spaces;
      s = spaces.slice(0, n);
      indents[depth] = s;
    }
    return s;
  };
  const isIndexKey = (k: string): boolean => {
    if (k === "") return false;
    const n = Number(k);
    return Number.isInteger(n) && n >= 0 && n < 4294967295 && String(n) === k;
  };
  const orderedKeys = (obj: Record<string, unknown>, raw: boolean): string[] => {
    // sortDeep assigns into a plain {}: "__proto__" sets the copy's
    // prototype (or no-ops) and never reaches JSON.stringify.
    const keys = Object.keys(obj).filter((k) => raw || k !== "__proto__");
    if (!raw) keys.sort();
    if (!keys.some(isIndexKey)) return keys;
    const index = keys.filter(isIndexKey).sort((a, b) => Number(a) - Number(b));
    return index.concat(keys.filter((k) => !isIndexKey(k)));
  };
  type Frame = {
    value: unknown;
    key: string;
    depth: number;
    raw: boolean;
    state: "enter" | "children";
    keys: string[];
    next: number;
    emitted: number;
  };
  // The stripped section itself: sortDeep copies an own enumerable
  // toJSON onto the root copy and JSON.stringify fires it once with
  // key "" — resolve it here, subtree raw (unsorted).
  let rootValue: unknown = root;
  let rootRaw = false;
  const rootToJson = root.toJSON;
  if (typeof rootToJson === "function") {
    rootValue = (rootToJson as (key: string) => unknown).call(root, "");
    rootRaw = true;
  }
  if (rootValue === undefined || typeof rootValue === "function" || typeof rootValue === "symbol") {
    hash.update("undefined\n", "utf-8");
    return;
  }
  if (typeof rootValue === "bigint") {
    throw new TypeError("Do not know how to serialize a BigInt");
  }
  if (rootValue === null || typeof rootValue !== "object") {
    hash.update(`${JSON.stringify(rootValue)}\n`, "utf-8");
    return;
  }
  const stack: Frame[] = [
    { value: rootValue, key: "", depth: 0, raw: rootRaw, state: "enter", keys: [], next: 0, emitted: 0 },
  ];
  while (stack.length > 0) {
    const f = stack[stack.length - 1]!;
    if (f.state === "enter") {
      // toJSON was already resolved by the parent frame (exactly
      // one firing, as JSON.stringify does — a Date returned from
      // toJSON serialises as {} because its own toJSON is not
      // re-checked); the root is the plain stripped section.
      const v = f.value;
      if (v === null || typeof v === "number" || typeof v === "boolean" || typeof v === "string") {
        emit(JSON.stringify(v) as string);
        stack.pop();
        continue;
      }
      if (typeof v === "bigint") {
        throw new TypeError("Do not know how to serialize a BigInt");
      }
      if (typeof v !== "object") {
        // undefined / function / symbol reaching here is an array
        // element (object values are filtered by the parent): null.
        emit("null");
        stack.pop();
        continue;
      }
      f.keys = Array.isArray(v) ? [] : orderedKeys(v as Record<string, unknown>, f.raw);
      f.state = "children";
      emit(Array.isArray(v) ? "[" : "{");
      continue;
    }
    const v = f.value as Record<string, unknown> | unknown[];
    const total = Array.isArray(v) ? v.length : f.keys.length;
    let pushed = false;
    while (f.next < total) {
      const i = f.next++;
      const childKey = Array.isArray(v) ? String(i) : f.keys[i]!;
      let child = Array.isArray(v) ? v[i] : (v as Record<string, unknown>)[childKey];
      let childRaw = f.raw;
      if (typeof child === "object" && child !== null && !Array.isArray(child)) {
        const toJson = (child as Record<string, unknown>).toJSON;
        if (
          typeof toJson === "function" &&
          (f.raw || Object.prototype.propertyIsEnumerable.call(child, "toJSON"))
        ) {
          child = (toJson as (key: string) => unknown).call(child, childKey);
          childRaw = true;
        }
      }
      if (
        !Array.isArray(v) &&
        (child === undefined || typeof child === "function" || typeof child === "symbol")
      ) {
        continue;
      }
      emit(f.emitted === 0 ? "\n" : ",\n");
      emit(indent(f.depth + 1));
      if (!Array.isArray(v)) emitKey(childKey);
      f.emitted++;
      if (child === null || typeof child !== "object") {
        if (typeof child === "bigint") {
          throw new TypeError("Do not know how to serialize a BigInt");
        }
        emit(
          child === undefined || typeof child === "function" || typeof child === "symbol"
            ? "null"
            : (JSON.stringify(child) as string),
        );
        continue;
      }
      stack.push({
        value: child,
        key: childKey,
        depth: f.depth + 1,
        raw: childRaw,
        state: "enter",
        keys: [],
        next: 0,
        emitted: 0,
      });
      pushed = true;
      break;
    }
    if (pushed) continue;
    if (f.emitted > 0) {
      emit("\n");
      emit(indent(f.depth));
    }
    emit(Array.isArray(v) ? "]" : "}");
    stack.pop();
  }
  emit("\n");
  if (buf.length > 0) hash.update(buf, "utf-8");
}

/** sha256 of the toolpaths identity bytes (B17 verified-gate): the
 * fingerprint of the toolpaths as they sit in the job. Null when
 * the job carries no toolpaths section. Streamed (see
 * streamCanonicalJson) — same fingerprint, no deep copy. */
export function toolpathsSha256(toolpaths: unknown): string | null {
  if (typeof toolpaths !== "object" || toolpaths === null || Array.isArray(toolpaths)) {
    return null;
  }
  const stripped: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(toolpaths as Record<string, unknown>)) {
    if (!(TOOLPATHS_MOTION_KEYS as readonly string[]).includes(k)) {
      stripped[k] = v;
    }
  }
  const hash = createHash("sha256");
  streamCanonicalJson(hash, stripped);
  return hash.digest("hex");
}

/** Why the gate is closed. `sim_missing`: no sim section at all;
 * `sim_stale`: a sim exists but its fingerprint is absent or does
 * not match the current toolpaths; `sim_failed`: the recorded sim
 * failed stock validation (Check B) — its fingerprint, matching or
 * not, never opens the gate. */
export type SimGateReason = "sim_missing" | "sim_stale" | "sim_failed";

/** The B17 verified-gate: (open, reason, message). Open only when
 * job["sim"] carries a toolpaths fingerprint equal to the sha256 of
 * the current toolpaths' identity bytes AND the job carries no
 * failing stock validation. A matching fingerprint alone is not
 * enough: a Check B failure means the finished stock is not the
 * part, so the sim did not pass, whatever the fingerprint says. */
export type SimGateResult = {
  open: boolean;
  reason: SimGateReason | null;
  message: string | null;
};

export function simGate(job: Record<string, unknown>): SimGateResult {
  const sim = job.sim;
  if (typeof sim !== "object" || sim === null || Array.isArray(sim)) {
    return {
      open: false,
      reason: "sim_missing",
      message:
        "no sim verification recorded for this job — no toolpaths " +
        "fingerprint to match against; run `camwise sim --verify` " +
        "to record one",
    };
  }
  // B17 gate (fix M3): a sim that FAILED stock validation (Check B)
  // never opens the gate, even when its fingerprint matches the
  // current toolpaths. cmdSim no longer stamps a fingerprint on a
  // Check B failure, but a fingerprint stamped by the old code (or
  // any other writer) must not open the gate while the job carries
  // a failing validation section. Only "fail" closes it: "pass"
  // and "expected_extra" are passing verdicts (sim_validate.ts
  // verdict ladder), and a null/absent validation section (no
  // Check B run) leaves the fingerprint decision to the checks
  // below.
  const validation = job.validation;
  if (typeof validation === "object" && validation !== null && !Array.isArray(validation)) {
    const v = validation as Record<string, unknown>;
    if (v.verdict === "fail") {
      const parts = Array.isArray(v.parts) ? (v.parts as Record<string, unknown>[]) : [];
      const firstFail = parts.find((p) => typeof p === "object" && p !== null && p.verdict === "fail");
      const code = typeof firstFail?.error === "string" ? (firstFail.error as string) : null;
      return {
        open: false,
        reason: "sim_failed",
        message:
          `the recorded sim failed stock validation${code ? ` (${code})` : ""} — ` +
          "its toolpaths fingerprint does not open the gate; fix the " +
          "stock validation, then re-run `camwise sim --verify`",
      };
    }
  }
  // Side-B gate (v428sidebsimverify, F2d): a job with bottom
  // census or flown side-B operations verifies only when the
  // cross-flip sim passed — a pre-F2d "residual" verdict, a
  // failing verdict, or no verdict at all never opens the
  // gate, whatever the fingerprint says (the datum/census
  // can be edited after the sim without touching toolpaths).
  {
    const parts = Array.isArray(job.parts) ? job.parts : [];
    const census = parts.some(
      (p) =>
        typeof p === "object" && p !== null &&
        Array.isArray((p as Record<string, unknown>).bottom_features) &&
        ((p as Record<string, unknown>).bottom_features as unknown[]).length > 0,
    );
    const tp = job.toolpaths as { operations?: unknown[] } | undefined;
    const sideBOps = Array.isArray(tp?.operations) && tp.operations.some(
      (o) =>
        typeof o === "object" && o !== null &&
        (o as Record<string, unknown>).side === "B" &&
        Array.isArray((o as Record<string, unknown>).moves) &&
        ((o as Record<string, unknown>).moves as unknown[]).length > 0,
    );
    if (census || sideBOps) {
      const sideB = (sim as Record<string, unknown>).side_b_sim as
        | Record<string, unknown>
        | undefined;
      if (!sideB || sideB.verdict !== "pass") {
        const failures = Array.isArray(sideB?.failures) ? sideB.failures : [];
        const first = failures.find(
          (f) => typeof f === "object" && f !== null &&
            typeof (f as Record<string, unknown>).code === "string",
        ) as Record<string, unknown> | undefined;
        return {
          open: false,
          reason: "sim_failed",
          message:
            `the recorded sim did not verify both sides across the flip` +
            `${first ? ` (${first.code}: ${first.message})` : sideB ? ` (side-B verdict ${JSON.stringify(sideB.verdict)})` : " (no side-B verdict recorded)"}` +
            " — verified requires the cross-flip check B to pass; fix the side-B failure, then re-run `camwise sim --verify`",
        };
      }
    }
  }
  const recorded = (sim as Record<string, unknown>).toolpaths_sha256;
  if (typeof recorded !== "string" || recorded === "") {
    return {
      open: false,
      reason: "sim_stale",
      message:
        "the recorded sim predates the toolpaths fingerprint " +
        "— re-run `camwise sim --verify` to record one",
    };
  }
  const current = toolpathsSha256(job.toolpaths);
  if (current === null) {
    return {
      open: false,
      reason: "sim_stale",
      message:
        "the job carries no toolpaths to match the sim " +
        "against — re-run `camwise sim --verify`",
    };
  }
  if (recorded !== current) {
    return {
      open: false,
      reason: "sim_stale",
      message:
        `the toolpaths changed after the sim ran (sim ` +
        `fingerprint ${recorded.slice(0, 12)}…, current ` +
        `${current.slice(0, 12)}…) — re-run ` +
        "`camwise sim --verify`",
    };
  }
  return { open: true, reason: null, message: null };
}
