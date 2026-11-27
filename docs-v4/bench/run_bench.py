#!/usr/bin/env python3
"""V4.1 benchmark driver — build the Python baseline (V4_SCOPE.md §11).

Runs the five acceptance jobs through the full pipeline, one stage
at a time, SEQUENTIALLY (wall times are meaningless under CPU
contention — the VM shares 1.5 CPUs), timing wall + peak RSS per
stage per job. Also: serve round-trip (container), worst-seek probes
(all five jobs), and the parity zero-diff proof (container full
pipeline run twice, diffed to zero by docs-v4/parity/run_parity.py).

Method (see docs-v4/bench/README.md for the full statement):
- One subprocess per stage (the CLI, as the user runs it).
- Wall time by time.monotonic() around the wait; peak RSS from
  os.wait4 ru_maxrss, which covers descendants (proven by the
  grandchild test: a middle process whose grandchild allocates
  500 MB reports ~510 MB). Python's own import cost lands on the
  stage that pays it, and is visible in the numbers.
- load_avg recorded per stage; machine + versions in the JSON meta.

Usage (from the worktree root):
  env -u no_proxy -u NO_PROXY /home/hatch/workspace/multi_layer_dxf/.venv/bin/python \\
      docs-v4/bench/run_bench.py [--resume] [--only container,machined]

Outputs: docs-v4/bench/runs/bench_results.json (written after every
job, so a killed run resumes with --resume) + bench.log.
No port work: this measures the Python build only. Nothing here
writes outside the worktree.
"""

import argparse
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
VENV_PY = os.environ.get(
    "V4_BENCH_VENV_PY",
    "/home/hatch/workspace/multi_layer_dxf/.venv/bin/python")
BUN = shutil.which("bun") or "bun"
BENCH = REPO / "docs-v4" / "bench"
HOME = BENCH / "home"
RUNS = BENCH / "runs"
RESULTS = RUNS / "bench_results.json"
LOG = RUNS / "bench.log"
PARITY = REPO / "docs-v4" / "parity" / "run_parity.py"

JOBS = [
    # id, STEP (repo-relative), --auto?
    # container --auto matches §4 S04 and §11 "container (auto)".
    {"id": "container", "step": "test/container.step", "auto": True},
    {"id": "machined", "step": "test/machined.step", "auto": False},
    {"id": "eight_parts", "step": "test/eight_parts.step", "auto": False},
    {"id": "kookabus", "step": "test/external/kookabus-03-enclosure.step",
     "auto": False},
    # real-container auto: the V3.10 refresh recipe (§0A.1).
    {"id": "real_container_auto", "step": "test/real_container.step",
     "auto": True},
]
POSTS = ["masso-mm", "masso-inch", "grbl"]
SERVE_PORT = 18931


def log(msg):
    line = f"{time.strftime('%Y-%m-%dT%H:%M:%S')} {msg}"
    print(line, flush=True)
    with open(LOG, "a") as f:
        f.write(line + "\n")


def base_env():
    env = {k: v for k, v in os.environ.items()
           if k not in ("no_proxy", "NO_PROXY")}
    env["MLDXF_HOME"] = str(HOME)
    env["PYTHONUNBUFFERED"] = "1"
    return env


def timed_run(argv, log_name, env=None):
    """Run one stage as a subprocess; return wall + peak RSS + rc.

    Peak RSS comes from os.wait4 ru_maxrss, which covers the whole
    process tree (the CLI shells out to bun for the TS stages).
    stdout+stderr go to runs/<log_name> (never a pipe: no deadlock).
    """
    log_path = RUNS / log_name
    log_path.parent.mkdir(parents=True, exist_ok=True)
    t0 = time.monotonic()
    with open(log_path, "wb") as out:
        p = subprocess.Popen(argv, stdout=out, stderr=subprocess.STDOUT,
                             env=env or base_env(), cwd=REPO)
        _, status, ru = os.wait4(p.pid, 0)
        p.returncode = os.waitstatus_to_exitcode(status)
    wall = time.monotonic() - t0
    return {
        "argv": [str(a) for a in argv],
        "wall_s": round(wall, 3),
        "peak_rss_mb": round(ru.ru_maxrss / 1024, 1),
        "user_s": round(ru.ru_utime, 3),
        "sys_s": round(ru.ru_stime, 3),
        "rc": p.returncode,
        "load_avg": [round(x, 2) for x in os.getloadavg()],
        "log": str(log_path.relative_to(REPO)),
    }


def summarize_job(jobdir):
    """Read the §4 numbers out of a finished job.json (never crash
    on a missing key — record what is present)."""
    jobdir = Path(jobdir)
    d = json.loads((jobdir / "job.json").read_text())
    tp = d.get("toolpaths") or {}
    stats = tp.get("stats") or {}
    plans = (d.get("tool_plan") or {}).get("plans") or []
    plan_a = plans[0] if plans else {}
    sim = d.get("sim") or {}
    wh = d.get("workholding") or {}
    return {
        "layers": len(d.get("layers") or []),
        "flags": len(d.get("flags") or []),
        "plan_a": {
            "id": plan_a.get("id"),
            "tools": [t.get("id") for t in plan_a.get("tools", [])],
            "tool_changes": plan_a.get("tool_changes"),
            "cutting_seconds": plan_a.get("cutting_seconds"),
            "change_seconds": plan_a.get("change_seconds"),
            "total_seconds": plan_a.get("total_seconds"),
        },
        "motion_time_s": tp.get("motion_time_s"),
        "toolpath_moves": stats.get("moves"),
        "toolpath_ops": stats.get("ops"),
        "sim": {
            "verdict": sim.get("verdict"),
            "probes": sim.get("probes"),
            "failed": sim.get("failed"),
            "gouge": sim.get("gouge"),
        },
        "guides": {
            "verdict": wh.get("verdict"),
            "clamps": [(c.get("x"), c.get("y")) for c in
                       (wh.get("clamps") or [])],
        },
        "material": d.get("material"),
        "layout": d.get("layout"),
        "z_zero": d.get("z_zero"),
    }


def machine_meta():
    cpu = "unknown"
    try:
        for line in open("/proc/cpuinfo"):
            if line.startswith("model name"):
                cpu = line.split(":", 1)[1].strip()
                break
    except OSError:
        pass
    mem_total_mb = None
    try:
        for line in open("/proc/meminfo"):
            if line.startswith("MemTotal"):
                mem_total_mb = int(line.split()[1]) // 1024
                break
    except OSError:
        pass
    import platform
    out = {
        "host": "this VM (Hatch cell)",
        "cpu_model": cpu,
        "cpus_visible": os.cpu_count(),
        "cell_shared_cpus": 1.5,
        "mem_total_mb": mem_total_mb,
        "platform": platform.platform(),
        "python": sys.version.split()[0],
        "load_avg_at_start": [round(x, 2) for x in os.getloadavg()],
    }
    r = subprocess.run([VENV_PY, "-c",
                        "import build123d; print(build123d.__version__)"],
                       capture_output=True, text=True)
    out["build123d"] = r.stdout.strip() if r.returncode == 0 else "unknown"
    r = subprocess.run([BUN, "--version"], capture_output=True, text=True)
    out["bun"] = r.stdout.strip() if r.returncode == 0 else "unknown"
    r = subprocess.run(["git", "rev-parse", "HEAD"], cwd=REPO,
                       capture_output=True, text=True)
    out["tree_head"] = r.stdout.strip() if r.returncode == 0 else "unknown"
    r = subprocess.run(["git", "branch", "--show-current"], cwd=REPO,
                       capture_output=True, text=True)
    out["tree_branch"] = r.stdout.strip() if r.returncode == 0 else "unknown"
    return out


def run_job(job, results):
    jid = job["id"]
    jobdir = RUNS / "jobs" / jid
    step = REPO / job["step"]
    rec = {"step": job["step"], "auto": job["auto"],
           "step_bytes": step.stat().st_size,
           "job_dir": str(jobdir.relative_to(REPO)), "stages": {}}
    auto_flag = ["--auto"] if job["auto"] else []

    def stage(name, argv):
        log(f"[{jid}] stage {name}: {' '.join(str(a) for a in argv)}")
        rec["stages"][name] = timed_run(argv, f"{jid}-{name}.log")
        save(results)
        if rec["stages"][name]["rc"] != 0:
            raise RuntimeError(
                f"[{jid}] stage {name} failed rc="
                f"{rec['stages'][name]['rc']} "
                f"(log {rec['stages'][name]['log']})")

    # 1. STEP import + classify (no --auto: orient is its own stage).
    stage("classify", [VENV_PY, str(REPO / "mldxf.py"), "check", str(step)])
    # 2. plan (classify + orient + layout + toolplan). Layout +
    # toolplan is derived: plan wall minus classify wall (the plan
    # re-runs classify; labelled derived, not measured directly —
    # there is no CLI flag for layout-only).
    stage("plan", [VENV_PY, str(REPO / "mldxf.py"), "plan", str(step),
                   "-o", str(jobdir)] + auto_flag)
    rec["stages"]["layout_toolplan_derived"] = {
        "wall_s": round(rec["stages"]["plan"]["wall_s"]
                        - rec["stages"]["classify"]["wall_s"], 3),
        "note": ("derived: plan wall minus classify wall (the plan "
                 "re-runs classify); approximate, not a direct "
                 "measurement — no CLI flag isolates layout+toolplan"),
        "peak_rss_mb": None,
    }
    # 3. guides, 4. toolpaths, 5. sim CPU verify.
    stage("guides", [VENV_PY, str(REPO / "mldxf.py"), "guides", str(jobdir)])
    stage("toolpaths", [VENV_PY, str(REPO / "mldxf.py"), "toolpaths",
                        str(jobdir)])
    stage("sim_cpu", [VENV_PY, str(REPO / "mldxf.py"), "sim", "--verify",
                      str(jobdir)])
    # 6-7. G-code post + verify, per post.
    rec["stages"]["gcode_post"] = {}
    rec["stages"]["gcode_verify"] = {}
    for post in POSTS:
        rec["stages"]["gcode_post"][post] = timed_run(
            [VENV_PY, str(REPO / "mldxf.py"), "gcode", "--post", post,
             str(jobdir)], f"{jid}-gcode-post-{post}.log")
        save(results)
        if rec["stages"]["gcode_post"][post]["rc"] != 0:
            raise RuntimeError(f"[{jid}] gcode post {post} failed")
        rec["stages"]["gcode_verify"][post] = timed_run(
            [VENV_PY, str(REPO / "mldxf.py"), "gcode", "--verify",
             "--post", post, str(jobdir)], f"{jid}-gcode-verify-{post}.log")
        save(results)
        if rec["stages"]["gcode_verify"][post]["rc"] != 0:
            raise RuntimeError(f"[{jid}] gcode verify {post} failed")
    # 8. worst seek (bun harness: loads once, seeks to every
    # checkpoint + a seeded random sample, reports pure seek ms).
    rec["stages"]["seek"] = timed_run(
        [BUN, str(BENCH / "seek_bench.ts"), str(jobdir)],
        f"{jid}-seek.log")
    save(results)
    if rec["stages"]["seek"]["rc"] != 0:
        raise RuntimeError(f"[{jid}] seek bench failed")
    rec["job_summary"] = summarize_job(jobdir)
    rec["complete"] = True
    log(f"[{jid}] done: Plan A {rec['job_summary']['plan_a']}")
    return rec


def save(results):
    RESULTS.parent.mkdir(parents=True, exist_ok=True)
    tmp = RESULTS.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(results, indent=2))
    tmp.replace(RESULTS)


def load_results():
    if RESULTS.exists():
        return json.loads(RESULTS.read_text())
    return {"meta": {}, "jobs": {}, "orient_search": {},
            "serve_roundtrip": {}, "sim_gpu": {}, "zerodiff_proof": {},
            "notes": []}


def orient_stage(results):
    """Orient search, standalone, on the two §11 jobs."""
    for jid, step in [("container", "test/container.step"),
                      ("kookabus", "test/external/kookabus-03-enclosure.step")]:
        if jid in results["orient_search"]:
            continue
        log(f"[orient] {jid}: orient_search.py {step}")
        rec = timed_run([VENV_PY, str(REPO / "orient_search.py"),
                         str(REPO / step)], f"orient-{jid}.log")
        if rec["rc"] != 0:
            raise RuntimeError(f"orient {jid} failed rc={rec['rc']}")
        results["orient_search"][jid] = rec
        save(results)


def serve_roundtrip(results):
    """Plan the container via the API vs the CLI, same STEP, same
    home. Times POST -> completion (the run is async; poll status).
    Compares the API job dir against the CLI container job with the
    parity runner."""
    if results.get("serve_roundtrip", {}).get("complete"):
        return
    rec = {"port": SERVE_PORT}
    server_log = RUNS / "serve.log"
    # The VM routes HTTP through an egress proxy, and this driver
    # runs with no_proxy unset (the VM's no_proxy carries bare-IPv6
    # entries that crash httpx clients). Localhost must bypass the
    # proxy, or both the driver's urllib health poll and mldxf's own
    # _health_ok poll go to the proxy and die (RemoteDisconnected).
    # A minimal well-formed no_proxy covers the serve block only:
    # the driver process (urllib reads env per call) and the server
    # child (base_env strips no_proxy, so re-add it here).
    os.environ["no_proxy"] = os.environ["NO_PROXY"] = "127.0.0.1,localhost"
    env = base_env()
    env["no_proxy"] = env["NO_PROXY"] = "127.0.0.1,localhost"
    log("[serve] starting mldxf serve")
    with open(server_log, "wb") as out:
        srv = subprocess.Popen(
            [VENV_PY, str(REPO / "mldxf.py"), "serve", "--port",
             str(SERVE_PORT)], stdout=out, stderr=subprocess.STDOUT,
            env=env, cwd=REPO, start_new_session=True)
    try:
        import urllib.error
        health = f"http://127.0.0.1:{SERVE_PORT}/api/health"
        t0 = time.monotonic()
        while True:
            try:
                with urllib.request.urlopen(health, timeout=5) as r:
                    if r.status == 200:
                        break
            except Exception:
                pass
            if time.monotonic() - t0 > 120:
                raise RuntimeError("server did not answer /api/health")
            time.sleep(1)
        rec["server_startup_s"] = round(time.monotonic() - t0, 3)
        body = json.dumps({
            "step_path": str(REPO / "test/container.step"),
            "auto": True}).encode()
        req = urllib.request.Request(
            f"http://127.0.0.1:{SERVE_PORT}/api/jobs", data=body,
            headers={"Content-Type": "application/json"}, method="POST")
        t_post = time.monotonic()
        with urllib.request.urlopen(req, timeout=30) as r:
            posted = json.loads(r.read())
        job_id = posted["job"]["job_id"]
        rec["api_job_id"] = job_id
        # The POST already carries the dir; the GET detail does not
        # (job.json has no job_dir field). Keep the GET as fallback.
        api_dir = posted["job"].get("job_dir")
        status_url = (f"http://127.0.0.1:{SERVE_PORT}/api/jobs/{job_id}"
                      "/status")
        while True:
            with urllib.request.urlopen(status_url, timeout=10) as r:
                st = json.loads(r.read())
            # RunStatus (server.ts:370): running | complete | failed |
            # interrupted. "complete" is the success value — "done"
            # never occurs (an earlier draft polled for "done" and
            # waited out the full 1800 s after a completed run).
            status = st.get("status") or st.get("job", {}).get("status")
            if status in ("complete", "failed", "interrupted"):
                break
            if time.monotonic() - t_post > 1800:
                raise RuntimeError("API plan run timed out")
            time.sleep(2)
        rec["api_plan_wall_s"] = round(time.monotonic() - t_post, 3)
        rec["api_final_status"] = status
        if not api_dir:
            with urllib.request.urlopen(
                    f"http://127.0.0.1:{SERVE_PORT}/api/jobs/{job_id}",
                    timeout=10) as r:
                detail = json.loads(r.read())
            api_dir = detail.get("job", {}).get("job_dir") or detail.get("job_dir")
        rec["api_job_dir"] = api_dir
        if status != "complete":
            raise RuntimeError(f"API plan ended {status}")
        # CLI comparison wall: the CLI container job already ran in
        # this bench (stage 'plan'); compare the two dirs.
        cli_dir = RUNS / "jobs" / "container"
        rec["cli_plan_wall_s"] = results["jobs"]["container"]["stages"][
            "plan"]["wall_s"]
        parity_out = RUNS / "serve-parity.json"
        # Plan scope: the API run is plan-only; the CLI container
        # job went through the whole pipeline. Full-scope would fail
        # on the later stages' outputs, which the API run never
        # produced (see run_parity.py --scope plan).
        prec = timed_run(
            [VENV_PY, str(PARITY), "--scope", "plan", "--reference",
             str(cli_dir), "--candidate", str(api_dir), "--json-out",
             str(parity_out)],
            "serve-parity.log")
        rec["parity"] = {"rc": prec["rc"], "report": str(parity_out)}
        if prec["rc"] != 0:
            raise RuntimeError("API vs CLI job dirs differ "
                               f"(see {parity_out})")
        rec["complete"] = True
    finally:
        import signal
        try:
            os.killpg(srv.pid, signal.SIGTERM)
            srv.wait(timeout=30)
        except Exception:
            try:
                os.killpg(srv.pid, signal.SIGKILL)
            except Exception:
                pass
    results["serve_roundtrip"] = rec
    save(results)
    log(f"[serve] done: API plan {rec['api_plan_wall_s']} s vs CLI "
        f"{rec['cli_plan_wall_s']} s, parity rc={rec['parity']['rc']}")


def zerodiff_proof(results):
    """Full container pipeline run twice (bench job = run A, fresh
    run = run B); the parity runner must report zero differences."""
    if results.get("zerodiff_proof", {}).get("complete"):
        return
    a_dir = RUNS / "jobs" / "container"
    b_dir = RUNS / "zerodiff" / "b"
    if b_dir.exists():
        shutil.rmtree(b_dir)
    step = REPO / "test/container.step"
    rec = {"run_a": str(a_dir.relative_to(REPO)),
           "run_b": str(b_dir.relative_to(REPO)), "stages": {}}

    def stage(name, argv):
        log(f"[zerodiff] stage {name}")
        rec["stages"][name] = timed_run(argv, f"zerodiff-{name}.log")
        if rec["stages"][name]["rc"] != 0:
            raise RuntimeError(f"zerodiff stage {name} failed")

    stage("plan", [VENV_PY, str(REPO / "mldxf.py"), "plan", str(step),
                   "-o", str(b_dir), "--auto"])
    stage("guides", [VENV_PY, str(REPO / "mldxf.py"), "guides", str(b_dir)])
    stage("toolpaths", [VENV_PY, str(REPO / "mldxf.py"), "toolpaths",
                        str(b_dir)])
    stage("sim_cpu", [VENV_PY, str(REPO / "mldxf.py"), "sim", "--verify",
                      str(b_dir)])
    for post in POSTS:
        stage(f"gcode_post_{post}",
              [VENV_PY, str(REPO / "mldxf.py"), "gcode", "--post", post,
               str(b_dir)])
    parity_out = RUNS / "zerodiff-parity.json"
    prec = timed_run([VENV_PY, str(PARITY), "--reference", str(a_dir),
                      "--candidate", str(b_dir), "--json-out",
                      str(parity_out)], "zerodiff-parity.log")
    rec["parity_rc"] = prec["rc"]
    rec["parity_report"] = str(parity_out)
    if prec["rc"] != 0:
        raise RuntimeError("zero-diff proof FAILED — the parity "
                           f"runner reports differences (see {parity_out})")
    rec["complete"] = True
    results["zerodiff_proof"] = rec
    save(results)
    log("[zerodiff] proof passed: two identical Python runs diff to zero")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--resume", action="store_true",
                    help="skip jobs already marked complete")
    ap.add_argument("--only", default="",
                    help="comma list of job ids to run")
    args = ap.parse_args()
    RUNS.mkdir(parents=True, exist_ok=True)
    results = load_results()
    if not results["meta"]:
        results["meta"] = machine_meta()
        results["meta"]["started_at"] = time.strftime("%Y-%m-%dT%H:%M:%S")
        results["meta"]["method"] = (
            "One subprocess per stage (the CLI, as the user runs it). "
            "Wall by time.monotonic() around os.wait4; peak RSS from "
            "wait4 ru_maxrss (covers the whole process tree, including "
            "the bun grandchildren). Sequential, no parallelism. "
            "Load average recorded per stage.")
        results["sim_gpu"] = {
            "status": "unmeasured",
            "reason": ("no GPU on this VM; SwiftShader is software at "
                       "7-13x and is not the bar (V4_SCOPE.md §11.1)"),
            "laptop_rows": "pending-Brandon",
            "probe": "server/run-webgpu-sim-probe.ts",
            "dawn_readback": ("unmeasured on this VM — the Dawn-path "
                              "readback split (§11.2) is a laptop "
                              "measurement; pending-Brandon with the "
                              "GPU rows"),
        }
        results["notes"] = [
            "Kookabus STEP is test/external/kookabus-03-enclosure.step "
            "(2.0 MB). The 343 MB figure is the Kookabus JOB DIR "
            "(sim/delta.bin ~331 MB), not the STEP — the V4.2 note's "
            "'343 MB STEP' is a mislabel, corrected here.",
            "layout+toolplan is derived (plan wall minus classify "
            "wall), not directly measured — no CLI flag isolates it.",
        ]
        save(results)
    only = set(args.only.split(",")) if args.only else None
    for job in JOBS:
        if only and job["id"] not in only:
            continue
        existing = results["jobs"].get(job["id"])
        if args.resume and existing and existing.get("complete"):
            log(f"[{job['id']}] skipping (complete, --resume)")
            continue
        if existing and not existing.get("complete"):
            # Partial job from a killed run: wipe and redo it whole.
            shutil.rmtree(RUNS / "jobs" / job["id"], ignore_errors=True)
        log(f"[{job['id']}] starting")
        results["jobs"][job["id"]] = run_job(job, results)
        save(results)
    orient_stage(results)
    serve_roundtrip(results)
    zerodiff_proof(results)
    results["meta"]["ended_at"] = time.strftime("%Y-%m-%dT%H:%M:%S")
    save(results)
    log("BENCH DONE")


if __name__ == "__main__":
    main()
