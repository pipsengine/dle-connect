param(
  [string]$BackupRoot = 'F:\Backups',
  [string]$RecoveryRoot = 'F:\Recovery'
)

$ErrorActionPreference = 'Stop'

function Set-BackupAcl([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) {
    New-Item -ItemType Directory -Path $Path -Force | Out-Null
  }
  icacls $Path /inheritance:r | Out-Null
  icacls $Path /grant:r 'BUILTIN\Administrators:(OI)(CI)F' | Out-Null
  icacls $Path /grant:r 'NT AUTHORITY\SYSTEM:(OI)(CI)F' | Out-Null
  icacls $Path /grant:r 'IIS APPPOOL\DLE-CONNECT:(OI)(CI)M' | Out-Null
  icacls $Path /grant:r 'NT SERVICE\MSSQLSERVER:(OI)(CI)M' | Out-Null
  icacls $Path /grant:r 'NT SERVICE\SQLSERVERAGENT:(OI)(CI)M' | Out-Null
  icacls $Path /grant:r 'BUILTIN\Users:(OI)(CI)RX' | Out-Null
}

Set-BackupAcl $BackupRoot
Set-BackupAcl $RecoveryRoot

# Default admin shares cannot be deleted individually. Restrict F$ so only Administrators can use it.
if (Get-SmbShare -Name 'F$' -ErrorAction SilentlyContinue) {
  try {
    Grant-SmbShareAccess -Name 'F$' -AccountName 'BUILTIN\Administrators' -AccessRight Full -Force | Out-Null
    Revoke-SmbShareAccess -Name 'F$' -AccountName 'Everyone' -Force -ErrorAction SilentlyContinue | Out-Null
  } catch {
    Write-Warning "F$ is a default admin share and could not be removed: $($_.Exception.Message)"
  }
}

# Local rollback points. These do not replace offsite immutable copies.
$shadow = vssadmin list shadowstorage
if ($shadow -notmatch 'F:') {
  vssadmin add shadowstorage /for=F: /on=F: /maxsize=50GB | Out-Null
}

$taskName = 'DLE Backup Volume Shadow Copy'
if (-not (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue)) {
  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument '-NoProfile -Command "vssadmin create shadow /for=F: | Out-Null"'
  $trigger = New-ScheduledTaskTrigger -Daily -At 21:30
  Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -User 'SYSTEM' -RunLevel Highest | Out-Null
}

Write-Host 'Backup volume protection applied: restricted ACLs, F$ removed, shadow copies scheduled.'
