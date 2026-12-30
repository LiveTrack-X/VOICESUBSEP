"""Offline, paired evaluation of real, time-aligned Korean conversations.

Local evaluation only. No sample recordings, annotations or hypotheses are exported.
See docs/OVERLAP-EVALUATION.md for the pinned files and setup.
"""
from __future__ import annotations

import argparse
import gc
import json
import os
from pathlib import Path
import re
import sys
import time
import unicodedata

import numpy as np
from scipy.signal import resample_poly

ROOT = Path(__file__).resolve().parents[1]
RATE = 16000
DATA = "214-Hours-Korean-Full-Duplex-Multi-Channel-Speech-Dataset"


def clean(text):
    text = unicodedata.normalize("NFC", re.sub(r"\[/?OVERLAP/?\]", "", text))
    return "".join(c for c in text.casefold() if c.isalnum())


def character_errors(left, right):
    row = list(range(len(right) + 1))
    for i, a in enumerate(left, 1):
        nxt = [i]
        for j, b in enumerate(right, 1):
            nxt.append(min(row[j] + 1, nxt[-1] + 1, row[j - 1] + (a != b)))
        row = nxt
    return row[-1]


def assign(ref, hyp):
    return min((sum(character_errors(a, b) for a, b in zip(ref, order)), swapped)
               for order, swapped in [(hyp, False), (hyp[::-1], True)])


def si_sdr(ref, hyp):
    ref = ref.astype(np.float64) - ref.mean()
    hyp = hyp.astype(np.float64) - hyp.mean()
    target = ref * ((ref * hyp).sum() / max(1e-16, (ref ** 2).sum()))
    return float(10 * np.log10(max(1e-16, (target ** 2).sum()) /
                               max(1e-16, ((hyp - target) ** 2).sum())))


def score_audio(ref, hyp):
    mix = ref.mean(0)
    baseline = sum(si_sdr(a, mix) for a in ref) / 2
    score, swapped = max((sum(si_sdr(a, b) for a, b in zip(ref, order)) / 2, swapped)
                         for order, swapped in [(hyp, False), (hyp[::-1], True)])
    return {"swapped": swapped, "improvementDb": round(score - baseline, 4)}


def cases(root):
    import soundfile as sf
    for first in sorted((root / DATA).rglob("*_O1_phone.txt")):
        files = [first, first.with_name(first.name.replace("_O1_", "_O2_"))]
        rows = []
        for i, path in enumerate(files):
            for line in path.read_text(encoding="utf-8-sig").splitlines():
                if line.strip():
                    a, b, _, text = line.split("\t", 3)
                    rows.append((float(a), float(b), i, text))
        groups = []
        for a, b, i, text in sorted(rows):
            if not groups or a - groups[-1][1] > .15:
                groups.append([a, b, []])
            group = groups[-1]
            group[1] = max(group[1], b)
            group[2].append((a, b, i, text))
        for a, b, group in groups:
            if b - a > 14 or b - a < 1.8:
                continue
            utterances = [[x for x in group if x[2] == i] for i in range(2)]
            if not all(any("[OVERLAP/]" in row[3] for row in side) for side in utterances):
                continue
            start, end = round(a * 24000) - 2400, round(b * 24000) + 2400
            both = np.ones(end - start, dtype=bool)
            for side in utterances:
                mask = np.zeros_like(both)
                for left, right, *_ in side:
                    mask[round(left * 24000) - start:round(right * 24000) - start] = True
                both &= mask
            overlap = float(both.mean() * len(both) / 24000)
            if overlap < .35:
                continue
            refs = []
            for path in files:
                audio, sr = sf.read(path.with_suffix(".wav"), start=start, stop=end, dtype="float32")
                if sr != 24000 or audio.ndim != 1 or len(audio) != end - start:
                    raise ValueError("Expected synchronized mono 24 kHz files")
                refs.append(resample_poly(audio, 2, 3))
            refs = np.stack(refs)
            # Count joint 20 ms frames at least -45 dBFS and within 25 dB of each
            # microphone's 95th percentile. Avoid counting annotated pauses as speech.
            count = len(refs[0]) // 320
            level = (refs[:, :count * 320].reshape(2, count, 320) ** 2).mean(2)
            active = level > np.maximum(10 ** -4.5, np.quantile(level, .95, axis=1)[:, None] * 10 ** -2.5)
            joint = active.all(axis=0) & both[240::480][:count]
            if joint.sum() < 8:
                continue
            truth = [clean("".join(x[3] for x in side)) for side in utterances]
            if all(truth):
                yield ({"pair": first.stem[:9], "start24k": start, "end24k": end,
                        "overlapSeconds": round(overlap, 4), "jointSeconds": round(float(joint.sum()) * .02, 4),
                        "characters": sum(map(len, truth))}, refs, truth)


def summarize(report):
    """Accept complete paired runs only. Weight characters, not utterances."""
    rows = report["cases"]
    keys = {(r["pair"], r["start24k"], r["end24k"]) for r in rows}
    if not rows or len(rows) != len(keys) or any(
        key not in r for r in rows for key in ("mossformer2", "sepformer", "mixedErrors", "referenceErrors")
    ):
        raise ValueError("Expected distinct, complete paired measurements")

    def group(items):
        characters = sum(r["characters"] for r in items)
        if characters <= 0:
            raise ValueError("Missing reference text")

        def cer(errors):
            return round(100 * errors / characters, 2)

        mixed = sum(r["mixedErrors"] for r in items)
        reference = sum(r["referenceErrors"] for r in items)
        result = {
            "windows": len(items), "characters": characters,
            "seconds": round(sum(r["end24k"] - r["start24k"] for r in items) / 24000, 3),
            "annotatedOverlapSeconds": round(sum(r["overlapSeconds"] for r in items), 3),
            "jointActivitySeconds": round(sum(r["jointSeconds"] for r in items), 3),
            "mixed": {"errors": mixed, "cpCerPercent": cer(mixed)},
            "separateMics": {"errors": reference, "cerPercent": cer(reference)},
        }
        for name in ("sepformer", "mossformer2"):
            model = [r[name] for r in items]
            errors = sum(m["errors"] for m in model)
            result[name] = {
                "errors": errors, "cpCerPercent": cer(errors),
                "audioAssignedCerPercent": cer(sum(m["audioAssignedErrors"] for m in model)),
                "medianSiSdrGainDb": round(float(np.median([m["improvementDb"] for m in model])), 3),
                "negativeSiSdrGain": sum(m["improvementDb"] < 0 for m in model),
                "bothNonempty": sum(m["bothNonempty"] for m in model),
                "identicalStreamsText": sum(m["identical"] for m in model),
                "medianSeparationSeconds": round(float(np.median([m["seconds"] for m in model])), 3),
                "worseThanMixText": sum(r[name]["errors"] > r["mixedErrors"] for r in items),
            }
        diff = [r["mossformer2"]["errors"] - r["sepformer"]["errors"] for r in items]
        result["mossWinsTiesLosses"] = [sum(d < 0 for d in diff), diff.count(0), sum(d > 0 for d in diff)]
        return result

    return {"threads": report["threads"], "overall": group(rows),
            "byConversation": {k: group([r for r in rows if r["pair"] == k]) for k in sorted({r["pair"] for r in rows})},
            "byJointActivity": {k: group(values) for k, values in [
                ("below500ms", [r for r in rows if r["jointSeconds"] < .5]),
                ("atLeast500ms", [r for r in rows if r["jointSeconds"] >= .5])] if values}}


def load_moss(root, torch):
    from voicesubsep import mossformer, overlap_model_cache as cache
    path = root / "MossFormer2_SS_16K" / mossformer.CHECKPOINT
    if not cache.valid_checkpoint(path, mossformer.MANIFEST):
        raise ValueError("Invalid MossFormer2 weights")
    _, model = mossformer.load_separator(path, lambda: False)

    def separate(mix):
        power = mix ** 2
        scale = 10 ** (-25 / 20) / float(np.sqrt(power[power > power.mean()].mean()))
        with torch.inference_mode():
            # One pass per short utterance to preserve the output permutation.
            out = model(torch.from_numpy(mix * scale).unsqueeze(0))
        return torch.stack([y.reshape(-1) for y in out]).numpy() / scale
    return separate


def load_sep(root, torch):
    from voicesubsep.overlap_recovery import _load_separator
    from voicesubsep import overlap_model_cache as cache
    path = root / "sepformer-wsj02mix"
    if not all(cache.valid_file(path / name, name) for name in cache.FILES):
        raise ValueError("Invalid SepFormer weights")
    _, model = _load_separator(path, lambda: False)

    def separate(mix):
        down = resample_poly(mix, 1, 2)
        with torch.inference_mode():
            streams = model.separate_batch(torch.from_numpy(down).unsqueeze(0))[0].numpy().T
        return resample_poly(streams, 2, 1, axis=1)[:, :len(mix)]
    return separate


def benchmark(root, result_path, threads, limit):
    os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1")
    sys.path.insert(0, str(ROOT / "backend"))
    import torch
    from faster_whisper import WhisperModel
    from itertools import islice
    from voicesubsep.model_cache import _complete_model
    if not _complete_model(root / "faster-whisper-small", "small"):
        raise ValueError("Missing local Whisper small files")
    torch.set_num_threads(threads)
    model = WhisperModel(str(root / "faster-whisper-small"), device="cpu", compute_type="int8",
                         local_files_only=True, cpu_threads=threads)

    def transcribe(audio):
        rows, _ = model.transcribe(np.ascontiguousarray(audio, dtype=np.float32), language="ko",
            task="transcribe", word_timestamps=True, multilingual=False, vad_filter=False,
            condition_on_previous_text=False, beam_size=5)
        return clean("".join(row.text for row in rows))

    samples = list(islice(cases(root), limit))
    if not samples:
        raise RuntimeError("No eligible sample pairs")
    print(len(samples), "cases", flush=True)
    report = {"threads": threads, "cases": [info for info, _, _ in samples]}
    for name, loader in [("sepformer", load_sep), ("mossformer2", load_moss)]:
        run = loader(root, torch)
        run(samples[0][1].mean(0))
        print(name, "ready", flush=True)
        for index, (info, refs, text) in enumerate(samples):
            mix = refs.mean(0)
            start = time.monotonic()
            out = run(mix)
            seconds = time.monotonic() - start
            if out.shape != refs.shape or not np.isfinite(out).all():
                raise ValueError(str((name, out.shape, refs.shape)))
            stats = score_audio(refs, out)
            stats["seconds"] = round(seconds, 4)
            out *= min(1.0, .999 / max(1e-8, float(np.abs(out).max())))
            hyp = [transcribe(y) for y in out]
            stats["errors"], _ = assign(text, hyp)
            ordered = hyp[::-1] if stats["swapped"] else hyp
            stats["audioAssignedErrors"] = sum(character_errors(a, b) for a, b in zip(text, ordered))
            stats["bothNonempty"] = all(hyp)
            stats["identical"] = bool(hyp[0]) and hyp[0] == hyp[1]
            info[name] = stats
            if "mixedErrors" not in info:
                info["mixedErrors"] = assign(text, [transcribe(mix), ""])[0]
                info["referenceErrors"] = sum(character_errors(a, transcribe(y)) for a, y in zip(text, refs))
            print(name, index + 1, stats["improvementDb"], stats["errors"], info["characters"], flush=True)
            result_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        del run
        gc.collect()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", nargs="?", type=Path)
    parser.add_argument("--summarize", action="store_true", help="Read completed report without loading models")
    parser.add_argument("report", type=Path)
    parser.add_argument("--threads", type=int, default=2)
    parser.add_argument("--limit", type=int)
    args = parser.parse_args()
    if not args.summarize:
        if not args.root or args.threads <= 0 or (args.limit is not None and args.limit <= 0):
            parser.error("Provide a local evaluation root and positive thread/window limits")
        if args.report.exists():
            parser.error("Choose a new report file to keep earlier measurements")
        benchmark(args.root.resolve(), args.report, args.threads, args.limit)
    print(json.dumps(summarize(json.loads(args.report.read_text(encoding="utf-8"))), indent=2))
