"""Measure local VOICESUBSEP playback with a generated caption project in an isolated profile.

Requires the development dependencies, Electron, FFprobe and psutil. Use a local
test video. See docs/PLAYBACK-051.md for the procedure and limits.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import secrets
import socket
import statistics
import subprocess
import sys
import tempfile
import threading
import time

ROOT = Path(__file__).resolve().parents[1]


def cpu_window(samples, start, end, logical_cpus):
    """Use comparable adjacent process sets so exited children cannot subtract CPU time."""
    rows = [s for s in samples if start <= s[0] <= end]
    seconds = 0.
    cpu = 0.
    for (t0, _, a), (t1, _, b) in zip(rows, rows[1:]):
        if t1 <= t0 or a.keys() != b.keys() or any(b[k] < a[k] for k in a):
            continue
        seconds += (t1 - t0) / 1000
        cpu += sum(b[k] - a[k] for k in a)
    if not seconds:
        raise ValueError("Not enough comparable CPU samples")
    return {"appCpuPercent": round(cpu * 100 / seconds / logical_cpus, 3),
            "systemCpuPercent": round(statistics.mean(s[1] for s in rows), 3),
            "sampledSeconds": round(seconds, 3)}


def run_electron(args, work, url, seconds):
    import psutil

    electron = ROOT / "node_modules" / "electron" / "dist" / "electron.exe"
    profile = work / "profile"
    env = {k: v for k, v in os.environ.items()
           if k not in ("ELECTRON_RUN_AS_NODE", "NODE_OPTIONS", "NODE_PATH", "ELECTRON_EXTRA_LAUNCH_ARGS")}
    env.update(PLAYBACK_TEST_PROFILE=str(profile), PLAYBACK_TEST_URL=url)
    (work / "config.json").write_text(json.dumps({
        "source": str(args.video.resolve()), "duration": seconds, "frames": args.frames,
        "reverse": args.reverse, "wave": args.wave, "zooms": args.zooms,
    }), encoding="utf-8")
    parent = psutil.Process()
    cpus = psutil.cpu_count()
    samples = []
    psutil.cpu_percent()
    with subprocess.Popen([str(electron), str(Path(__file__).with_name("playback-trial.cjs").resolve())],
                          cwd=work, env=env, creationflags=subprocess.CREATE_NO_WINDOW) as child:
        try:
            deadline = time.monotonic() + 1200
            processes = []
            refresh = 0.
            while child.poll() is None:
                if time.monotonic() > deadline:
                    raise TimeoutError("Playback test timed out")
                if time.monotonic() >= refresh:
                    processes = [parent, *parent.children(recursive=True)]
                    refresh = time.monotonic() + 1
                totals = {}
                for proc in processes:
                    try:
                        times = proc.cpu_times()
                        totals[(proc.pid, proc.create_time())] = times.user + times.system
                    except psutil.NoSuchProcess:
                        continue
                samples.append((round(time.time() * 1000), psutil.cpu_percent(), totals))
                time.sleep(.15)
            if child.returncode:
                raise RuntimeError(f"Electron test exited with {child.returncode}")
        finally:
            if child.poll() is None:
                child.terminate()
    report = json.loads((work / "result.json").read_text(encoding="utf-8"))
    report["logicalCpus"] = cpus
    for trial in report["trials"]:
        trial.update(cpu_window(samples, trial["startWall"], trial["endWall"], cpus))
    return report


def benchmark(args):
    from fastapi.staticfiles import StaticFiles
    import uvicorn

    raw = subprocess.check_output(["ffprobe", "-v", "error", "-protocol_whitelist", "file,pipe",
        "-show_entries", "format=duration", "-of", "json", str(args.video.resolve())])
    seconds = round(float(json.loads(raw)["format"]["duration"]))
    if not 600 <= seconds <= 28800:
        raise ValueError("Use a test video between ten minutes and eight hours")
    with tempfile.TemporaryDirectory(prefix="voicesubsep-playback-") as folder:
        work = Path(folder)
        os.environ.update(LOCALAPPDATA=str(work / "local"), HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1")
        sys.path.insert(0, str(args.backend.resolve()))
        from voicesubsep.app import create_app

        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        url = f"http://127.0.0.1:{port}"
        app = create_app(data_dir=work / "data", desktop_token=secrets.token_hex(32),
                         allowed_origins={url, "voicesubsep://app"})
        app.mount("/", StaticFiles(directory=args.web.resolve(), html=True), name="static")
        server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error"))
        thread = threading.Thread(target=server.run, daemon=True)
        thread.start()
        try:
            deadline = time.monotonic() + 30
            while not server.started:
                if not thread.is_alive() or time.monotonic() > deadline:
                    raise RuntimeError("Local benchmark server did not start")
                time.sleep(.05)
            result = run_electron(args, work, url, seconds)
            result["backendVersion"] = app.version
            return result
        finally:
            server.should_exit = True
            thread.join(timeout=10)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("video", type=Path, help="Generated local test fixture")
    parser.add_argument("report", type=Path, help="New file for the measurements")
    parser.add_argument("--web", type=Path, default=ROOT / "dist")
    parser.add_argument("--backend", type=Path, default=ROOT / "backend")
    parser.add_argument("--frames", type=int, default=240)
    parser.add_argument("--zooms", nargs="+", default=["s300", "64", "s10"], choices=["s300", "64", "s10"])
    parser.add_argument("--wave", action="store_true", help="Load the waveform before measuring")
    parser.add_argument("--reverse", action="store_true")
    options = parser.parse_args()
    if os.name != "nt" or not options.video.is_file() or not (options.web / "index.html").is_file():
        parser.error("Run on Windows with a local video and built editor")
    if not 120 <= options.frames <= 5400 or options.report.exists():
        parser.error("Choose 120–5400 frames and a new report path")
    result = benchmark(options)
    with options.report.open("x", encoding="utf-8") as output:
        json.dump(result, output, ensure_ascii=False, indent=2, allow_nan=False)
        output.write("\n")
    for trial in result["trials"]:
        print(trial["zoom"], trial["move"], "app CPU", trial["appCpuPercent"],
              "p95 ms", trial["p95Ms"], "dropped", trial["dropped"])
