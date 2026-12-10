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

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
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
beforeAll(() => {
  const bin = mkdtempSync(join(tmpdir(), "camwise-serve-probe-bin-"));
  writeFileSync(join(bin, "xdg-open"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(bin, "xdg-open"), 0o755);
  origPath = process.env.PATH;
  process.env.PATH = `${bin}:${origPath ?? ""}`;
});
afterAll(() => {
  process.env.PATH = origPath;
});

interface Plant {
  port: number;
  conns: () => number;
  alive: () => Promise<boolean>;
  close: () => Promise<void>;
}

function listen(srv: any): Promise<number> {
  return new Promise((res) =>
    srv.listen(0, "127.0.0.1", () => res(srv.address().port)),
  );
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

async function plant(
  kind: "hung" | "reset" | "foreign-home" | "foreign-service" | "same-home",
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
    const port = await listen(srv);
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
  const body =
    kind === "same-home"
      ? { ok: true, service: "mldxf-server", home: HOME }
      : kind === "foreign-home"
        ? { ok: true, service: "mldxf-server", home: FOREIGN_HOME }
        : { ok: true, service: "something-else", home: null };
  const srv = httpServer((_req, res) => {
    conns++;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  });
  const port = await listen(srv);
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
    const v = assessServePreflight(probe({ outcome: "timeout" }), 3000, HOME);
    expect(v.action).toBe("fail");
    if (v.action !== "fail") throw new Error("unreachable");
    expect(v.message).toContain("3000");
    expect(v.message).toContain("hung occupant");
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
      expect(elapsed).toBeLessThan(6_000);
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
