param([switch]$Health)
$ErrorActionPreference='Stop'
$shared=Join-Path ([Environment]::GetFolderPath('CommonDocuments')) 'OPAI-Benchmark/requests'
if (!(Test-Path -LiteralPath $shared) -or !(Get-Acl -LiteralPath $shared).AreAccessRulesProtected){throw 'Private benchmark request directory required.'}
$companion=Join-Path $env:LOCALAPPDATA 'Microsoft/WindowsApps/OpenClawFoundation.OpenClawGateway_rfcbke2p71se2/clawctl.exe'
$source=[IO.File]::ReadAllText((Join-Path $PSScriptRoot 'openclaw-session-worker.mjs'))
$quoted=$shared.Replace("'","''")
$command="Set-Location -LiteralPath '$quoted'"+[Environment]::NewLine+"@'"+[Environment]::NewLine+$source+[Environment]::NewLine+"'@ | & " + '$env:OPENCLAW_SHIM_NODE --input-type=module -'
if($Health){$command+=' --health'}
& $companion pwsh --command $command
exit $LASTEXITCODE
