$ErrorActionPreference = "Stop"
Set-Location "F:\Dorman-Long\dle-connect"
Remove-Item Env:NODE_OPTIONS -ErrorAction SilentlyContinue
$log = "F:\Dorman-Long\dle-connect\deployment\iis\publish-elevated.log"
$host.UI.RawUI.WindowTitle = "DLE Connect publish"
"START $(Get-Date -Format o)" | Set-Content -LiteralPath $log
Write-Host "Publishing DLE Connect. This window stays open while the site is built."
Start-Transcript -LiteralPath $log -Append | Out-Null
$code = 1
try {
  & npm run publish:iis -- -SkipInstall
  $code = $LASTEXITCODE
  if ($null -eq $code) { $code = 0 }

  if ($code -eq 0) {
    $srcRoot = "F:\Dorman-Long\dle-connect\apps\dashboard\data\hris"
    foreach ($destRoot in @(
      "C:\ProgramData\DLE-Connect\hris",
      "C:\ProgramData\dle-connect\hris"
    )) {
      if (-not (Test-Path $destRoot)) {
        New-Item -ItemType Directory -Path $destRoot -Force | Out-Null
      }
      foreach ($name in @("leave-calendar-config.json", "payroll-public-holidays.json")) {
        $src = Join-Path $srcRoot $name
        $dest = Join-Path $destRoot $name
        if (-not (Test-Path $src)) { continue }
        Copy-Item -Force -Path $src -Destination $dest
        Write-Host "Synced $name -> $dest"
      }
    }
    # Durable HRIS dir used by IIS (DLE_HRIS_DATA_DIR) — keep in sync after site migration.
    $durable = "F:\Dorman-Long\dle-connect\data\hris"
    if (-not (Test-Path $durable)) { New-Item -ItemType Directory -Path $durable -Force | Out-Null }
    foreach ($name in @("leave-calendar-config.json", "payroll-public-holidays.json")) {
      $src = Join-Path $srcRoot $name
      if (Test-Path $src) {
        Copy-Item -Force -Path $src -Destination (Join-Path $durable $name)
        Write-Host "Synced $name -> $durable"
      }
    }
  }
} catch {
  Write-Host $_.Exception.Message
  $code = 1
} finally {
  try { Stop-Transcript | Out-Null } catch {}
}
Write-Host "PUBLISH_EXIT_CODE=$code"
exit $code
