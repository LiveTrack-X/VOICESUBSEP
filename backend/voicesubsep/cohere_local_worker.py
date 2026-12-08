"""Run Cohere's native ASR and alignment in the separate local Python environment."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import wave


SAMPLE_RATE = 16000
CONTEXT_FRAMES = SAMPLE_RATE
CORE_FRAMES = 28 * SAMPLE_RATE
TRANSFORMERS_VERSION = "5.27.0"


def windows(total_frames: int):
    """Use one second of context on either side and stay below the model's 35-second limit."""
    for start in range(0, total_frames, CORE_FRAMES):
        end = min(total_frames, start + CORE_FRAMES)
        yield max(0, start - CONTEXT_FRAMES), min(total_frames, end + CONTEXT_FRAMES), start, end


def run(source: Path, model_path: Path, output: Path, language: str, device_name: str) -> None:
    import numpy as np
    import torch
    import transformers

    if transformers.__version__ != TRANSFORMERS_VERSION:
        raise RuntimeError("The separate Cohere environment needs the pinned Transformers version.")
    device = torch.device(device_name)
    if device.type == "cuda" and not torch.cuda.is_available():
        raise RuntimeError("CUDA is unavailable in the Cohere runtime. Select CPU or prepare its CUDA runtime.")
    dtype = torch.bfloat16 if device.type == "cuda" and torch.cuda.is_bf16_supported() else torch.float32
    if device.type == "cpu":
        torch.set_num_threads(min(8, torch.get_num_threads()))
    processor = transformers.AutoProcessor.from_pretrained(model_path, local_files_only=True, trust_remote_code=False)
    model = transformers.AutoModelForSpeechSeq2Seq.from_pretrained(
        model_path, local_files_only=True, trust_remote_code=False, use_safetensors=True, dtype=dtype,
    ).to(device).eval()
    chosen_language = None if language == "auto" else language
    with wave.open(str(source), "rb") as stream, torch.inference_mode():
        for index, (read_start, read_end, _, _) in enumerate(windows(stream.getnframes())):
            stream.setpos(read_start)
            raw = stream.readframes(read_end - read_start)
            if len(raw) != 2 * (read_end - read_start):
                raise RuntimeError("The full audio window could not be read.")
            # Normalize only PCM units. The input is extracted as 16 kHz mono in the host.
            samples = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
            if len(samples) < SAMPLE_RATE // 10:
                samples = np.pad(samples, (0, SAMPLE_RATE // 10 - len(samples)))
            inputs = processor.apply_transcription_request(
                samples, language=chosen_language, transcript_mode="verbatim",
            ).to(device, dtype=dtype)
            generated = model.generate(**inputs, return_alignment_logits=True)
            transcripts = processor.decode(generated.sequences, skip_special_tokens=True)
            result = {"text": "", "words": []}
            if any(text.strip() for text in transcripts):
                aligned = processor.align_word_timestamps(
                    transcripts, generated.alignment_logits, inputs["attention_mask"], language=chosen_language,
                    audio_chunk_index=inputs["audio_chunk_index"],
                )[0]
                result = {"text": aligned["text"], "words": [
                    {"word": word["text"], "start": word["timestamp"][0], "end": word["timestamp"][1]}
                    for word in aligned["chunks"]
                ]}
            staging = output / f"{index}.tmp"
            staging.write_text(json.dumps(result, ensure_ascii=False, allow_nan=False), encoding="utf-8")
            staging.replace(output / f"{index}.json")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("model", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("language")
    parser.add_argument("device", choices=("cpu", "cuda"))
    args = parser.parse_args()
    run(args.source, args.model, args.output, args.language, args.device)
