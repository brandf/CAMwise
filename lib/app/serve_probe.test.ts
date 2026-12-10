// lib/app/serve_probe.test.ts — cmdServe hung-port diagnosis
// pins (v426servehungport).
//
// §0 census on base 97b5dc2 (real `bun camwise.ts serve` vs
// alt-port plants): hung occupant 11.4 s generic server_failed
// (healthOk binary timeout read as free port, child spawned
// into it, died EADDRINUSE); resetting occupant 6.3 s generic;
// answering foreign-service 6.9 s generic; answering
// foreign-home camwise server silently ADOPTED (exit 0,
// reused — healthOk checked service only, never home);
// answering same-home reused in 0.3 s; free port healthy ~1 s.
// verify-v25 test 1 got the classified guard in
// v426v25hungoccupant; cmdServe for real users did not.
//
// Pins: preflight probe is classified (only ECONNREFUSED
// proves free); hung / resetting / foreign occupants fail fast
// named, never spawned into, never adopted, never killed
// (plant alive after, exactly one probe connection);
// same-home answering server still reuses.
//
// v426serveracedhome residuals (census on base 1ac02ec, real
// CLI, alt ports): a same-home server racing in after
// preflight killed the child EADDRINUSE and the generic
// child-error message stood (rerun reuses it); a same-home
// server answering /api/health slower than the 2 s probe
// budget (2500 ms plant) read hung and failed named in
// 2218 ms, 1 conn, alive; an answering camwise server with
// missing home failed named different-home (unknown), empty
// home likewise (blank), 1 conn, alive. Decided: raced-in
// proven same-home reuses exactly like preflight reuse (the
// child is already dead; the answering server is proven
// same-home by the same probe); preflight / child-exit probe
// budget 2 s -> 5 s so a slow same-home server (<=5 s health)
// reuses and a truly hung occupant still fails named in 5 s
// with one probe connection, the hung message naming the
// slow-server rerun remedy; missing/empty home named
// unverifiable (no home reported), never adopted. Raced
// hung/reset/foreign occupants stay named, plant alive.
// Never adopt foreign, never kill by port.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createServer as httpServer } from "node:http";
import { connect, createServer as netServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cmdServe, type CmdCtx } from "./commands.ts";
import {
  assessServePreflight,
  probeServeHealth,
  type ServeHealthProbe,
} from "./serve_probe.ts";

const HOME = mkdtempSync(join(tmpdir(), "camwise-serve-probe-home-"));
const FOREIGN_HOME = "/someone/elses/home";
const ctx: CmdCtx = { json: false, configPath: null, home: HOME };

// cmdServe reuse path opens a browser best-effort; shim
// xdg-open to a no-op so tests never launch one.
let origPath: string | undefined;
let origHome: string | undefined;
beforeAll(() => {
  const bin = mkdtempSync(join(tmpdir(), "camwise-serve-probe-bin-"));
  writeFileSync(join(bin, "xdg-open"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(bin, "xdg-open"), 0o755);
  origPath = process.env.PATH;
  process.env.PATH = `${bin}:${origPath ?? ""}`;
  // Raced tests spawn cmdServe's real Bun child; point its
  // home at the test home, never the developer's real home.
  origHome = process.env.MLDXF_HOME;
  process.env.MLDXF_HOME = HOME;
});
afterAll(() => {
  process.env.PATH = origPath;
  if (origHome === undefined) delete process.env.MLDXF_HOME;
  else process.env.MLDXF_HOME = origHome;
});

interface Plant {
  port: number;
  conns: () => number;
  alive: () => Promise<boolean>;
  close: () => Promise<void>;
}

function listenOn(srv: any, port: number): Promise<number> {
  return new Promise((res, rej) => {
    srv.once("error", rej);
    srv.listen(port, "127.0.0.1", () => res(srv.address().port));
  });
}

function listen(srv: any): Promise<number> {
  return listenOn(srv, 0);
}

function tcpAlive(port: number): Promise<boolean> {
  return new Promise((res) => {
    const s = connect(port, "127.0.0.1");
    s.on("connect", () => {
      s.destroy();
      res(true);
    });
    s.on("error", () => res(false));
    setTimeout(() => {
      s.destroy();
      res(false);
    }, 1500);
  });
}

type PlantKind =
  | "hung"
  | "reset"
  | "foreign-home"
  | "foreign-service"
  | "same-home"
  | "missing-home"
  | "empty-home"
  | "slow-same-home";

async function plant(
  kind: PlantKind,
  opts: { port?: number; delayMs?: number } = {},
): Promise<Plant> {
  let conns = 0;
  if (kind === "hung" || kind === "reset") {
    const socks = new Set<any>();
    const srv = netServer((s) => {
      conns++;
      socks.add(s);
      s.on("close", () => socks.delete(s));
      s.on("error", () => {});
      if (kind === "reset") {
        if (s.resetAndDestroy) s.resetAndDestroy();
        else s.destroy();
      }
      // hung: accept, never answer
    });
    const port = await listenOn(srv, opts.port ?? 0);
    return {
      port,
      conns: () => conns,
      alive: () => tcpAlive(port),
      close: async () => {
        for (const s of socks) s.destroy();
        await new Promise<void>((r) => srv.close(() => r()));
      },
    };
  }
  const body: Record<string, unknown> =
    kind === "same-home" || kind === "slow-same-home"
      ? { ok: true, service: "mldxf-server", home: HOME }
      : kind === "foreign-home"
        ? { ok: true, service: "mldxf-server", home: FOREIGN_HOME }
        : kind === "missing-home"
          ? { ok: true, service: "mldxf-server" }
          : kind === "empty-home"
            ? { ok: true, service: "mldxf-server", home: "" }
            : { ok: true, service: "something-else", home: null };
  const srv = httpServer((_req, res) => {
    conns++;
    const send = () => {
      if (res.destroyed) return;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (opts.delayMs) setTimeout(send, opts.delayMs);
    else send();
  });
  const port = await listenOn(srv, opts.port ?? 0);
  return {
    port,
    conns: () => conns,
    alive: () => tcpAlive(port),
    close: async () => {
      srv.closeAllConnections?.();
      await new Promise<void>((r) => srv.close(() => r()));
    },
  };
}

async function freePort(): Promise<number> {
  const srv = netServer();
  const port = await listen(srv);
  await new Promise<void>((r) => srv.close(() => r()));
  return port;
}

/** Direct child pids of this process via /proc (Linux; empty
 * elsewhere, where racedCmdServe falls back to a delay). */
function childPids(): number[] {
  const out: number[] = [];
  let names: string[];
  try {
    names = readdirSync("/proc");
  } catch {
    return out;
  }
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const stat = readFileSync(join("/proc", name, "stat"), "utf-8");
      const m = stat.match(/\)\s+\S+\s+(\d+)/);
      if (m && Number(m[1]) === process.pid) out.push(Number(name));
    } catch {
      // Vanished mid-scan.
    }
  }
  return out;
}

interface RacedRun {
  result: any;
  err: any;
  plant: Plant;
  elapsedMs: number;
}

/** cmdServe on a free port with a plant racing in after
 * preflight refused: the plant binds the moment cmdServe's
 * own Bun child appears (spawn happens only after the
 * preflight probe refused; the view-bundle build is
 * in-process and spawns nothing), before that child binds.
 * If the child wins the bind anyway (plant listen fails),
 * stop OUR child group, let cmdServe settle, and retry on a
 * fresh port — the hostile plant is never killed. */
async function racedCmdServe(kind: PlantKind): Promise<RacedRun> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const port = await freePort();
    const baseline = new Set(childPids());
    const t0 = Date.now();
    let settled = false;
    const run = cmdServe(ctx, { port }).then(
      (result) => {
        settled = true;
        return { result, err: null as any };
      },
      (err) => {
        settled = true;
        return { result: null as any, err };
      },
    );
    let childPid: number | null = null;
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline && !settled) {
      const fresh = childPids().filter((p) => !baseline.has(p));
      if (fresh.length > 0) {
        childPid = fresh[0]!;
        break;
      }
      await new Promise((r) => setTimeout(r, 5));
    }
    if (settled) throw new Error("cmdServe settled before spawning a child");
    if (childPid === null) {
      // No /proc child visibility: preflight in-process is
      // fast and the child bind is not; a short delay still
      // lands the plant after preflight.
      await new Promise((r) => setTimeout(r, 150));
    }
    let p: Plant;
    try {
      p = await plant(kind, { port });
    } catch {
      // Our child bound first. Stop our own child group so
      // cmdServe settles, then retry the race.
      if (childPid !== null) {
        try {
          process.kill(-childPid, "SIGTERM");
        } catch {
          try {
            process.kill(childPid, "SIGTERM");
          } catch {
            // Already gone.
          }
        }
      }
      await run;
      continue;
    }
    const { result, err } = await run;
    return { result, err, plant: p, elapsedMs: Date.now() - t0 };
  }
  throw new Error("raced plant never won the bind in 3 attempts");
}

function probe(over: Partial<ServeHealthProbe> = {}): ServeHealthProbe {
  return {
    outcome: "refused",
    errorCode: null,
    status: null,
    service: null,
    home: null,
    timeoutMs: 2000,
    ...over,
  };
}

describe("assessServePreflight (pure decision)", () => {
  test("refused (port free) spawns", () => {
    expect(assessServePreflight(probe(), 3000, HOME).action).toBe("spawn");
  });

  test("answered same-home camwise server reuses", () => {
    expect(
      assessServePreflight(
        probe({
          outcome: "answered",
          status: 200,
          service: "mldxf-server",
          home: HOME,
        }),
        3000,
        HOME,
      ).action,
    ).toBe("reuse");
  });

  test("timeout (hung occupant) fails named, never adopt/kill", () => {
    const v = assessServePreflight(
      probe({ outcome: "timeout", timeoutMs: 5000 }),
      3000,
      HOME,
    );
    expect(v.action).toBe("fail");
    if (v.action !== "fail") throw new Error("unreachable");
    expect(v.message).toContain("3000");
    expect(v.message).toContain("hung occupant");
    expect(v.message).toContain("within 5 s");
    // A slow same-home server reads hung too: name the remedy.
    expect(v.message).toContain("answering slowly");
    expect(v.message).toContain("rerun");
    expect(v.message).toContain("refusing to adopt");
    expect(v.message).toContain("not killing");
  });

  test("answered camwise with no home fails unverifiable, not different-home", () => {
    const v = assessServePreflight(
      probe({
        outcome: "answered",
        status: 200,
        service: "mldxf-server",
        home: null,
      }),
      3000,
      HOME,
    );
    expect(v.action).toBe("fail");
    if (v.action !== "fail") throw new Error("unreachable");
    expect(v.message).toContain("no home");
    expect(v.message).toContain("cannot be verified");
    expect(v.message).toContain(HOME);
    expect(v.message).not.toContain("different home");
    expect(v.message).toContain("refusing to adopt");
    expect(v.message).toContain("not killing");
  });

  test("probe error (resetting occupant) fails named with the code", () => {
    const v = assessServePreflight(
      probe({ outcome: "error", errorCode: "ECONNRESET" }),
      3000,
      HOME,
    );
    expect(v.action).toBe("fail");
    if (v.action !== "fail") throw new Error("unreachable");
    expect(v.message).toContain("ECONNRESET");
    expect(v.message).toContain("refusing to adopt");
    expect(v.message).toContain("not killing");
  });

  test("answered foreign-home camwise server fails named, both homes", () => {
    const v = assessServePreflight(
      probe({
        outcome: "answered",
        status: 200,
        service: "mldxf-server",
        home: FOREIGN_HOME,
      }),
      3000,
      HOME,
    );
    expect(v.action).toBe("fail");
    if (v.action !== "fail") throw new Error("unreachable");
    expect(v.message).toContain(FOREIGN_HOME);
    expect(v.message).toContain(HOME);
    expect(v.message).toContain("refusing to adopt");
    expect(v.message).toContain("not killing");
  });

  test("answered foreign service fails named", () => {
    const v = assessServePreflight(
      probe({
        outcome: "answered",
        status: 200,
        service: "something-else",
        home: null,
      }),
      3000,
      HOME,
    );
    expect(v.action).toBe("fail");
    if (v.action !== "fail") throw new Error("unreachable");
    expect(v.message).toContain("something-else");
    expect(v.message).toContain("not killing");
  });
});

describe("probeServeHealth classification (real alt-port plants)", () => {
  test("free port is refused; hung times out; reset errors; answering parses", async () => {
    expect((await probeServeHealth(`http://127.0.0.1:${await freePort()}`)).outcome).toBe(
      "refused",
    );
    const hung = await plant("hung");
    try {
      const p = await probeServeHealth(`http://127.0.0.1:${hung.port}`, 300);
      expect(p.outcome).toBe("timeout");
    } finally {
      await hung.close();
    }
    const reset = await plant("reset");
    try {
      const p = await probeServeHealth(`http://127.0.0.1:${reset.port}`, 2000);
      expect(p.outcome).toBe("error");
      expect(p.errorCode).toBe("ECONNRESET");
    } finally {
      await reset.close();
    }
    const same = await plant("same-home");
    try {
      const p = await probeServeHealth(`http://127.0.0.1:${same.port}`);
      expect(p.outcome).toBe("answered");
      expect(p.service).toBe("mldxf-server");
      expect(p.home).toBe(HOME);
    } finally {
      await same.close();
    }
  }, 15_000);
});

describe("cmdServe against occupants (hostile: plant alive after)", () => {
  test("hung occupant: fails fast named, one probe conn, plant alive", async () => {
    const p = await plant("hung");
    try {
      const t0 = Date.now();
      let err: any = null;
      try {
        await cmdServe(ctx, { port: p.port });
      } catch (e) {
        err = e;
      }
      const elapsed = Date.now() - t0;
      expect(err).not.toBeNull();
      expect(err.errorName).toBe("server_failed");
      expect(err.message).toContain("hung occupant");
      expect(err.message).toContain(String(p.port));
      expect(err.message).toContain("not killing");
      // 5 s probe budget (slow-server headroom), still one conn.
      expect(elapsed).toBeLessThan(9_000);
      expect(p.conns()).toBe(1);
      expect(await p.alive()).toBe(true);
    } finally {
      await p.close();
    }
  }, 30_000);

  test("resetting occupant: fails fast named ECONNRESET, plant alive", async () => {
    const p = await plant("reset");
    try {
      const t0 = Date.now();
      let err: any = null;
      try {
        await cmdServe(ctx, { port: p.port });
      } catch (e) {
        err = e;
      }
      expect(Date.now() - t0).toBeLessThan(6_000);
      expect(err).not.toBeNull();
      expect(err.errorName).toBe("server_failed");
      expect(err.message).toContain("ECONNRESET");
      expect(err.message).toContain("not killing");
      expect(p.conns()).toBe(1);
      expect(await p.alive()).toBe(true);
    } finally {
      await p.close();
    }
  }, 30_000);

  test("foreign-home server: refused named, never adopted, plant alive", async () => {
    const p = await plant("foreign-home");
    try {
      let err: any = null;
      let result: any = null;
      try {
        result = await cmdServe(ctx, { port: p.port });
      } catch (e) {
        err = e;
      }
      expect(result).toBeNull();
      expect(err).not.toBeNull();
      expect(err.errorName).toBe("server_failed");
      expect(err.message).toContain(FOREIGN_HOME);
      expect(err.message).toContain("refusing to adopt");
      expect(err.message).toContain("not killing");
      expect(p.conns()).toBe(1);
      expect(await p.alive()).toBe(true);
    } finally {
      await p.close();
    }
  }, 30_000);

  test("foreign-service occupant: fails named, plant alive", async () => {
    const p = await plant("foreign-service");
    try {
      let err: any = null;
      try {
        await cmdServe(ctx, { port: p.port });
      } catch (e) {
        err = e;
      }
      expect(err).not.toBeNull();
      expect(err.message).toContain("something-else");
      expect(err.message).toContain("not killing");
      expect(p.conns()).toBe(1);
      expect(await p.alive()).toBe(true);
    } finally {
      await p.close();
    }
  }, 30_000);

  test("slow same-home server (2.5 s health): reuses within the 5 s budget", async () => {
    const p = await plant("slow-same-home", { delayMs: 2500 });
    try {
      const t0 = Date.now();
      const result = await cmdServe(ctx, { port: p.port });
      expect(Date.now() - t0).toBeLessThan(9_000);
      expect(result.payload).toEqual({
        server: `http://127.0.0.1:${p.port}`,
        reused: true,
      });
      expect(p.conns()).toBe(1);
      expect(await p.alive()).toBe(true);
    } finally {
      await p.close();
    }
  }, 30_000);

  test("very slow same-home server (6 s health): named hung with rerun remedy, plant alive", async () => {
    const p = await plant("slow-same-home", { delayMs: 6000 });
    try {
      const t0 = Date.now();
      let err: any = null;
      try {
        await cmdServe(ctx, { port: p.port });
      } catch (e) {
        err = e;
      }
      expect(Date.now() - t0).toBeLessThan(9_000);
      expect(err).not.toBeNull();
      expect(err.errorName).toBe("server_failed");
      expect(err.message).toContain("hung occupant");
      expect(err.message).toContain("answering slowly");
      expect(err.message).toContain("rerun");
      expect(err.message).toContain("not killing");
      expect(p.conns()).toBe(1);
      expect(await p.alive()).toBe(true);
    } finally {
      await p.close();
    }
  }, 30_000);

  test("missing-home server: refused unverifiable, never adopted, plant alive", async () => {
    const p = await plant("missing-home");
    try {
      let err: any = null;
      let result: any = null;
      try {
        result = await cmdServe(ctx, { port: p.port });
      } catch (e) {
        err = e;
      }
      expect(result).toBeNull();
      expect(err).not.toBeNull();
      expect(err.errorName).toBe("server_failed");
      expect(err.message).toContain("no home");
      expect(err.message).toContain("cannot be verified");
      expect(err.message).toContain(HOME);
      expect(err.message).not.toContain("different home");
      expect(err.message).toContain("refusing to adopt");
      expect(err.message).toContain("not killing");
      expect(p.conns()).toBe(1);
      expect(await p.alive()).toBe(true);
    } finally {
      await p.close();
    }
  }, 30_000);

  test("empty-home server: refused unverifiable, never adopted, plant alive", async () => {
    const p = await plant("empty-home");
    try {
      let err: any = null;
      let result: any = null;
      try {
        result = await cmdServe(ctx, { port: p.port });
      } catch (e) {
        err = e;
      }
      expect(result).toBeNull();
      expect(err).not.toBeNull();
      expect(err.message).toContain("no home");
      expect(err.message).toContain("cannot be verified");
      expect(err.message).not.toContain("different home");
      expect(err.message).toContain("not killing");
      expect(p.conns()).toBe(1);
      expect(await p.alive()).toBe(true);
    } finally {
      await p.close();
    }
  }, 30_000);

  test("raced-in same-home server: reuses it, plant alive", async () => {
    const run = await racedCmdServe("same-home");
    try {
      expect(run.err).toBeNull();
      expect(run.result.payload).toEqual({
        server: `http://127.0.0.1:${run.plant.port}`,
        reused: true,
      });
      expect(run.result.exitCode ?? 0).toBe(0);
      expect(run.plant.conns()).toBeGreaterThanOrEqual(1);
      expect(await run.plant.alive()).toBe(true);
    } finally {
      await run.plant.close();
    }
  }, 60_000);

  test("raced-in hung occupant: fails named, plant alive", async () => {
    const run = await racedCmdServe("hung");
    try {
      expect(run.result).toBeNull();
      expect(run.err).not.toBeNull();
      expect(run.err.errorName).toBe("server_failed");
      expect(run.err.message).toContain("hung occupant");
      expect(run.err.message).toContain("not killing");
      expect(run.elapsedMs).toBeLessThan(20_000);
      expect(run.plant.conns()).toBeGreaterThanOrEqual(1);
      expect(await run.plant.alive()).toBe(true);
    } finally {
      await run.plant.close();
    }
  }, 60_000);

  test("raced-in resetting occupant: fails named ECONNRESET, plant alive", async () => {
    const run = await racedCmdServe("reset");
    try {
      expect(run.result).toBeNull();
      expect(run.err).not.toBeNull();
      expect(run.err.errorName).toBe("server_failed");
      expect(run.err.message).toContain("ECONNRESET");
      expect(run.err.message).toContain("not killing");
      expect(run.plant.conns()).toBeGreaterThanOrEqual(1);
      expect(await run.plant.alive()).toBe(true);
    } finally {
      await run.plant.close();
    }
  }, 60_000);

  test("raced-in foreign-home server: refused named, never adopted, plant alive", async () => {
    const run = await racedCmdServe("foreign-home");
    try {
      expect(run.result).toBeNull();
      expect(run.err).not.toBeNull();
      expect(run.err.errorName).toBe("server_failed");
      expect(run.err.message).toContain(FOREIGN_HOME);
      expect(run.err.message).toContain("refusing to adopt");
      expect(run.err.message).toContain("not killing");
      expect(run.plant.conns()).toBeGreaterThanOrEqual(1);
      expect(await run.plant.alive()).toBe(true);
    } finally {
      await run.plant.close();
    }
  }, 60_000);

  test("same-home server: health-reuse unchanged", async () => {
    const p = await plant("same-home");
    try {
      const result = await cmdServe(ctx, { port: p.port });
      expect(result.payload).toEqual({
        server: `http://127.0.0.1:${p.port}`,
        reused: true,
      });
      expect(await p.alive()).toBe(true);
    } finally {
      await p.close();
    }
  }, 30_000);
});
