param(
  [switch]$History,
  [string]$UpdateRun,
  [string]$StatusRun,
  [int]$Games = 160,
  [int]$Pairs = 64,
  [ValidateRange(1,100)][int]$Target = 90,
  [ValidateRange(1,100)][int]$CpuTarget = $Target,
  [ValidateRange(1,100)][int]$RamTarget = $Target,
  [ValidateRange(1,100)][int]$GpuTarget = $Target,
  [ValidateSet("cpu","adaptive")][string]$CollectDevice = "adaptive",
  [int]$Rounds = 1,
  [ValidateSet("cpu","cuda","adaptive")][string]$EvalDevice = "adaptive",
  [string]$Python = "D:\Programs\Miniconda3\envs\comfyui\python.exe"
)
$ErrorActionPreference = "Stop"
$runner = Join-Path $PSScriptRoot "neural-hybrid.py"
if ($StatusRun) {
  & $Python $runner --status-run $StatusRun
} elseif ($UpdateRun) {
  $options = @("--update-run", $UpdateRun)
  foreach ($entry in @(@("Target","--target"),@("CpuTarget","--cpu-target"),@("RamTarget","--ram-target"),@("GpuTarget","--gpu-target"))) {
    if ($PSBoundParameters.ContainsKey($entry[0])) { $options += @($entry[1], $PSBoundParameters[$entry[0]]) }
  }
  & $Python $runner @options
} elseif ($History) {
  & $Python $runner --history
} else {
  & $Python $runner --games $Games --pairs $Pairs --target $Target --rounds $Rounds --eval-device $EvalDevice --collect-device $CollectDevice --cpu-target $CpuTarget --ram-target $RamTarget --gpu-target $GpuTarget
}
exit $LASTEXITCODE
