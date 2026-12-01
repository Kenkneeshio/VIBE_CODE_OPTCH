param(
  [ValidateRange(1,1440)][int]$Minutes = 60,
  [ValidateRange(96,6144)][int]$Games = 384,
  [ValidateRange(1,32)][int]$Epochs = 4,
  [ValidateRange(16,512)][int]$Minibatch = 96,
  [ValidateRange(1,8)][int]$Patience = 2,
  [ValidateRange(1,50)][int]$StaleRounds = 4,
  [ValidateSet("adaptive","cpu")][string]$Scoring = "adaptive",
  [string]$Python = "D:/Programs/Miniconda3/envs/comfyui/python.exe"
)
$ErrorActionPreference = "Stop"
Push-Location (Split-Path -Parent $PSScriptRoot)
try {
  $run = "runtime/training/catalog-selfplay-" + (Get-Date -Format "yyyyMMdd-HHmmss")
  $workers = [Math]::Min(16,[Environment]::ProcessorCount)
  & $Python scripts/neural-catalog-hour.py $run --seconds ($Minutes*60) --games $Games --workers $workers --epochs $Epochs --minibatch $Minibatch --patience $Patience --stale-rounds $StaleRounds --scoring $Scoring
  if ($LASTEXITCODE) { throw "Training stopped. Check $run/status.json and the current round log." }
  & $Python scripts/neural-catalog-report.py $run
  if ($LASTEXITCODE) { throw "Result export failed." }
  & $Python scripts/neural-watch-data.py $run
  if ($LASTEXITCODE) { throw "Final monitor update failed." }
} finally {
  Pop-Location
}
