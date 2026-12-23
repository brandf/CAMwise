// docs-v4/bench/logfig.test.ts — V4.20 §6.2 Kookabus delta-log figure pin.
//
// The spec (§1.3 body, §6.3 body) and the two proof-file comments
// (staging_proof.ts, gpudefect_proof.ts) must all state the MEASURED
// Kookabus CPU v2 log size. The Nov 28 figure (73,461,904 entries /
// ~1,121 MB) is 21,188 entries short of the Dec 7 fresh-build
// measurement. (The §1.3 passage is the one the brief calls "§6.2
// body, lines 262-266" — it sits in §1.3, which states the §6.2
// figure; the §6.2 section itself states no entry count.)
//
// MEASURED value and source (read first-hand, not taken on trust):
//   73,483,092 entries / 1,121.3 MB (73,483,092 x 16 B = 1,175,729,472
//   bytes = 1,121.3 MiB) — the seek worker's Dec 7 fresh in-memory
//   Kookabus builds, TWO independent builds agreeing:
//     hidden_files/battery_v424seek_2026-12-07.log §3 ("Incidental
//     confirmation: the fresh in-memory Kookabus build has
//     73,483,092 entries (base jobs-mem) vs the staging log's
//     73,368,707")
//     ~/workspace/v424seek-verify/bench_jobsmem_kookabus_base.log:
//       "build 256613 ms, 469 slices, 70767 moves, 73483092 entries"
//     ~/workspace/v424seek-verify/bench_jobsmem_kookabus_branch.log:
//       "build 189275 ms, 469 slices, 70767 moves, 73483092 entries"
//   (73,368,707 is the GPU-built log, a DIFFERENT number — it is
//   not the figure pinned here and is not asserted.)
//
// History is append-only: the spec's Nov 27/28 changelog lines still
// record 73,461,904 as what was believed THEN — this test pins that
// history in place and only asserts the BODY figures and the comments.
// Historical mentions of 111,159,665 as the corrected-away figure
// (staging_proof.ts, gpudefect_proof.ts, spec changelog) are fine and
// are not asserted absent — only the CURRENT (measured) claim is.

import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { describe, expect, test } from "bun:test";

const MEASURED_ENTRIES = 73_483_092;
const BYTES_PER_ENTRY = 16;
const MEASURED_MB = (MEASURED_ENTRIES * BYTES_PER_ENTRY) / 1048576; // 1121.263...

const REPO_ROOT = join(dirname(import.meta.path), "..", "..");
const SPEC =
  process.env.LOGFIG_SPEC ??
  join(
    REPO_ROOT,
    "..",
    "goals",
    "onshape-to-vcarve-2-5d-automation",
    "files",
    "V4_SIM_SPEC.md",
  );
// The spec lives outside the tracked tree (goal files/); in an
// exact-tree (git archive) run it is absent and the three spec
// tests skip by name instead of ENOENTing (gated-queue item G).
// When the spec IS present (default path or LOGFIG_SPEC) they run
// and assert exactly as before — the skip fires only on absence.
const SPEC_PRESENT = existsSync(SPEC);
const SPEC_SKIP = `[skips when V4_SIM_SPEC.md absent at ${SPEC} — set LOGFIG_SPEC]`;
const STAGING_PROOF = join(dirname(import.meta.path), "staging_proof.ts");
const GPUDEFECT_PROOF = join(dirname(import.meta.path), "gpudefect_proof.ts");

function flat(path: string): string {
  return readFileSync(path, "utf8").replace(/\s+/g, " ");
}

function section(text: string, heading: string, nextHeading: string): string {
  const start = text.indexOf(heading);
  const end = text.indexOf(nextHeading, start + heading.length);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  return text.slice(start, end);
}

// `order` names which capture group is which: the spec bodies state
// "N entries / M MB" (entries first), the staging comment states
// "M MB / N entries" (MB first).
function parseEntriesMB(
  text: string,
  pattern: RegExp,
  label: string,
  order: "entries-first" | "mb-first",
): { entries: number; mb: number } {
  const m = text.match(pattern);
  expect(m, `${label}: no current-figure match in text`).not.toBeNull();
  const first = Number(m![1].replace(/,/g, ""));
  const second = Number(m![2].replace(/,/g, ""));
  expect(Number.isFinite(first) && Number.isFinite(second)).toBe(true);
  return order === "entries-first"
    ? { entries: first, mb: second }
    : { entries: second, mb: first };
}

function assertFigure(
  got: { entries: number; mb: number },
  label: string,
): void {
  expect(got.entries).toBe(MEASURED_ENTRIES);
  expect(Math.abs(got.mb - MEASURED_MB)).toBeLessThan(0.05);
}

describe("§6.2 Kookabus delta-log figure (Dec 7 correction)", () => {
  test.skipIf(!SPEC_PRESENT)("spec §1.3 body states the measured figure " + SPEC_SKIP, () => {
    const spec = flat(SPEC);
    const body = section(spec, "### §1.3", "### §1.4");
    // The superseded Nov 28 figure is still NAMED in the body, framed
    // as history ("the Nov 28 figure of 73,461,904 ... was 21,188
    // short") — that is the historical note, not the current claim.
    // The current claim is what the regex below parses.
    expect(body).toContain("the Nov 28 figure of 73,461,904");
    assertFigure(
      parseEntriesMB(
        body,
        /the true v2 log is\s+([\d,]+)\s+entries\s*\/\s*~?([\d,.]+)\s*MB/,
        "spec §1.3 body",
        "entries-first",
      ),
      "spec §1.3 body",
    );
  });

  test.skipIf(!SPEC_PRESENT)("spec §6.3 body states the measured figure " + SPEC_SKIP, () => {
    const spec = flat(SPEC);
    const body = section(spec, "### §6.3", "### §6.4");
    // As §1.3: the superseded figure is still named, framed as
    // history ("the Nov 28 figure of 73,461,904 ... was 21,188
    // short"), not as the current claim.
    expect(body).toContain("the Nov 28 figure of 73,461,904");
    assertFigure(
      parseEntriesMB(
        body,
        /The Kookabus v2 log is\s+([\d,]+)\s+entries\s*\/\s*~?([\d,.]+)\s*MB/,
        "spec §6.3 body",
        "entries-first",
      ),
      "spec §6.3 body",
    );
  });

  test("staging_proof.ts comment states the measured figure", () => {
    const text = flat(STAGING_PROOF);
    assertFigure(
      parseEntriesMB(
        text,
        /measured\s+([\d,.]+)\s*MB\s*\/\s*([\d,]+)\s*entries/,
        "staging_proof.ts",
        "mb-first",
      ),
      "staging_proof.ts",
    );
  });

  test("gpudefect_proof.ts comment states the measured entry count", () => {
    const text = flat(GPUDEFECT_PROOF);
    // The figure wraps across comment lines, so the flattened text
    // carries a "//" marker between the colon and the number.
    const m = text.match(/post-phantom-fix:\s*(?:\/\/\s*)?([\d,]+)/);
    expect(
      m,
      `gpudefect_proof.ts: no "post-phantom-fix: <entries>" figure found`,
    ).not.toBeNull();
    expect(Number(m![1].replace(/,/g, ""))).toBe(MEASURED_ENTRIES);
  });

  test("entries x 16 B/entry is 1,121.3 MB (the MB half is arithmetic)", () => {
    expect(MEASURED_MB).toBeGreaterThan(1121.26);
    expect(MEASURED_MB).toBeLessThan(1121.27);
  });

  test.skipIf(!SPEC_PRESENT)("spec changelog history is preserved (append-only) " + SPEC_SKIP, () => {
    const spec = flat(SPEC);
    // Nov 28 GPU-defect-fix changelog line records what was believed
    // then; the correction goes in the body + a NEW Dec 7 line, never
    // by rewriting this sentence.
    expect(spec).toContain(
      "the true log is 73,461,904 entries / ~1,121 MB (CPU), GPU 73,368,707",
    );
  });
});
