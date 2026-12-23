// Tests for the layer-import lint (scripts/check-layer-imports.ts).
// The rules are pure functions over {path, content} pairs, so the
// tests feed synthetic files — no disk, no fixtures.

import { describe, expect, test } from "bun:test";
import { checkImports } from "./check-layer-imports.ts";

const file = (path: string, content: string) => ({ path, content });

describe("R1 direction", () => {
  test("lower-layer import via index is clean", () => {
    const v = checkImports([file("lib/model/job.ts", `import type { Kernel } from "../kernel/index.ts";`)]);
    expect(v).toEqual([]);
  });
  test("own-layer deep import is clean", () => {
    const v = checkImports([file("lib/model/job.ts", `import type { Machine } from "./config.ts";`)]);
    expect(v).toEqual([]);
  });
  test("upward import is a violation", () => {
    const v = checkImports([file("lib/geometry/loops.ts", `import { classify } from "../pipeline/index.ts";`)]);
    expect(v.length).toBe(1);
    expect(v[0]!.rule).toBe("R1");
  });
  test("view may import model and execution, nothing higher", () => {
    const ok = checkImports([
      file("lib/view/index.ts", `import type { Job } from "../model/index.ts";\nimport type { ComputeBackend } from "../execution/index.ts";`),
    ]);
    expect(ok).toEqual([]);
    const bad = checkImports([file("lib/view/index.ts", `import { classify } from "../pipeline/index.ts";`)]);
    expect(bad.length).toBe(1);
    expect(bad[0]!.rule).toBe("R1");
  });
});

describe("R2 entry-point", () => {
  test("cross-layer deep import is a violation", () => {
    const v = checkImports([file("lib/model/job.ts", `import type { Kernel } from "../kernel/kernel.ts";`)]);
    expect(v.length).toBe(1);
    expect(v[0]!.rule).toBe("R2");
  });
  test("own-layer index import is a barrel cycle", () => {
    const v = checkImports([file("lib/model/job.ts", `import { Job } from "./index.ts";`)]);
    expect(v.length).toBe(1);
    expect(v[0]!.rule).toBe("R2");
  });
  test("lib/index.ts may import every layer's index, nothing deep", () => {
    const ok = checkImports([file("lib/index.ts", `export * from "./kernel/index.ts";\nexport * from "./app/index.ts";`)]);
    expect(ok).toEqual([]);
    const bad = checkImports([file("lib/index.ts", `export * from "./kernel/kernel.ts";`)]);
    expect(bad.length).toBe(1);
    expect(bad[0]!.rule).toBe("R2");
  });
});

describe("R3 no legacy", () => {
  test("lib importing server/ is a violation", () => {
    const v = checkImports([file("lib/app/server.ts", `import { serve } from "../../server/server.ts";`)]);
    expect(v.length).toBe(1);
    expect(v[0]!.rule).toBe("R3");
  });
});

describe("R4 kernel-only occt", () => {
  test("kernel may import occt-wasm", () => {
    const v = checkImports([file("lib/kernel/kernel.ts", `import { OcctKernel } from "occt-wasm";`)]);
    expect(v).toEqual([]);
  });
  test("geometry may not import occt-wasm", () => {
    const v = checkImports([file("lib/geometry/loops.ts", `import { OcctKernel } from "occt-wasm";`)]);
    expect(v.length).toBe(1);
    expect(v[0]!.rule).toBe("R4");
  });
  test("design may import brepjs, app may not (single-kernel boundary)", () => {
    const ok = checkImports([
      file("lib/design/run_program.ts", `import { box } from "brepjs";`),
      file("lib/design/programs/part.brep.ts", `import { box } from "brepjs";`),
    ]);
    expect(ok).toEqual([]);
    const bad = checkImports([file("lib/app/mcp.ts", `import { box } from "brepjs/quick";`)]);
    expect(bad.length).toBe(1);
    expect(bad[0]!.rule).toBe("R4");
  });
  test("design sits above model, below pipeline", () => {
    const ok = checkImports([
      file("lib/design/run_program.ts", `import { CamwiseError } from "../model/index.ts";`),
    ]);
    expect(ok).toEqual([]);
    const bad = checkImports([
      file("lib/design/run_program.ts", `import { classify } from "../pipeline/index.ts";`),
    ]);
    expect(bad.length).toBe(1);
    expect(bad[0]!.rule).toBe("R1");
  });
});

describe("tests are exempt from R1/R2", () => {
  test("a test file may import upward and deep", () => {
    const v = checkImports([
      file("lib/model/job.test.ts", `import { classify } from "../pipeline/stages.ts";\nimport { Job } from "./job.ts";`),
    ]);
    expect(v).toEqual([]);
  });
});
