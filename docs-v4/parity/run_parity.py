#!/usr/bin/env python3
"""Parity diff runner (V4_SCOPE.md §12.1) — scaffolded by V4.1, run to
green by V4.14.

Compares two job dirs (reference = Python build, candidate = a second
run — today another Python run, later the TS build) and reports, per
output, whether they match within the stated tolerances. It asserts
tool calls and values, never prose.

Tolerances (§12.1):
  job.json / manifest.json   identical ignoring created_at, job_id,
                             timestamps, and output paths (V2.5/V2.8
                             normalisation)
  DXF                        identical canonical signature (never
                             bytes — mldxf_dxf.py)
  manifest.txt, report.md    identical modulo timestamps/paths
  toolpaths section          byte-identical (canonical JSON bytes)
  posted G-code (per post)   byte-identical
  sim verification verdicts  identical (pass/fail + gouge/missed
                             numbers)
  guides placement + balance identical placement; balance numbers
                             within 1e-9 relative
  cut-time estimates +       within 1e-9 relative (per-layer estimates
  motion times               and motion_time_s); plan total_seconds
                             exact (it is the §4 number)
  plan totals / layout /     exact
  material
  sim/delta.bin              byte-identical (deterministic bytes,
                             sim_seek.md)

Usage (under the repo venv python — the DXF probe needs ezdxf):
  python docs-v4/parity/run_parity.py --reference <job-dir-A> \\
      --candidate <job-dir-B> [--json-out report.json]
Exit code = number of failed checks (0 = all pass).
"""
import argparse
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
TOL = 1e-9
TIMESTAMP_RE = re.compile(
    r"\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})?")
NONDETERMINISTIC_SUFFIXES = (".dxf", ".step")
CHECKS = []


def check(name, rule, verdict, detail=""):
    CHECKS.append({"name": name, "rule": rule, "verdict": verdict,
                   "detail": detail})
    mark = {"pass": "PASS", "fail": "FAIL", "skip": "SKIP"}[verdict]
    print(f"  {mark} {name}: {detail or rule}", flush=True)


def rel_close(a, b, tol=TOL):
    if a == b:
        return True
    denom = max(abs(a), abs(b))
    return denom != 0 and abs(a - b) / denom <= tol


def walk_tol(a, b, path="$"):
    """Tolerant deep compare: numbers within 1e-9 relative, everything
    else exact. Returns a list of mismatch descriptions."""
    out = []
    if isinstance(a, dict) and isinstance(b, dict):
        if set(a) != set(b):
            out.append(f"{path}: keys differ "
                       f"({sorted(set(a) - set(b))} vs "
                       f"{sorted(set(b) - set(a))})")
            return out
        for k in a:
            out += walk_tol(a[k], b[k], f"{path}.{k}")
    elif isinstance(a, list) and isinstance(b, list):
        if len(a) != len(b):
            out.append(f"{path}: length {len(a)} vs {len(b)}")
            return out
        for i, (x, y) in enumerate(zip(a, b)):
            out += walk_tol(x, y, f"{path}[{i}]")
    elif isinstance(a, (int, float)) and isinstance(b, (int, float)) \
            and not isinstance(a, bool) and not isinstance(b, bool):
        if not rel_close(a, b):
            out.append(f"{path}: {a!r} vs {b!r} (outside 1e-9)")
    elif a != b:
        out.append(f"{path}: {a!r} vs {b!r}")
    return out


def walk_exact(a, b, path="$"):
    out = []
    if isinstance(a, dict) and isinstance(b, dict):
        if set(a) != set(b):
            out.append(f"{path}: keys differ")
            return out
        for k in a:
            out += walk_exact(a[k], b[k], f"{path}.{k}")
    elif isinstance(a, list) and isinstance(b, list):
        if len(a) != len(b):
            out.append(f"{path}: length {len(a)} vs {len(b)}")
            return out
        for i, (x, y) in enumerate(zip(a, b)):
            out += walk_exact(x, y, f"{path}[{i}]")
    elif a != b:
        out.append(f"{path}: {a!r} vs {b!r}")
    return out


def normalize(obj, paths):
    """Drop/blank the run-specific fields (§12.1): created_at, job_id,
    any key ending in _at, and output paths."""
    if isinstance(obj, dict):
        out = {}
        for k, v in obj.items():
            if k in ("created_at", "job_id"):
                continue
            if k.endswith("_at"):
                continue
            out[k] = normalize(v, paths)
        return out
    if isinstance(obj, list):
        return [normalize(v, paths) for v in obj]
    if isinstance(obj, str):
        for p in paths:
            if p:
                obj = obj.replace(p, "<job-dir>")
        return obj
    return obj


def blank_text(data: bytes, paths):
    text = data.decode("utf-8", "replace")
    for p in paths:
        if p:
            text = text.replace(p, "<job-dir>")
    return TIMESTAMP_RE.sub("<time>", text).encode()


def dxf_signature(path):
    r = subprocess.run([sys.executable, str(REPO / "mldxf_dxf.py"),
                        str(path)], capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError(f"dxf signature failed for {path}: "
                           f"{r.stderr[-200:]}")
    return r.stdout.strip()


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def blank_step(data: bytes):
    lines = data.decode("utf-8", "replace").splitlines()
    lines = [re.sub(r"^FILE_NAME\('Open CASCADE Shape Model','[^']*'",
                    "FILE_NAME('Open CASCADE Shape Model','<time>'", ln)
            for ln in lines]
    return "\n".join(lines).encode()


def compare_files(ref_dir, cand_dir):
    """Per-file comparison by kind; returns (failures, skips)."""
    ref_files = {str(p.relative_to(ref_dir)) for p in ref_dir.rglob("*")
                 if p.is_file()}
    cand_files = {str(p.relative_to(cand_dir)) for p in cand_dir.rglob("*")
                  if p.is_file()}
    # job.json / manifest.json are compared structurally, not here.
    skip_names = {"job.json", "manifest.json"}
    for name in sorted(ref_files | cand_files):
        if name in skip_names:
            continue
        if name not in ref_files:
            check(f"file:{name}", "present in both dirs", "fail",
                  "only in candidate")
            continue
        if name not in cand_files:
            check(f"file:{name}", "present in both dirs", "fail",
                  "only in reference")
            continue
        rp, cp = ref_dir / name, cand_dir / name
        suffix = Path(name).suffix.lower()
        try:
            if suffix == ".dxf":
                rs, cs = dxf_signature(rp), dxf_signature(cp)
                check(f"file:{name}", "DXF canonical signature",
                      "pass" if rs == cs else "fail",
                      f"signature {rs[:12]} vs {cs[:12]}"
                      if rs != cs else f"signature {rs[:12]}")
            elif suffix == ".nc":
                rs, cs = sha(rp), sha(cp)
                check(f"file:{name}", "G-code byte-identical",
                      "pass" if rs == cs else "fail",
                      f"sha {rs[:12]} vs {cs[:12]}"
                      if rs != cs else f"sha {rs[:12]}")
            elif suffix in (".txt", ".md"):
                paths = [str(ref_dir), str(cand_dir)]
                rb, cb = blank_text(rp.read_bytes(), paths), \
                    blank_text(cp.read_bytes(), paths)
                check(f"file:{name}", "identical modulo timestamps/paths",
                      "pass" if rb == cb else "fail",
                      "blanked bytes differ" if rb != cb else "identical")
            elif suffix == ".bin":
                rs, cs = sha(rp), sha(cp)
                check(f"file:{name}", "byte-identical (deterministic)",
                      "pass" if rs == cs else "fail",
                      f"sha {rs[:12]} vs {cs[:12]}"
                      if rs != cs else f"sha {rs[:12]}")
            elif suffix == ".step":
                rb, cb = blank_step(rp.read_bytes()), \
                    blank_step(cp.read_bytes())
                check(f"file:{name}", "identical modulo FILE_NAME time",
                      "pass" if rb == cb else "fail",
                      "blanked bytes differ" if rb != cb else "identical")
            elif suffix == ".json":
                rj = json.loads(rp.read_text())
                cj = json.loads(cp.read_text())
                paths = [str(ref_dir), str(cand_dir)]
                rj = normalize(rj, paths)
                cj = normalize(cj, paths)
                diffs = walk_exact(rj, cj)
                check(f"file:{name}", "JSON identical modulo run fields",
                      "pass" if not diffs else "fail",
                      "; ".join(diffs[:3]) if diffs else "identical")
            else:
                rs, cs = sha(rp), sha(cp)
                check(f"file:{name}", "byte-identical",
                      "pass" if rs == cs else "fail",
                      f"sha {rs[:12]} vs {cs[:12]}"
                      if rs != cs else f"sha {rs[:12]}")
        except Exception as e:
            check(f"file:{name}", "comparable", "fail", f"error: {e}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--reference", required=True)
    ap.add_argument("--candidate", required=True)
    ap.add_argument("--json-out", default=None)
    args = ap.parse_args()
    ref_dir = Path(args.reference).resolve()
    cand_dir = Path(args.candidate).resolve()
    ref_job = json.loads((ref_dir / "job.json").read_text())
    cand_job = json.loads((cand_dir / "job.json").read_text())
    paths = [str(ref_dir), str(cand_dir)]

    # manifest.json is a byte-identical copy of job.json (V3.2).
    for label, d in (("reference", ref_dir), ("candidate", cand_dir)):
        same = (d / "manifest.json").read_bytes() == \
            (d / "job.json").read_bytes()
        check(f"manifest_is_job_json[{label}]",
              "manifest.json byte-identical to job.json",
              "pass" if same else "fail",
              "identical" if same else "manifest.json != job.json")

    # job.json, normalised (§12.1), compared exactly except the
    # numeric fields that carry the 1e-9 tolerance (handled below).
    rj = normalize(ref_job, paths)
    cj = normalize(cand_job, paths)
    # Split out the tolerance-governed subtrees, compare the rest
    # exactly, then compare those subtrees with the tolerance.
    tol_paths = [("tool_plan",), ("toolpaths", "motion_time_s")]
    r_rest, c_rest = rj, cj
    for subtree in (("tool_plan",), ("toolpaths",)):
        r_rest = _without(r_rest, subtree)
        c_rest = _without(c_rest, subtree)
    diffs = walk_exact(r_rest, c_rest)
    check("job_json_normalized",
          "identical ignoring created_at, job_id, timestamps, paths",
          "pass" if not diffs else "fail",
          "; ".join(diffs[:5]) if diffs else "identical")
    # tool_plan: total_seconds exact (§4 number); the rest within 1e-9.
    rp, cp = rj.get("tool_plan") or {}, cj.get("tool_plan") or {}
    total_diffs = []
    for i, (rplan, cplan) in enumerate(
            zip(rp.get("plans", []), cp.get("plans", []))):
        if rplan.get("total_seconds") != cplan.get("total_seconds"):
            total_diffs.append(
                f"plans[{i}].total_seconds: "
                f"{rplan.get('total_seconds')} vs "
                f"{cplan.get('total_seconds')} (must be exact)")
    if len(rp.get("plans", [])) != len(cp.get("plans", [])):
        total_diffs.append("plan count differs")
    check("plan_totals_exact", "plan total_seconds exact (§4 number)",
          "pass" if not total_diffs else "fail",
          "; ".join(total_diffs) if total_diffs else "identical")
    td = walk_tol(rp, cp)
    # walk_tol already covers total_seconds (exact-equal passes it);
    # report the tolerance verdict on the rest.
    check("cuttime_estimates_1e-9",
          "cut-time estimates within 1e-9 relative",
          "pass" if not td else "fail",
          "; ".join(td[:5]) if td else "within tolerance")
    # toolpaths section: byte-identical (canonical JSON bytes).
    rtp = json.dumps(rj.get("toolpaths"), sort_keys=True,
                     separators=(",", ":")).encode()
    ctp = json.dumps(cj.get("toolpaths"), sort_keys=True,
                     separators=(",", ":")).encode()
    check("toolpaths_bytes", "toolpaths section byte-identical",
          "pass" if rtp == ctp else "fail",
          "identical" if rtp == ctp else
          f"canonical bytes differ ({len(rtp)} vs {len(ctp)})")
    # motion time within 1e-9.
    rm = (rj.get("toolpaths") or {}).get("motion_time_s")
    cm = (cj.get("toolpaths") or {}).get("motion_time_s")
    ok = (rm is None and cm is None) or (
        isinstance(rm, (int, float)) and isinstance(cm, (int, float))
        and rel_close(rm, cm))
    check("motion_time_1e-9", "motion_time_s within 1e-9 relative",
          "pass" if ok else "fail", f"{rm} vs {cm}")
    # sim verdicts: normalised sim dict, exact.
    rs, cs = rj.get("sim"), cj.get("sim")
    if rs is None and cs is None:
        check("sim_verdicts", "sim section identical", "skip",
              "no sim section on either side")
    else:
        diffs = walk_exact(rs or {}, cs or {})
        check("sim_verdicts", "identical verdict + gouge/missed numbers",
              "pass" if not diffs else "fail",
              "; ".join(diffs[:5]) if diffs else "identical")
    # guides: placement exact, balance within 1e-9.
    rw, cw = rj.get("workholding") or {}, cj.get("workholding") or {}
    if not rw and not cw:
        check("guides", "placement + balance", "skip",
              "no workholding on either side")
    else:
        rplace = {k: v for k, v in rw.items() if k != "balance"}
        cplace = {k: v for k, v in cw.items() if k != "balance"}
        diffs = walk_exact(rplace, cplace)
        check("guides_placement", "identical placement",
              "pass" if not diffs else "fail",
              "; ".join(diffs[:5]) if diffs else "identical")
        bd = walk_tol(rw.get("balance") or {}, cw.get("balance") or {})
        check("guides_balance_1e-9", "balance within 1e-9 relative",
              "pass" if not bd else "fail",
              "; ".join(bd[:5]) if bd else "within tolerance")
    # Per-file comparison (DXF by signature, .nc by bytes, .txt/.md
    # modulo timestamps/paths, delta.bin by bytes, .step modulo
    # FILE_NAME time, other JSON normalised).
    compare_files(ref_dir, cand_dir)

    fails = sum(1 for c in CHECKS if c["verdict"] == "fail")
    passes = sum(1 for c in CHECKS if c["verdict"] == "pass")
    skips = sum(1 for c in CHECKS if c["verdict"] == "skip")
    print(f"PARITY: {passes} pass, {fails} fail, {skips} skip", flush=True)
    if args.json_out:
        Path(args.json_out).write_text(json.dumps(
            {"reference": str(ref_dir), "candidate": str(cand_dir),
             "pass": passes, "fail": fails, "skip": skips,
             "checks": CHECKS}, indent=2))
    return fails


def _without(d, keys):
    """Dict copy with the nested key path removed."""
    if not keys:
        return d
    if not isinstance(d, dict):
        return d
    out = dict(d)
    k = keys[0]
    if len(keys) == 1:
        out.pop(k, None)
    elif k in out:
        out[k] = _without(out[k], keys[1:])
    return out


if __name__ == "__main__":
    sys.exit(main())
