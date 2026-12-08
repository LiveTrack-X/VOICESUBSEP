[CmdletBinding()]
param(
    [ValidateSet('nano', 'full')][string]$Model = 'nano',
    [ValidateSet('auto', 'cpu', 'cuda')][string]$Device = 'auto'
)

$ErrorActionPreference = 'Stop'
$uv = (Get-Command uv -CommandType Application -ErrorAction Stop).Source
$runtime = Join-Path $env:LOCALAPPDATA 'VOICESUBSEP/runtime/cohere-transcribe-2'
$python = Join-Path $runtime 'Scripts/python.exe'
$ready = Join-Path $runtime 'ready.json'

function Invoke-Checked([string]$Command, [string[]]$Arguments) {
    & $Command @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Cohere setup failed with exit code $LASTEXITCODE." }
}

if ($Device -eq 'auto') {
    if (Test-Path -LiteralPath $ready) {
        $previous = Get-Content -LiteralPath $ready -Raw | ConvertFrom-Json
        if ($previous.device -in @('cpu', 'cuda')) { $Device = $previous.device }
    }
    if ($Device -eq 'auto') {
        $Device = if (Get-Command nvidia-smi -CommandType Application -ErrorAction SilentlyContinue) { 'cuda' } else { 'cpu' }
    }
}

if (-not (Test-Path -LiteralPath $python)) {
    Invoke-Checked $uv @('venv', '--python', '3.12.13', $runtime)
}

$torchFlavor = if ($Device -eq 'cuda') { 'cu128' } else { 'cpu' }
if (Test-Path -LiteralPath $ready) { Remove-Item -LiteralPath $ready }
Invoke-Checked $uv @('pip', 'install', '--python', $python,
    "torch==2.11.0+$torchFlavor", "torchaudio==2.11.0+$torchFlavor", '--index-url', "https://download.pytorch.org/whl/$torchFlavor")
Invoke-Checked $uv @('pip', 'install', '--python', $python, 'transformers==5.27.0', 'numpy', 'safetensors', 'sentencepiece')
Invoke-Checked $python @('-I', (Join-Path $PSScriptRoot 'prepare-cohere-model.py'), '--model', $Model, '--device', $Device)
