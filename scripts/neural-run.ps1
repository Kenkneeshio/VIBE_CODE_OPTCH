param(
  [ValidateRange(2,100000)][int]$Games = 128,
  [ValidateRange(1,16)][int]$Workers = 4,
  [ValidateRange(1,10000)][int]$Epochs = 8,
  [ValidateRange(1,10000)][int]$Pairs = 10,
  [ValidateSet("imitation","outcome")][string]$Objective = "imitation",
  [string]$Python = "D:\Programs\Miniconda3\envs\comfyui\python.exe",
  [ValidateSet("auto","cpu","cuda")][string]$Device = "cuda"
)
$ErrorActionPreference = "Stop"
Push-Location (Join-Path $PSScriptRoot "..")
try {
  $id = [Guid]::NewGuid().ToString("N")
  $run = ".cache/neural/$id"
  Write-Host "Training localopaimodelv0 in $run"
  & $Python -c "import torch,sys; sys.exit(int(sys.argv[1]=='cuda' and not torch.cuda.is_available()))" $Device
  if ($LASTEXITCODE) { throw "PyTorch preflight failed for $Device" }
  node --test test/roger-rules-conformance.test.mjs test/neural-features.test.mjs
  if ($LASTEXITCODE) { throw "Roger rules or input visibility checks failed" }
  node scripts/neural-collect.mjs $Games ([Math]::Min($Workers,$Games)) "neural/train/$id" "$run/train.jsonl"
  if ($LASTEXITCODE) { throw "Game collection failed" }
  & $Python scripts/neural-train.py --input "$run/train.jsonl" --output-dir $run --epochs $Epochs --device $Device --objective $Objective
  if ($LASTEXITCODE) { throw "Training failed" }
  node scripts/neural-evaluate.mjs $run $Pairs
  if ($LASTEXITCODE) { throw "Evaluation failed" }
  Write-Host "Training artifacts and paired results: $run"
} finally {
  Pop-Location
}
