[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$venv = Join-Path $projectRoot '.venv'
$python = Join-Path $venv 'Scripts\python.exe'
if (-not (Test-Path -LiteralPath $python -PathType Leaf)) { throw 'Run scripts/setup.ps1 -SpeechTools first.' }
$target = Join-Path $venv 'voicesubsep-moss-0.1.2'
$wheel = 'https://files.pythonhosted.org/packages/bd/54/bfb9f87e3d1e42aec149bc4216732a2b620a04f5b23753b7b44263bd7304/clearvoice-0.1.2-py3-none-any.whl#sha256=e92f300a6b41b5c0d2bb4a0455db100680581eb62f34a67db0ab5bfad09aa88a'
# The audio-only module uses the existing Torch runtime. Keep the toolkit's
# other pipelines and conflicting top-level dependency pins off sys.path.
& uv pip install --python $python --no-deps --target $target $wheel
if ($LASTEXITCODE -ne 0) { throw 'Could not install the pinned ClearVoice separation package.' }
$check = @'
from pathlib import Path
import sys
sys.path.insert(0, str(Path(sys.argv[1]) / 'backend'))
from voicesubsep.mossformer import _runtime
_runtime()
'@
& $python -B -c $check $projectRoot
if ($LASTEXITCODE -ne 0) { throw 'MossFormer2 dependencies are missing. Run scripts/setup.ps1 -SpeechTools.' }
Write-Host 'MossFormer2 optional runtime checked. Weights are prepared separately in the app.'
