"""Check which Korean overlap windows the application's full-file detector reaches.

Use the same sample root as compare_korean_overlap.py and an existing app-local
Nemotron cache. No transcript or audio appears in the report.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import sys
import tempfile

import numpy as np

from compare_korean_overlap import cases, DATA, ROOT

RATE = 24000


def coverage(info, labels, windows, duration):
    """Count only speaker-label intersections, including disjoint utterances."""
    a, b = info["start24k"], info["end24k"]

    def mask(spans):
        values = np.zeros(b - a, dtype=bool)
        for left, right in spans:
            i, j = max(a, round(left * RATE)), min(b, round(right * RATE))
            if j > i:
                values[i - a:j - a] = True
        return values

    both = mask(labels[0]) & mask(labels[1])
    if abs(both.sum() / RATE - info["overlapSeconds"]) > .0001:
        raise ValueError("Labels and evaluation windows disagree")
    detected = mask((w["start"], w["end"]) for w in windows)
    # Only report context separately. Padding is not additional detection.
    def reviewable():
        for w in windows:
            if len(w.get("speakerIds", ())) > 2 or duration < 2:
                continue
            left = min(duration - 2, max(0., w["start"] - 1))
            yield left, min(duration, left + 20, max(left + 2, w["end"] + 1))

    return {"detectedSec": round(float((detected & both).sum()) / RATE, 4),
            "reviewableSec": round(float((mask(reviewable()) & both).sum()) / RATE, 4)}


def measure(root: Path, threads: int):
    os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1")
    sys.path.insert(0, str(ROOT / "backend"))
    import soundfile as sf
    import torch
    from voicesubsep import inference, model_cache

    torch.set_num_threads(threads)
    samples = [info for info, _, _ in cases(root)]
    if not samples:
        raise ValueError("No eligible paired samples")
    report = {"model": "nvidia/Nemotron-3-Diarization", "revision": model_cache.NEMOTRON_REVISION,
              "threads": threads, "conversations": {}, "cases": []}
    for first in sorted((root / DATA).rglob("*_O1_phone.txt")):
        pair = first.stem[:9]
        group = [info for info in samples if info["pair"] == pair]
        if not group:
            continue
        if pair in report["conversations"]:
            raise ValueError("Ambiguous conversation names")
        second = first.with_name(first.name.replace("_O1_", "_O2_"))
        files = (first, second)
        labels = []
        for path in files:
            rows = (line.split("\t", 3) for line in path.read_text(encoding="utf-8-sig").splitlines() if line.strip())
            labels.append([(float(start), float(end)) for start, end, _, _ in rows])
        with tempfile.TemporaryDirectory() as work:
            source, mono = Path(work) / "source.wav", Path(work) / "mono.wav"
            with sf.SoundFile(first.with_suffix(".wav")) as one, sf.SoundFile(second.with_suffix(".wav")) as two:
                if one.samplerate != RATE or two.samplerate != RATE or len(one) != len(two) or one.channels != 1 or two.channels != 1:
                    raise ValueError("Expected synchronized pairs")
                with sf.SoundFile(source, "w", samplerate=RATE, channels=1, subtype="PCM_16") as output:
                    for block in one.blocks(blocksize=RATE * 10, dtype="float32"):
                        output.write((block + two.read(len(block), dtype="float32")) * .5)
            duration, _ = inference._extract_audio(source, 0, mono, lambda: False)
            segments = inference._diarize(mono, device="cpu", progress=lambda *args: None, cancelled=lambda: False)
            result = inference.build_result([], segments, duration=duration, speaker_count=2, mode="standard")
        windows = result.get("overlapReview", {}).get("ranges", [])
        entry = {"sourceSeconds": round(duration, 3), "detectedSpeakers": len(result["speakers"]),
                 "queue": len(windows), "shorterThan250ms": sum(w["end"] - w["start"] < .25 for w in windows),
                 "twoSpeakers": sum(len(w["speakerIds"]) == 2 for w in windows)}
        report["conversations"][pair] = entry
        print(pair, entry, flush=True)
        for info in group:
            report["cases"].append({**info, **coverage(info, labels, windows, duration)})
    if len(report["cases"]) != len(samples):
        raise ValueError("Missing measurements")
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("report", type=Path)
    parser.add_argument("--threads", type=int, default=2)
    args = parser.parse_args()
    if args.threads < 1 or args.report.exists():
        parser.error("Choose a new report file and positive CPU thread count")
    measured = measure(args.root.resolve(), args.threads)
    with args.report.open("x", encoding="utf-8") as output:
        json.dump(measured, output, indent=2)
        output.write("\n")
    for field in ("detectedSec", "reviewableSec"):
        print(field, sum(row[field] >= .1 for row in measured["cases"]), "of", len(measured["cases"]))
