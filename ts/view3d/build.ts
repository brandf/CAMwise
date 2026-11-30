#!/usr/bin/env bun
// V3.3 build step — the project's first one (V3_SCOPE.md §4.5).
//
// Bundles the 3D view entry (ts/view3d/entry.ts, three.js included)
// into server/public/vendor/view3d.js. The bundle is a BUILD
// ARTIFACT, not checked in (see .gitignore); `mldxf serve` /
// `start.bat` build it when it is missing or stale, and the server
// ensures it at startup too, so the double-click flow still works
// with nothing extra to run. The server stays dependency-free at
// runtime: it serves the bundle as a static file, exactly as it
// serves the rest of server/public/.
//
//   bun ts/view3d/build.ts [--json]
//   -> {ok, built, bundle, reason} — built=false means up to date.
//   bun ts/view3d/build.ts --force   — rebuild even when up to date.
//
// V4.10 slice E: the build lives in the library now
// (lib/app/view_build.ts ensureView3dBundle, called in-process by the
// server and the CLI). This script is a thin wrapper around it, so
// `bun ts/view3d/build.ts` keeps working with the same output and
// the same exit codes (1 three_missing / build_failed, 2
// internal_error).
import { join } from "node:path";
import { ensureView3dBundle } from "../../lib/app/view_build.ts";

const ROOT = join(import.meta.dir, "..", "..");
const BUNDLE = join(ROOT, "server", "public", "vendor", "view3d.js");

const args = process.argv.slice(2);
const asJson = args.includes("--json");
const force = args.includes("--force");

function emit(obj: Record<string, unknown>): void {
  if (asJson) console.log(JSON.stringify(obj));
  else if (obj.ok) {
    console.log(
      obj.built
        ? `view3d bundle built: ${obj.bundle} (${obj.reason})`
        : `view3d bundle up to date: ${obj.bundle}`,
    );
  } else {
    console.error(`view3d build failed: ${obj.error}: ${obj.message}`);
  }
}

async function main(): Promise<void> {
  const result = await ensureView3dBundle({ force });
  if (!result.ok) {
    emit({
      ok: false, built: false, bundle: result.bundle,
      error: result.error, message: result.message,
    });
    process.exit(1);
  }
  emit({ ok: true, built: result.built, bundle: result.bundle, reason: result.reason });
}

main().catch((e: unknown) => {
  const err = e as Error;
  emit({
    ok: false, built: false, bundle: BUNDLE,
    error: "internal_error", message: `${err?.name ?? "Error"}: ${err?.message ?? String(e)}`,
  });
  process.exit(2);
});
