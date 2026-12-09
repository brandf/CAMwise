// Doc-refresh pin (v426docrefresh, profiletie DONE residual
// (1)): no doc/comment may claim the TS profile pick is still
// the largest-single-face first-max, or that kookabus P03's
// direction is "the one remaining divergence/flip". Since the
// corpus-b2 silhouette fuse, the normal path is the fused CCW
// wire (silhouetteOuterWire); the first-max pick survives only
// in the fuse-failure fallback, plain first-max deliberately
// (Python max() parity), tie-break tolerance decided moot
// 2026-12-08 (docs-v4/orient-port.md Follow-ups;
// lib/pipeline/profile_tiebreak.test.ts pins both halves).
//
// §0 recon 2026-12-09, base a527af5 — whole-tree grep
// ("one remaining", "largest[- ]single|largest face|first-max",
// "Z 9.00|kookabus P03", "tie-break tolerance|profile-face
// pick"), every site classified:
//   STALE, fixed in M2: docs-v4/cli-port.md:221 + :256-284
//   (named), lib/pipeline/classify.ts:2342 fallback tail
//   (named), classify.ts:511 + :4087 (present-tense pick),
//   docs-v4/stages-port.md:270-281 + :492-495 (pick present
//   tense, tolerance as future cleanup),
//   docs-v4/orient-port.md:248 (§1 present tense, no
//   superseded pointer), docs-v4/classifier-port.md:192 +
//   :246-252 (same), lib/geometry/segments.ts polyArea doc,
//   and the in-memory-classify one-liners in
//   lib/pipeline/{manifest,multipart,stages}.ts.
//   REVIEWED, NOT STALE: cli-port.md:136 (past-tense history),
//   classify.ts:694/:2224-2249/:2323 (already fuse/fallback
//   correct), profile_tiebreak.test.ts header,
//   classify.test.ts:337, b10_profile_outline.test.ts header
//   (before/after in one header), loopccw header,
//   validation-section-4 comments, VALIDATION.md:789 +
//   sim_validate.ts:46 ("one remaining" unrelated), and the
//   stored bench/parity/test artifacts' flag texts (read-only
//   outputs, not claims about current code).
//
// Fix round 2026-12-09 (§5 NOT READY, completeness only): the
// §0 patterns missed "largest outer wire" (README.md:878) and
// the classifySolidPart doc one-liner (multipart.ts:316-317);
// orient.ts:20 + orient-port.md:23 were the same unscoped
// 1-ULP tie-break class, scoped rather than filed. Broader
// re-grep ("largest outer wire|profile pick|tie-break|1-ULP|
// Z 9.00|one remaining" + "largest[- ]single|largest face|
// first-max|profile-face|sampled-area pick", tracked tree,
// bench/parity/test artifacts excluded): every other hit is
// already pre-fuse/fallback-scoped, past-tense history, an
// unrelated tie-break (cut order, entry point, farthest
// point, orientation minutes), an unrelated 1-ULP quantity,
// or a stored artifact flag text. Battery §6 lists them.
//
// Run: bun test lib/pipeline/profile_doc_refresh.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const REPO = new URL("../../", import.meta.url).pathname;
// Whitespace-normalize and strip comment markers, so a phrase
// wrapped across comment lines ("profile-face\n * pick")
// asserts whole instead of passing vacuously.
const read = (rel: string): string =>
  readFileSync(join(REPO, rel), "utf8")
    .replace(/\s+/g, " ")
    .replace(/ (?:\/\/|\*) /g, " ");

describe("profile doc refresh: no stale pre-fuse claims", () => {
  test("cli-port.md records the post-fuse decision, not a remaining divergence", () => {
    const cli = read("docs-v4/cli-port.md");
    expect(cli).not.toContain("one remaining divergence");
    expect(cli).not.toContain("one remaining failure: P03");
    expect(cli).not.toContain("TS's from the Z 9.00");
    expect(cli).not.toContain("multipart parity is 4/5");
    expect(cli).toContain("profile_tiebreak.test.ts");
    expect(cli).toContain("silhouette fuse");
  });

  test("classify.ts fallback comment is fallback-only truth", () => {
    const classify = read("lib/pipeline/classify.ts");
    expect(classify).not.toContain("one remaining flip");
    expect(classify).toContain("fuse-failure fallback");
  });

  test("stages-port / orient-port / classifier-port mark the pick pre-fuse or decided", () => {
    const stages = read("docs-v4/stages-port.md");
    expect(stages).not.toContain("profile face is picked by largest");
    expect(stages).not.toContain("tolerance is a V4.9/V4.10 cleanup");
    expect(read("docs-v4/orient-port.md")).toContain("pre-fuse");
    const classifier = read("docs-v4/classifier-port.md");
    expect(classifier).not.toContain("robust fix is a tie-break tolerance");
    expect(classifier).toContain("pre-fuse");
  });

  test("sampled-area rationale comments scope the pick to the fallback", () => {
    expect(read("lib/geometry/segments.ts")).toContain("fuse-failure fallback");
    for (const rel of [
      "lib/pipeline/manifest.ts",
      "lib/pipeline/multipart.ts",
      "lib/pipeline/stages.ts",
    ]) {
      expect(read(rel)).toContain("pre-fuse");
    }
  });

  // Fix round (§5): read() whitespace-normalizes, so phrases
  // split across wrapped lines are assertable whole.
  test("README profile claim is the fused silhouette, not the largest outer wire", () => {
    const readme = read("README.md");
    expect(readme).not.toContain(
      "Profile: the largest outer wire among ALL planar Z faces",
    );
    expect(readme).toContain("fused silhouette");
    expect(readme).toContain("fuse-failure fallback");
  });

  test("multipart classifySolidPart doc scopes the 1-ULP pick flip", () => {
    expect(read("lib/pipeline/multipart.ts")).not.toContain(
      "would flip the profile-face pick at the 1-ULP level",
    );
  });

  test("orient rotation rationale scopes the 1-ULP tie-break to pre-fuse", () => {
    expect(read("lib/pipeline/orient.ts")).not.toContain(
      "the V4.4 profile tie-break is 1-ULP sensitive",
    );
    expect(read("docs-v4/orient-port.md")).not.toContain(
      "different FP composition; 1-ULP tie-break sensitivity",
    );
  });
});
