# V4.11 spike: Dawn-in-Bun bundling — §§11–12 (extracted to v4)

**What this file is.** Sections 11–12 of the V4.11 Dawn-in-Bun spike
record, extracted text-only into v4 on Dec 23, 2026
(v427spikedocextract, gated-queue item 8) from
`v4-compute:docs-v4/spike-compute/SPIKE.md` at branch tip
`ecf5e60f718012d69343bf6031e31707a39a50ef`. The extracted sections
below are verbatim; the §10 verdict is included verbatim as the
minimal context needed to read them standalone. This is the V4.11
bundling decision record: bundled lavapipe ICD PASS (§11), bundled
libvulkan loader PASS (§12), and the bundle-size-vs-mesa-install
recommendation (§12 Fallback: ship the 12.4 MB loader+ICD bundle,
document the `mesa-vulkan-drivers` install for the ~181 MB
transitive closure, CPU sweep stays a test oracle).

**What is NOT in v4.** Sections 1–10 of the spike (the 0.1.16 dead
route, the 0.6.2 route, mapAsync, the §4/§9 probe outcomes, the
§10 lavapipe re-run beyond its verdict), every probe script
(`probe-dawn.ts`, `probe-062.ts`, `probe-wasm-browser.ts`,
`probe-bundled.ts`, `probe-loader.ts`, `mapasync-*.ts`),
`spike.test.ts`, the `results*.json` raw outputs, and the
`bundled-vulkan/` binaries (12.44 MB: `libvulkan_lvp.so`
11,929,384 bytes + `libvulkan.so.1.3.275` 510,592 bytes) exist
only on the `v4-compute` branch, under `docs-v4/spike-compute/`.
References in v4 code to those files/sections are annotated
branch-only where they occur (lib/execution/dawn.ts,
lib/execution/dawn.test.ts). The branch was deliberately not
landed as-is: it carries the binaries.

**Context the sections assume.** The CLI's GPU backend is Dawn via
the npm `webgpu@0.6.2` package (exact pin, `dawn.node` addon) under
Bun, which has no built-in WebGPU; the shipping acquisition code is
lib/execution/dawn.ts. On a machine with no GPU, the Vulkan driver
is lavapipe (Mesa's software rasterizer, `mesa-vulkan-drivers`).
§§11–12 ask whether that driver (ICD, §11) and the Vulkan loader
(§12) can ship bundled with the CLI instead of requiring a system
install — the V4_SIM_SPEC.md §9.3 bundling proof point. The §10
verdict they build on:

### Verdict for V4.11 (updated)

- Dawn-in-Bun on `webgpu@0.6.2` is a **viable, measured
  backend**: the addon loads, the adapter computes, CPU↔GPU
  equivalence passes at the pitch-derived tolerance on both
  the synthetic case and the full container, mapAsync yields,
  and the container Dawn wall clears the ≥50× bar even on the
  software rasterizer.
- Remaining laptop-only item: a **real-GPU wall time** — the
  236× is lavapipe (software); the real number on Brandon's
  GPU is still to be measured, and it should be much faster.
  The same probe runs there unchanged.
- Build rules stand from §9: treat "adapter without a
  computing backend" as "no adapter" (trivial-dispatch check
  is the cheapest proof); record the backend in the job;
  exact pin `webgpu@0.6.2`.

## 11. Bundled lavapipe ICD — the §9.3 proof point (Nov 27, 2026)

**Verdict: the ICD bundles and loads — PASS at the ICD level;
the clean-machine story is NOT fully proven** (loader +
dependency closure still open — see "What this does NOT
prove").

### Method

- Source: `mesa-vulkan-drivers` 25.2.8, reinstalled on this VM
  (the VM was replaced since §10, so the §10 install was
  gone; `sudo apt-get update` first, then the install — same
  as §10). The system install is only the SOURCE of the ICD
  files, not the thing tested.
- Bundle: `bundled-vulkan/icd.d/lvp_icd.json` +
  `bundled-vulkan/lib/libvulkan_lvp.so` (11,929,384 bytes,
  sha256 `bd9a708b927aff0b327725af4816c54c53107017e443c72de26e65c310ec67ca`).
- The system `lvp_icd.json` uses a BARE library_path
  `"libvulkan_lvp.so"` (resolved via ld.so.cache) — copying
  it verbatim would have loaded the SYSTEM .so, not the
  bundled one. The bundled JSON rewrites it to the relative
  `"../lib/libvulkan_lvp.so"`. That rewrite is what makes
  the bundle real, and the relative path is the property a
  portable bundle depends on (the loader resolves a relative
  library_path against the JSON file's directory — tested
  here, not assumed).
- Selection: `VK_ICD_FILENAMES` pointed ONLY at the bundled
  JSON. No system ICDs: the system `icd.d/` now holds 8 ICDs
  (asahi, gfxstream, intel_hasvk, intel, lvp, nouveau,
  radeon, virtio), so the isolation is load-bearing, not
  vacuous.
- Probe: `probe-bundled.ts` (reuses `acquireDawn()` /
  `trivialDispatch()` from `probe-062.ts` + the container
  equivalence from §4(e), unchanged). Two modes: `control`
  (`VK_ICD_FILENAMES=/nonexistent/lvp_icd.json`) and
  `bundled` (`VK_ICD_FILENAMES=$PWD/bundled-vulkan/icd.d/lvp_icd.json`).

### Results

| Check | Result |
|---|---|
| Negative control: nonexistent ICD → adapter | null — PASS. The env var governs ICD selection; the loader does not pick up system ICDs behind our back. Saved in `results-bundled-control.json` |
| Bundled run: adapter | acquired (same `requestAdapterInfo` quirk as §9–10: not a function, tolerated, empty info) |
| Which .so was dlopen'd (`/proc/self/maps`) | `bundled-vulkan/lib/libvulkan_lvp.so` mapped (5 segments); `/usr/lib/x86_64-linux-gnu/libvulkan_lvp.so` NOT mapped — the decisive evidence |
| Trivial dispatch | **42** (23.8 ms) |
| Container equivalence | **PASS** — raw 20,635 mismatches, max diff 0.000104 mm, mean 9.9e-07 mm; banded 0/0 at tol 0.1 mm. GPU 1395.74 ms (326× vs Plan A 455.6 s; the probe's `ratioVsPlan` 160× is vs motion 223.26 s). §10's GPU wall was 1928.74 ms — run-to-run variance under load, same PASS shape |
| Suite | `bun test spike.test.ts`: 5 pass / 0 fail / 19 expects (unchanged) |

### What this does NOT prove — stated plainly

A truly clean machine (no mesa, no system Vulkan at all) is
the gold standard and **cannot be done on this VM**. What the
env-isolated run does and does not establish:

1. **The Vulkan loader itself is still the system one.**
   `/proc/self/maps` shows
   `/usr/lib/x86_64-linux-gnu/libvulkan.so.1.3.275` loaded.
   On a machine with no libvulkan at all, Dawn would need a
   bundled loader (or a Dawn build with a statically linked
   loader). Unproven. The remaining bundling spike is to
   settle whether dawn.node runs with a bundled libvulkan
   (e.g. `LD_LIBRARY_PATH` pointing at a bundled loader, or
   a loader shipped alongside dawn.node) — that is a separate
   experiment, not this one.
2. **The ICD's transitive dependencies still came from the
   system.** `ldd` of `libvulkan_lvp.so`: libLLVM.so.20.1,
   libdrm.so.2, libxcb.so.1 (+ libxcb-randr/dri3/present/
   xfixes/sync/shm), libX11-xcb, libwayland-client,
   libstdc++.so.6, libffi, libedit, libxml2, libicuuc,
   liblzma, libz, libzstd, libexpat, libxshmfence, libXau,
   libXdmcp, libtinfo, libbsd — all resolved from
   `/lib/x86_64-linux-gnu` on this VM. A clean machine would
   need those present or bundled too. LLVM 20.1 is the big
   one (the .so itself is 11.9 MB; its LLVM dependency is
   far larger).
3. **The system install was the source, not the test.** The
   bundled run used only the copied files for the ICD
   (proven by the maps output), but items 1–2 above still
   resolved from the system.

### Fallback (not needed for the ICD, still open for the full story)

The ICD-level bundling passed, so the documented
mesa-install fallback is not needed for the ICD itself. But
the CPU sweep stays as a runtime fallback until the loader +
dependency closure lands — the V4.20 spec's §9.3 bundling
spike is HALF closed by this run: ICD bundling proven,
loader bundling unproven.

### Files

- `probe-bundled.ts` — the §11 probe (negative control +
  bundled-ICD run; writes `results-bundled.json` /
  `results-bundled-control.json`).
- `results-bundled.json` — the bundled run's raw output.
- `results-bundled-control.json` — the negative control's
  raw output.
- `bundled-vulkan/` — the bundled lavapipe ICD fixture:
  `icd.d/lvp_icd.json` (relative library_path) +
  `lib/libvulkan_lvp.so` (11,929,384 bytes), committed as
  the spike's fixture.

## 12. Bundled libvulkan loader — the §9.3 proof point, loader half (Nov 27, 2026)

**Verdict: the loader bundles and loads — PASS at the loader
level, by TWO mechanisms (LD_LIBRARY_PATH and RPATH $ORIGIN).
The §9.3 bundling spike is now closed at the loader + ICD level.
What remains open is the ICD's transitive dependency closure:
~181 MB, 96% of it LLVM + ICU data. The full clean-machine
bundle would be ~193 MB; the small bundle (loader + ICD,
12.4 MB) plus a documented mesa install covers every machine
that can install a package. Recommendation: the fallback
becomes the documented mesa-vulkan-drivers install; the CPU
sweep stays a test oracle, not a runtime fallback.**

### Method

- Source: `mesa-vulkan-drivers` 25.2.8, still installed on this
  VM from §11. The system install is only the SOURCE of the
  files, not the thing tested.
- Bundle additions: `bundled-vulkan/lib/libvulkan.so.1.3.275`
  (510,592 bytes, sha256
  `e833b010f814b72c6aca0300c8b5f19b6106ffa06c24ddc95a293970c7d6058e`)
  + symlink `libvulkan.so.1` → `libvulkan.so.1.3.275`. The
  loader's own closure is libc + libm only (`ldd`) — 0.0 MB
  non-baseline.
- Probe: `probe-loader.ts` (reuses `acquireDawn()` /
  `trivialDispatch()` from `probe-062.ts` + the container
  equivalence from §4(e), unchanged). Three modes: `bundled`
  (`LD_LIBRARY_PATH=bundled-vulkan/lib`), `control`
  (`LD_LIBRARY_PATH=/tmp/empty-ldpath`), `rpath` (RUNPATH
  `$ORIGIN` on dawn.node + a loader copy beside it, no env
  vars).
- Isolation: a mount-namespace run (`unshare --user
  --map-root-user --mount`) with the system loader + system
  ICD .so bind-mounted to empty files, then the bundled probe
  — the process could not have used the system copies even if
  it wanted to.
- rpath setup: patchelf 0.18.0 (installed via apt for this test
  — ephemeral, dies with the VM), `--set-rpath '$ORIGIN'` on
  `node_modules/webgpu/dist/linux-x64/dawn.node`, loader copy
  placed beside it, both removed afterwards — the original
  dawn.node restored and sha256-verified identical to its
  backup (`ab18a659…`).

### How Dawn finds the loader (empirical)

dawn.node has NO DT_NEEDED libvulkan, NO `libvulkan.so.1`
string, and NO undefined vk symbols (`nm -D`). Bun does not
link libvulkan either. Yet both LD_LIBRARY_PATH and the
caller's RUNPATH govern which loader is picked up — so Dawn
resolves the loader through the dynamic-linker search
(dlopen by soname), by a name lookup this experiment did not
need to reverse-engineer. The internal mechanism doesn't
matter for packaging: both search-path mechanisms work, and
the maps evidence is decisive in each run.

### Results

| Run | Adapter | Loader mapped (`/proc/self/maps`) | ICD mapped | Trivial | Container |
|---|---|---|---|---|---|
| Bundled (`LD_LIBRARY_PATH`) | yes | bundled `libvulkan.so.1.3.275` (5 segments); system NOT mapped | bundled | **42** (12.7 ms) | **PASS** — raw 20,635, max diff 0.000104 mm, banded 0/0; GPU 1790.58 ms |
| Control (empty `LD_LIBRARY_PATH`) | yes | SYSTEM `libvulkan.so.1.3.275`; bundled NOT mapped | bundled | **42** (83.5 ms) | **PASS** — raw 20,635, max diff 0.000104 mm, banded 0/0; GPU 2510.54 ms |
| Isolation (mount namespace, system loader + system ICD hidden) | yes | bundled only | bundled only | **42** (20.9 ms) | **PASS** — raw 20,635, max diff 0.000104 mm, banded 0/0 (GPU ms not recorded; PASS shape identical) |
| rpath (`RUNPATH $ORIGIN`, no env vars) | yes | `dist/linux-x64/libvulkan.so.1` (the copy beside dawn.node); system NOT mapped | bundled | **42** (12.6 ms) | **PASS** — raw 20,635, max diff 0.000104 mm, banded 0/0; GPU 1585.27 ms |

Notes: the control proves LD_LIBRARY_PATH governs loader
selection (without the bundled loader on the path, the
system one loads). GPU walls are slower than §11's 1395.74 ms
— run-to-run variance under load (a parallel V4.11 worker was
running); same PASS shape in every run. The first rpath run
read PARTIAL/FAIL only because the probe's verdict logic
recognized just the bundled-vulkan/lib and system paths — the
maps showed the loader WAS loaded from beside dawn.node; the
probe was fixed (rpath mode) and re-run PASS. The rpath
mechanism is the shippable one: the loader ships beside
dawn.node, no launcher wrapper, no env vars.
Suite: `bun test spike.test.ts` 5 pass / 0 fail / 19 expects
(unchanged).

### The transitive closure — the numbers that decide the fallback

`ldd` of the bundled ICD (`libvulkan_lvp.so`), non-baseline
total **180.9 MB**:

| Dependency | Size |
|---|---|
| libLLVM.so.20.1 | 143.55 MB |
| libicudata.so.74 | 30.80 MB |
| LLVM + ICU together | 174.35 MB (96% of the closure) |
| Everything else (~6.5 MB): libicuuc 2.14, libxml2 1.97, libzstd 0.76, libedit 0.22, libtinfo 0.21, liblzma 0.20, libexpat 0.19, xcb family ~0.3, libdrm 0.09, libbsd 0.08, libwayland-client 0.06, libmd 0.06, libffi 0.05, libz 0.11, libXau/Xdmcp ~0.05 | ~6.5 MB |
| Loader (libvulkan.so.1.3.275) | 0.51 MB (closure: libc + libm only) |
| ICD (libvulkan_lvp.so) | 11.93 MB |
| **Full clean-machine bundle** (ICD + loader + closure) | **~193.3 MB** |
| **Small bundle** (loader + ICD only) | **12.44 MB** — the closure comes from the system (mesa install) |

### What this does NOT prove — stated plainly

1. A truly clean machine (no mesa, no system Vulkan at all, no
   LLVM/ICU on disk) is still the gold standard and **cannot be
   done on this VM**. What the runs establish: the loader and the
   ICD can both be bundled and selected (two mechanisms each),
   and the process works with the system loader + system ICD
   hidden. What they leave open: whether the ~181 MB closure,
   bundled in full, actually runs on a machine with nothing
   installed — the closure was enumerated and sized, not
   bundled and executed. Bundling it is mechanical (copy the
   files, same LD_LIBRARY_PATH/RPATH) but was not attempted:
   174 MB of it is LLVM+ICU that lavapipe needs for shader
   compilation, and the judgment is that shipping it is a bad
   trade (see Fallback).
2. **Windows is untested.** This is all Linux (ld.so,
   LD_LIBRARY_PATH, RUNPATH). Windows bundling (vulkan-1.dll
   + lavapipe ICD + its closure) is a separate, untested
   piece. The CLI's primary target (Brandon's laptop) has a
   real GPU with real drivers; lavapipe is only the fallback
   for headless/CI/VM machines.
3. The system install was the source, not the test — except
   the mount-namespace run, where the system loader + ICD
   were hidden.

### Fallback — decided by the numbers (recommendation)

The loader + ICD bundle (12.4 MB) + documented
mesa-vulkan-drivers install covers every Linux machine that
can install a package: mesa provides the closure (LLVM, ICU,
drm, xcb, …). The full ~193 MB bundle buys only the machines
that cannot install anything — and 174 MB of it is LLVM+ICU
to avoid a one-time package install. That is a bad trade.
**Recommendation: the fallback becomes the documented mesa
install (bundle the 12.4 MB loader+ICD; the install supplies
the closure). The CPU sweep stays a test oracle, not a
runtime fallback** — which resolves the open V4.11 question
(keep `cpu` throwing) in favor of throwing.

Residual gap, stated plainly: a machine with no install
rights AND no Vulkan gets no GPU path under this fallback;
the CPU sweep would be the only path there. That is a
product decision for Brandon, not something this experiment
settles — the numbers say the gap is narrow
(install-rights-less machines) and the cost of closing it is
174 MB.

### Files

- `probe-loader.ts` — the §12 probe (bundled / control /
  rpath modes; writes `results-loader.json` /
  `results-loader-control.json` / `results-loader-rpath.json`).
- `results-loader.json` / `results-loader-control.json` /
  `results-loader-rpath.json` — the raw outputs.
- `bundled-vulkan/lib/libvulkan.so.1.3.275` +
  `bundled-vulkan/lib/libvulkan.so.1` (symlink) — the bundled
  loader fixture, committed as the spike's fixture (510,592
  bytes, sha256 `e833b010…`).

## v4-compute branch disposition (written Dec 23, 2026; parent decides)

The `v4-compute` branch (tip `ecf5e60f`, 5 commits off merge-base
`ad5faff6`, 25 files under `docs-v4/spike-compute/`) is not landed
and must not be landed as-is — 12.44 MB of it is binaries
(`bundled-vulkan/lib/libvulkan_lvp.so` + `libvulkan.so.1.3.275`).
With §§11–12 extracted above, what remains branch-only is:
§§1–10 of SPIKE.md (including the §1–§2 route evidence and the §2
dispose-or-hang finding that lib/execution/dawn.ts cites), the
probe scripts, `spike.test.ts`, and the `results*.json` raw
outputs. Those are the reproducibility record for the spike
numbers; the binaries are re-derivable from `mesa-vulkan-drivers`
25.2.8 (sha256s recorded in §§11–12).

Recommendation to the parent: bundle/archive the branch (e.g. a
git bundle or an archive ref) before deleting it, so §§1–10 and
the probes survive the deletion; deleting it unarchived loses the
only copy of that evidence and leaves the branch-only annotations
in dawn.ts/dawn.test.ts pointing at nothing. If the parent judges
§§11–12 plus the §10 verdict sufficient record, plain deletion is
also defensible — the shipping code (dawn.ts/compute.ts) does not
depend on any branch file at build or run time. Either way the
call, and the deletion, are the parent's; this slice does not
delete the branch.
