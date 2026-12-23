// check-layer-imports.ts — the import lint for lib/.
//
// Enforces the layer direction of V4_SCOPE.md §3, in the
// build (bun run lint:layers), so the co-design holds as the
// ports land:
//
//   kernel(0) < geometry(1) < model(2) < design(3) <
//   pipeline(4) < execution(5) < app(6); view/ is a side
//   consumer. design/ (V5.2) sits above model/ (named
//   errors) and below pipeline/: a design program produces
//   a STEP job source, pipeline/ consumes STEPs — design/
//   never imports pipeline/.
//
// Rules:
//   R1 direction — a module may import only its own layer or
//     a lower one. view/ may import execution/ and model/
//     only. lib/index.ts (the root) may import every layer.
//   R2 entry-point — a cross-layer import must target the
//     other layer's index.ts, never a deep file; and a module
//     must not import its own layer's index.ts (a barrel
//     cycle). Same-layer deep imports are fine.
//   R3 no legacy — nothing in lib/ imports server/ (the server
//     is a consumer of the library, never a dependency of it).
//     The ts/ side of this rule died at the V4.14 cutover, when
//     the ts/ shims were deleted and the view entry moved into
//     lib/view/.
//   R4 kernel-only occt — only kernel/ imports occt-wasm;
//      only design/ imports brepjs (single occt-wasm
//      instance: design/ registers brepjs over kernel/'s
//      kernel, never a second WASM kernel).
//
// Test files (*.test.ts) are exempt from R1/R2 (they import
// whatever they test). They are still subject to R3/R4.
//
// Pure core: checkImports(files) takes {path, content} pairs
// and returns the violations, so the rules are unit-testable
// without touching the disk (scripts/check-layer-imports.test.ts).

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

export interface SourceFile {
  path: string;
  content: string;
}

export interface Violation {
  file: string;
  line: number;
  rule: string;
  message: string;
}

/** Layer order, low to high. */
export const LAYER_ORDER = ["kernel", "geometry", "model", "design", "pipeline", "execution", "app"] as const;
export type LayerName = (typeof LAYER_ORDER)[number];
const LAYER_LEVEL: Record<string, number> = Object.fromEntries(LAYER_ORDER.map((name, i) => [name, i]));

/** The layers view/ may import. */
const VIEW_ALLOWED = new Set(["execution", "model"]);

// Matches both `import ... from "..."` (and side-effect `import
// "..."`) and `export ... from "..."` — a re-export is an import
// for layer purposes: lib/index.ts re-exports every layer.
const IMPORT_RE = /(?:^|\n)\s*(?:import\s+(?:type\s+)?(?:[^'";]+?\s+from\s+)?|export\s+(?:[^'";]+?\s+from\s+)?)['"]([^'"]+)['"]/g;
const DYNAMIC_IMPORT_RE = /import\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

/** The layer a lib/ path belongs to: its first segment, or
 * "root" for lib/index.ts, or null outside lib/. */
function layerOf(libRelativePath: string): string | null {
  const parts = libRelativePath.split("/");
  if (parts.length === 1 && parts[0] === "index.ts") return "root";
  return parts[0] ?? null;
}

function resolveRelative(fromFile: string, spec: string): string | null {
  if (!spec.startsWith(".")) return null;
  const fromDir = fromFile.split("/").slice(0, -1).join("/");
  const segments = (fromDir ? fromDir + "/" : "") + spec;
  const out: string[] = [];
  for (const part of segments.split("/")) {
    if (part === "." || part === "") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}

function lineOf(content: string, index: number): number {
  return content.slice(0, index).split("\n").length;
}

export function checkImports(files: SourceFile[]): Violation[] {
  const violations: Violation[] = [];
  for (const file of files) {
    const libPath = file.path;
    // layerOf takes the path relative to lib/ ("model/job.ts"),
    // not the "lib/"-prefixed path the walker reports.
    const libRel = libPath.startsWith("lib/") ? libPath.slice("lib/".length) : libPath;
    const layer = layerOf(libRel);
    if (layer === null) continue;
    const isTest = libRel.endsWith(".test.ts");
    const specs: { spec: string; line: number }[] = [];
    for (const re of [IMPORT_RE, DYNAMIC_IMPORT_RE]) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(file.content)) !== null) {
        specs.push({ spec: m[1]!, line: lineOf(file.content, m.index) });
      }
    }
    for (const { spec, line } of specs) {
      // R4: only kernel/ imports occt-wasm; only design/
      // imports brepjs.
      if (spec === "occt-wasm") {
        if (layer !== "kernel") {
          violations.push({ file: libPath, line, rule: "R4", message: `only kernel/ may import occt-wasm (found in ${layer})` });
        }
        continue;
      }
      if (spec === "brepjs" || spec.startsWith("brepjs/")) {
        if (layer !== "design") {
          violations.push({ file: libPath, line, rule: "R4", message: `only design/ may import brepjs (found in ${layer})` });
        }
        continue;
      }
      const resolved = resolveRelative(libPath, spec);
      if (resolved === null) continue; // bare import (node:, bun:, etc.)
      // R3: no lib/ -> server/ imports.
      if (resolved.startsWith("server/") || resolved === "server") {
        violations.push({ file: libPath, line, rule: "R3", message: `lib/ must not import ${spec} (the server consumes the library, never the reverse)` });
        continue;
      }
      if (!resolved.startsWith("lib/")) continue; // outside the library
      const targetLib = resolved.slice("lib/".length);
      const targetLayer = layerOf(targetLib);
      if (targetLayer === null) continue;
      if (isTest) continue; // tests are exempt from R1/R2
      if (layer === "root") {
        // The root may import every layer, but only via index.ts.
        if (!targetLib.endsWith("/index.ts")) {
          violations.push({ file: libPath, line, rule: "R2", message: `lib/index.ts must import ${targetLayer}/ via its index.ts, not ${spec}` });
        }
        continue;
      }
      if (layer === "view") {
        if (targetLayer === "view" && targetLib.endsWith("/index.ts")) {
          violations.push({ file: libPath, line, rule: "R2", message: `view/ must not import its own index.ts (barrel cycle)` });
        } else if (targetLayer !== "view" && !VIEW_ALLOWED.has(targetLayer)) {
          violations.push({ file: libPath, line, rule: "R1", message: `view/ may import execution/ and model/ only, not ${targetLayer}/` });
        } else if (targetLayer !== "view" && !targetLib.endsWith("/index.ts")) {
          violations.push({ file: libPath, line, rule: "R2", message: `view/ must import ${targetLayer}/ via its index.ts, not ${spec}` });
        }
        continue;
      }
      if (targetLayer === layer) {
        // Same layer: deep imports fine, but never the own index.
        if (targetLib.endsWith("/index.ts")) {
          violations.push({ file: libPath, line, rule: "R2", message: `${layer}/ must not import its own index.ts (barrel cycle)` });
        }
        continue;
      }
      // Cross-layer.
      if (!(targetLayer in LAYER_LEVEL) || LAYER_LEVEL[targetLayer]! > LAYER_LEVEL[layer]!) {
        violations.push({ file: libPath, line, rule: "R1", message: `${layer}/ must not import ${targetLayer}/ (layers flow upward only: kernel < geometry < model < design < pipeline < execution < app)` });
        continue;
      }
      if (!targetLib.endsWith("/index.ts")) {
        violations.push({ file: libPath, line, rule: "R2", message: `${layer}/ must import ${targetLayer}/ via its index.ts, not ${spec}` });
      }
    }
  }
  return violations;
}

function walkTs(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    const st = statSync(p);
    if (st.isDirectory()) out.push(...walkTs(p));
    else if (entry.endsWith(".ts")) out.push(p);
  }
  return out;
}

function main(): number {
  const libDir = resolve(import.meta.dir, "../lib");
  const files: SourceFile[] = walkTs(libDir).map((abs) => ({
    path: "lib/" + relative(libDir, abs).split("/").join("/"),
    content: readFileSync(abs, "utf-8"),
  }));
  const violations = checkImports(files);
  if (violations.length === 0) {
    console.log(`layer imports OK: ${files.length} files, 0 violations`);
    return 0;
  }
  for (const v of violations) {
    console.log(`${v.file}:${v.line}: [${v.rule}] ${v.message}`);
  }
  console.log(`${violations.length} layer-import violation(s) in ${files.length} files`);
  return 1;
}

if (import.meta.main) {
  process.exit(main());
}
