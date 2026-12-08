"""Shared analysis and preview order: Demucs, RNNoise, then VST effects."""
from __future__ import annotations

from pathlib import Path
import tempfile


def process_preprocessing(source: Path, destination: Path, chain: list[dict], cancelled, progress,
                          noise_reduction: dict | None = None, *, vocal_enhancement: dict | None = None,
                          device: str = "cpu") -> dict:
    from .vst_host import VSTCancelled, process_chain
    source, destination = Path(source), Path(destination)
    if source.resolve() == destination.resolve() or (destination.exists() and source.samefile(destination)):
        raise ValueError("Audio preprocessing must preserve the original source file.")
    if noise_reduction is None and vocal_enhancement is None:
        return process_chain(source, destination, chain, cancelled, progress)
    destination.parent.mkdir(parents=True, exist_ok=True)
    if vocal_enhancement is not None:
        from .vocal_enhancement import enhance_vocals, validate_vocal_enhancement
        validate_vocal_enhancement(vocal_enhancement)
        if noise_reduction is None and not any(slot.get("enabled", True) for slot in chain):
            vocals = enhance_vocals(source, destination, device=device, cancelled=cancelled, progress=progress)
            return {**vocals, "vocalEnhancement": vocals, "plugins": [], "bypassed": False,
                    "totalReportedLatencySamples": 0, "compensatedLatencySamples": 0}

    count = 1 + int(vocal_enhancement is not None) + int(noise_reduction is not None)

    def step_progress(step):
        return lambda stage, fraction: progress(stage, (step + fraction) / count)

    # Each intermediate is app-owned. An incomplete stage is never promoted.
    with tempfile.TemporaryDirectory(prefix="audio-preprocess-", dir=destination.parent) as directory:
        reports = {}
        if vocal_enhancement is not None:
            vocals_path = Path(directory) / "vocals.wav"
            reports["vocalEnhancement"] = enhance_vocals(source, vocals_path, device=device,
                cancelled=cancelled, progress=step_progress(len(reports)))
            source = vocals_path
        if noise_reduction is not None:
            from .noise_reduction import denoise_rnnoise, validate_noise_reduction, NoiseReductionCancelled
            options = validate_noise_reduction(noise_reduction)
            denoised = Path(directory) / "denoised.wav"
            try:
                reports["noiseReduction"] = denoise_rnnoise(source, denoised, options["mix"], cancelled,
                    step_progress(len(reports)))
            except NoiseReductionCancelled as error:
                raise VSTCancelled("Audio preprocessing was cancelled.") from error
            source = denoised
        if cancelled():
            raise VSTCancelled("Audio preprocessing was cancelled.")
        report = process_chain(source, destination, chain, cancelled, step_progress(len(reports)))
        report.update(reports)
        report["bypassed"] = False
        report["warnings"] = [warning for stage in (*reports.values(), report) for warning in stage.get("warnings", [])]
        return report
