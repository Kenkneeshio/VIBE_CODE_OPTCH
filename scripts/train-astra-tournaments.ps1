param(
  [ValidateRange(1,1440)][int]$Minutes=360,
  [string]$Run,
  [string]$Python="D:/Programs/Miniconda3/envs/comfyui/python.exe",
  [switch]$Resume
)
$ErrorActionPreference="Stop"
Push-Location (Split-Path -Parent $PSScriptRoot)
try {
  if (!$Run) {$Run="runtime/training/catalog-astra-"+(Get-Date -Format yyyyMMdd-HHmmss)}
  $lessons=Join-Path $Run "lessons"
  New-Item -ItemType Directory -Force -Path $lessons | Out-Null
  function Check-Step([string]$Name) {if($LASTEXITCODE){throw "$Name exited with $LASTEXITCODE"}}
  if (!(Test-Path "$lessons/capture.json.audit")) {
    node scripts/neural-catalog-lessons.mjs "$lessons/capture.json"
    Check-Step "Replay extraction"
  }
  if (!(Test-Path "$lessons/baseline.json")) {
    & $Python -c "import gzip,pathlib,sys; pathlib.Path(sys.argv[1]).write_bytes(gzip.decompress(pathlib.Path('data/neural/localopaimodelv0/catalog-20261130/catalog-candidate.json.gz').read_bytes()))" "$lessons/baseline.json"
    Check-Step "Checkpoint extraction"
  }
  if (!(Test-Path "$lessons/teacher-metrics.json")) {
    & $Python scripts/neural-teacher-fit.py "$lessons/baseline.json" "$lessons/capture.json" $lessons --epochs 90
    Check-Step "Replay imitation"
  }
  foreach($name in @("baseline","model")){
    if (!(Test-Path "$lessons/exam-$name.json")){
      node scripts/neural-replay-exam.mjs $lessons "$lessons/$name.json" "$lessons/exam-$name.json"
      Check-Step "Replay unit evaluation"
    }
  }
  $workers=[Math]::Min(16,[Environment]::ProcessorCount)
  $flags=@()
  if ($Resume){$flags+="--resume"}
  & $Python scripts/neural-catalog-hour.py $Run --seconds ($Minutes*60) --games 384 --workers $workers --epochs 4 --minibatch 96 --learning-rate .00022 --whole-tournaments --full-duration --replay-warm-start @flags
  Check-Step "Tournament self-play"
  & $Python scripts/neural-catalog-report.py $Run
  Check-Step "Final engine holdout"
  & $Python scripts/neural-watch-data.py $Run
  Check-Step "Final training monitor"
} finally {Pop-Location}
