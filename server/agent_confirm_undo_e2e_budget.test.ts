// server/agent_confirm_undo_e2e_budget.test.ts —
// v428confirmundoflake: timeout-budget coherence + approval
// card identity + server-cascade guard pins for
// agent_confirm_undo_e2e.test.ts.
//
// Repro on base 505f3f26 (parent Dec 23 twice solo, worker
// twice solo, load ~3-5 on 4 cores): 4 pass / 2 fail every
// time. Leg 5 (undo with intervening manual edit) timed out
// at the 90s bun per-test limit and leg 6 then failed
// ECONNREFUSED. Instrumented run proved the chain:
//   1. waitApproval matched the FIRST guides card in the DOM,
//      which was leg 4's expired timeout-leg card (panel polls
//      every ~2s; the expired card lingers until the next
//      poll). The approve click hit that stale card, leg 5's
//      real request was never decided, and the MCP call
//      blocked on panel approval. Guides itself runs ~0.45s
//      on a fresh bench-container copy — not compute-bound.
//   2. Budgets were incoherent: confirm wait default 180s >
//      MCP probe request timeout 120s > bun per-test 90s, so
//      bun killed the test and its dangling processes —
//      including the web server — and leg 6 cascaded into
//      ECONNREFUSED instead of failing by name.
//
// Contract pinned here (M2 implements it in the e2e file):
//   - Named budgets with WAIT_APPROVAL_MS < CONFIRM_WAIT_MS <
//     PROBE_TIMEOUT_MS < TEST_TIMEOUT_MS; the probe is spawned
//     with --timeout-ms PROBE_TIMEOUT_MS and
//     CAMWISE_CONFIRM_TIMEOUT_MS defaulting to CONFIRM_WAIT_MS
//     (a leg may still override it, e.g. the timeout leg);
//     every leg's bun timeout is TEST_TIMEOUT_MS. No bare
//     90000/120000 timeout literals remain.
//   - waitApproval(tool, jobDir) matches the card for THIS
//     leg's job, never a stale card from a previous leg.
//     v431stalepinsweep re-pin: v429approvalcards humanized
//     cards (job NAME + argument values, never the full
//     path), so the matcher derives jobName from jobDir's
//     basename and matches tool + jobName in the card text.
//   - A beforeEach health-check restarts a dead server/panel
//     by name (agent_confirm_undo_e2e_server_restarted) so one
//     leg's death cannot cascade ECONNREFUSED into the next.
//   - No weakening: hostile legs and assertion surface stay
//     (forged binding/decision, never-tier, intervening edit;
//     no test.skip beyond the bench-fixture skipIf).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = readFileSync(
  join(import.meta.dir, "agent_confirm_undo_e2e.test.ts"), "utf-8",
);

function contains(needle: string): void {
  expect(SRC.includes(needle), `e2e source contains: ${needle}`)
    .toBe(true);
}

function budget(name: string): number {
  const m = SRC.match(
    new RegExp(`const ${name} = ([0-9][0-9_]*)`),
  );
  expect(m, `${name} named budget constant`).not.toBeNull();
  return Number(m![1].replaceAll("_", ""));
}

describe("confirm_undo e2e timeout budgets (v428confirmundoflake)", () => {
  test("budgets coherent: wait < confirm < probe < per-test", () => {
    const wait = budget("WAIT_APPROVAL_MS");
    const confirm = budget("CONFIRM_WAIT_MS");
    const probe = budget("PROBE_TIMEOUT_MS");
    const perTest = budget("TEST_TIMEOUT_MS");
    expect(wait).toBeLessThan(confirm);
    expect(confirm).toBeLessThan(probe);
    expect(probe).toBeLessThan(perTest);
    // Probe spawn actually uses the named budgets.
    contains('"--timeout-ms", String(PROBE_TIMEOUT_MS)');
    contains("CAMWISE_CONFIRM_TIMEOUT_MS: String(CONFIRM_WAIT_MS)");
    // Every leg (6) carries the named per-test budget; no bare
    // incoherent literals survive.
    expect(SRC.split("TEST_TIMEOUT_MS,").length - 1)
      .toBeGreaterThanOrEqual(6);
    expect(SRC.includes("90000"), "no bare 90000").toBe(false);
    expect(SRC.includes('"120000"'), "no bare 120000").toBe(false);
  });

  test("approval card matched by this leg's job name, not first card", () => {
    contains("async function waitApproval(tool: string, jobDir: string)");
    // v429approvalcards: cards show the job name, never the
    // full path — the matcher derives the basename from
    // jobDir and checks tool + jobName in the card text.
    contains('const jobName = jobDir.split("/").pop()!;');
    contains(
      "c.textContent.includes(tool) && c.textContent.includes(jobName)",
    );
    // The full-path matcher must not come back: cards no
    // longer carry the path, so it would never match.
    expect(
      SRC.includes("c.textContent.includes(jobDir)"),
      "no full-path card matcher",
    ).toBe(false);
    // Every leg that waits passes its own jobDir.
    expect(SRC.split('waitApproval("guides", jobDir)').length - 1)
      .toBeGreaterThanOrEqual(4);
  });

  test("dead server restarted by name before each leg (no cascade)", () => {
    contains("beforeEach");
    contains("ensureServerAlive");
    contains("agent_confirm_undo_e2e_server_restarted");
    contains("/api/health");
  });

  test("no assertion weakened, no skip added", () => {
    for (const name of [
      "confirmation_denied", "confirmation_forged",
      "confirmation_timeout", "approval_binding_mismatch",
      "approval_not_found", "approval_tool_never_allowed",
      "tool_never_allowed", "undo_intervening_edit",
      "undo_already_undone", "undo_not_found",
    ]) {
      expect(SRC.includes(name), name).toBe(true);
    }
    expect(SRC.includes("test.skip("), "no test.skip").toBe(false);
    expect(SRC.split("expect(").length - 1).toBeGreaterThanOrEqual(53);
  });
});
