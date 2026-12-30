$ErrorActionPreference = 'Stop'

$RootDir = Split-Path -Parent $PSScriptRoot
$DistDir = Join-Path $RootDir 'dist'
$BaseZip = Join-Path $DistDir 'PieCombatLog-Portable.zip'
$LegacyZip = Join-Path $DistDir 'RustCombatLogHUD-Runtime-win64.zip'

$SourceZip = if (Test-Path $LegacyZip) { $LegacyZip } elseif (Test-Path $BaseZip) { $BaseZip } else { $null }
if (-not $SourceZip) {
  throw "No base Electron runtime zip found in '$DistDir'. Expected RustCombatLogHUD-Runtime-win64.zip or PieCombatLog-Portable.zip."
}

$OutZip = Join-Path $DistDir 'PieCombatLog-Portable.zip'
$StageDir = Join-Path $env:TEMP ("PieCombatLog-stage-" + [guid]::NewGuid().ToString('N'))

try {
  Write-Host "Extracting base Electron runtime from $SourceZip..."
  New-Item -ItemType Directory -Path $StageDir -Force | Out-Null
  tar -xf $SourceZip -C $StageDir
  if ($LASTEXITCODE -ne 0) {
    Expand-Archive -Force -Path $SourceZip -DestinationPath $StageDir
  }

  # Rename Electron executable to PieCombatLog.exe if still named RustCombatLogHUD.exe or electron.exe
  $LegacyExe = Join-Path $StageDir 'RustCombatLogHUD.exe'
  $ElectronExe = Join-Path $StageDir 'electron.exe'
  $TargetExe = Join-Path $StageDir 'PieCombatLog.exe'
  if ((Test-Path $LegacyExe) -and -not (Test-Path $TargetExe)) {
    Rename-Item -Path $LegacyExe -NewName 'PieCombatLog.exe'
  } elseif ((Test-Path $ElectronExe) -and -not (Test-Path $TargetExe)) {
    Rename-Item -Path $ElectronExe -NewName 'PieCombatLog.exe'
  }

  # Replace resources\app cleanly from current workspace allowlist (no personal config/logs/tests)
  $AppDir = Join-Path $StageDir 'resources\app'
  if (Test-Path $AppDir) {
    Remove-Item -Path $AppDir -Recurse -Force
  }
  New-Item -ItemType Directory -Path $AppDir -Force | Out-Null
  Copy-Item -Path (Join-Path $RootDir 'src') -Destination (Join-Path $AppDir 'src') -Recurse -Force
  Copy-Item -Path (Join-Path $RootDir 'package.json') -Destination (Join-Path $AppDir 'package.json') -Force
  Copy-Item -Path (Join-Path $RootDir 'README.md') -Destination (Join-Path $StageDir 'README.md') -Force
  Copy-Item -Path (Join-Path $RootDir 'LICENSE') -Destination (Join-Path $StageDir 'LICENSE.PieCombatLog.txt') -Force

  $TempZip = Join-Path $env:TEMP ("PieCombatLog-Portable-" + [guid]::NewGuid().ToString('N') + ".zip")
  Write-Host "Compressing clean portable package to $OutZip..."
  Push-Location $StageDir
  try {
    tar -a -cf $TempZip *
    if ($LASTEXITCODE -ne 0) {
      Compress-Archive -Path (Join-Path $StageDir '*') -DestinationPath $TempZip -Force
    }
  } finally {
    Pop-Location
  }

  New-Item -ItemType Directory -Path $DistDir -Force | Out-Null
  Move-Item -Path $TempZip -Destination $OutZip -Force

  $SizeMB = [math]::Round((Get-Item $OutZip).Length / 1MB, 1)
  Write-Host "Built $OutZip ($SizeMB MB)"
} finally {
  if (Test-Path $StageDir) {
    Remove-Item -Path $StageDir -Recurse -Force -ErrorAction SilentlyContinue
  }
}
