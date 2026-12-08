"""Create the small Windows kit for preparing Cohere's optional local runtime."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile


ROOT = Path(__file__).resolve().parents[1]
FILES = (
    "scripts/setup-cohere.ps1",
    "scripts/prepare-cohere-model.py",
    "backend/voicesubsep/__init__.py",
    "backend/voicesubsep/cohere_local.py",
    "backend/voicesubsep/cohere_local_worker.py",
    "backend/voicesubsep/cloud_asr.py",
    "backend/voicesubsep/vocabulary.py",
)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    version = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
    name = f"VOICESUBSEP-{version}-Cohere-Offline-Setup.zip"
    if args.output.name != name:
        parser.error(f"The output filename must be {name}.")
    readme = f"""# VOICESUBSEP {version} Cohere offline setup

Extract this archive, install uv, and open PowerShell in the extracted folder.
Use an internet connection for initial preparation. The commands download an
isolated Python environment and the selected model.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/setup-cohere.ps1 -Model nano
```

Use `-Model full` for the larger model. The Nano and full weights require about
0.9 GB and 4.3 GB respectively, plus space for the Python runtime. The default
device is detected automatically. Use `-Device cpu` to install the CPU runtime
or `-Device cuda` for a compatible NVIDIA device.

Reopen the app's Audio Analysis dialog after setup. Under Advanced settings,
select Local GPU/CPU, Cohere Transcribe 2, and the model you prepared. File
transcription then runs offline with the checked local weights.

- [uv installation](https://docs.astral.sh/uv/getting-started/installation/)
- [Model setup guide](https://github.com/LiveTrack-X/VOICESUBSEP/blob/v{version}/docs/MODEL-SETUP.md)
"""
    args.output.parent.mkdir(parents=True, exist_ok=True)
    entries = {relative: (ROOT / relative).read_bytes() for relative in FILES}
    entries["README.md"] = readme.encode("utf-8")
    with ZipFile(args.output, "x", compression=ZIP_DEFLATED) as archive:
        for relative, content in entries.items():
            archive.writestr(relative, content)
    print(f"Created {name} with {len(entries)} files.")


if __name__ == "__main__":
    main()
