param(
  [switch]$History,
  [int]$Games = 160,
  [int]$Pairs = 64,
  [int]$Target = 90,
  [int]$Rounds = 1,
  [ValidateSet("cpu","cuda")][string]$EvalDevice = "cpu",
  [string]$Python = "D:\Programs\Miniconda3\envs\comfyui\python.exe"
)
$ErrorActionPreference = "Stop"
$runner = Join-Path $PSScriptRoot "neural-hybrid.py"
if ($History) {
  & $Python $runner --history
} else {
  & $Python $runner --games $Games --pairs $Pairs --target $Target --rounds $Rounds --eval-device $EvalDevice
}
exit $LASTEXITCODE
