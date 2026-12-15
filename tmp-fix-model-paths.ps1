$log = 'F:\Dorman-Long\dle-connect\tmp-sql-apply.txt'
function Log([string]$message) { Add-Content -LiteralPath $log -Value ((Get-Date).ToString('HH:mm:ss') + ' ' + $message) }
Remove-Item -LiteralPath $log -ErrorAction SilentlyContinue
$ErrorActionPreference = 'Stop'
Log 'path fix start'
$binn = 'C:\Program Files\Microsoft SQL Server\MSSQL17.MSSQLSERVER\MSSQL\Binn'
$dataDir = 'C:\Program Files\Microsoft SQL Server\MSSQL17.MSSQLSERVER\MSSQL\DATA'
$elog = Join-Path $dataDir 'ERRORLOG'
$sqlcmd = 'G:\Program Files\Microsoft SQL Server\Client SDK\ODBC\130\Tools\Binn\SQLCMD.EXE'
Get-CimInstance Win32_Process -Filter "Name='sqlservr.exe'" | Where-Object { $_.CommandLine -match '-sMSSQLSERVER($| )' } | ForEach-Object {
  Stop-Process -Id $_.ProcessId -Force
  Log ('stopped leftover pid=' + $_.ProcessId)
}
if (Test-Path $elog) { Remove-Item $elog -Force }
$proc = Start-Process -FilePath (Join-Path $binn 'sqlservr.exe') -WorkingDirectory $binn -ArgumentList @('-sMSSQLSERVER','-m','-T3608','-c') -PassThru -WindowStyle Hidden
Log ('console pid=' + $proc.Id)
$ready = $false
$deadline = (Get-Date).AddSeconds(90)
do {
  Start-Sleep -Seconds 1
  if (Test-Path $elog) {
    $tail = Get-Content -LiteralPath $elog -Tail 8 -ErrorAction SilentlyContinue
    if ($tail -match 'ready for client connections') { $ready = $true }
  }
} while (-not $ready -and -not $proc.HasExited -and (Get-Date) -lt $deadline)
Log ('ready=' + $ready + ' exited=' + $proc.HasExited)
if (-not $ready) {
  if (Test-Path $elog) { Get-Content $elog -Tail 20 | ForEach-Object { Log $_ } }
  if (-not $proc.HasExited) { Stop-Process -Id $proc.Id -Force }
  Log 'done'
  exit 1
}
$files = & $sqlcmd -S 'lpc:.' -E -l 15 -W -s '|' -h -1 -Q "SET NOCOUNT ON; SELECT DB_NAME(database_id), name, physical_name FROM sys.master_files;"
Log '--- master files ---'
$files | ForEach-Object { Log $_ }
$sql = New-Object System.Collections.Generic.List[string]
foreach ($line in $files) {
  if ($line -notmatch '\|') { continue }
  $parts = $line.Split('|')
  if ($parts.Count -lt 3) { continue }
  $db = $parts[0].Trim()
  $logical = $parts[1].Trim()
  $physical = $parts[2].Trim()
  if (-not $logical -or $db -eq 'DB_NAME(database_id)') { continue }
  if (Test-Path -LiteralPath $physical) { continue }
  $leaf = [IO.Path]::GetFileName($physical)
  $target = Join-Path $dataDir $leaf
  if (-not (Test-Path -LiteralPath $target)) { Log ("missing local file for $db.$logical -> $target"); continue }
  $sql.Add("ALTER DATABASE [$db] MODIFY FILE (NAME = N'$($logical.Replace("'","''"))', FILENAME = N'$($target.Replace("'","''"))');")
}
if ($sql.Count -eq 0) { Log 'no paths to retarget' } else {
  $batch = $sql -join "`r`n"
  Log ("retargeting " + $sql.Count + " files")
  & $sqlcmd -S 'lpc:.' -E -l 20 -b -Q $batch | ForEach-Object { Log $_ }
  Log ('alter exit=' + $LASTEXITCODE)
}
& $sqlcmd -S 'lpc:.' -E -l 15 -Q "SHUTDOWN;" | Out-Null
$wait = (Get-Date).AddSeconds(40)
while (-not $proc.HasExited -and (Get-Date) -lt $wait) { Start-Sleep -Seconds 1 }
if (-not $proc.HasExited) { Stop-Process -Id $proc.Id -Force; Log 'forced console stop' } else { Log 'console stopped' }
Start-Sleep -Seconds 2
try { Start-Service -Name 'MSSQLSERVER' -ErrorAction Stop; Log 'service start returned' } catch { Log ('START_ERROR: ' + $_.Exception.Message) }
Log ('service=' + (Get-Service MSSQLSERVER).Status)
if ((Get-Service MSSQLSERVER).Status -ne 'Running') {
  if (Test-Path $elog) { Get-Content $elog -Tail 25 | ForEach-Object { Log $_ } }
  Log 'done'
  exit 1
}
$fileList = & $sqlcmd -S 'localhost' -E -l 30 -W -s '|' -h -1 -Q "SET NOCOUNT ON; RESTORE FILELISTONLY FROM DISK = N'G:\DLE_Connect\DLE_Enterprise_FULL_20261214T220020Z.bak';"
Log ('filelist exit=' + $LASTEXITCODE)
$fileList | Select-Object -First 12 | ForEach-Object { Log $_ }
if ($LASTEXITCODE -ne 0) { Log 'done'; exit $LASTEXITCODE }
$moves = @()
foreach ($line in $fileList) {
  if ($line -notmatch '\|') { continue }
  $parts = $line.Split('|')
  $logical = $parts[0].Trim()
  $type = $parts[2].Trim()
  if (-not $logical -or $logical -eq 'LogicalName') { continue }
  $ext = $(if ($type -eq 'L') { '.ldf' } else { '.mdf' })
  $target = Join-Path $dataDir ($logical + $ext)
  $moves += "MOVE N'$($logical.Replace("'","''"))' TO N'$($target.Replace("'","''"))'"
}
$restoreSql = "RESTORE DATABASE [DLE_Enterprise] FROM DISK = N'G:\DLE_Connect\DLE_Enterprise_FULL_20261214T220020Z.bak' WITH " + ($moves -join ', ') + ', REPLACE, RECOVERY;'
Log 'restoring DLE_Enterprise'
& $sqlcmd -S 'localhost' -E -l 180 -b -Q $restoreSql | ForEach-Object { Log $_ }
Log ('restore exit=' + $LASTEXITCODE)
if ($LASTEXITCODE -ne 0) { Log 'done'; exit $LASTEXITCODE }
$saPassword = $null
$dbUser = $null
foreach ($line in [IO.File]::ReadAllLines('F:\Dorman-Long\dle-connect\.env')) {
  $trim = $line.Trim()
  if ($trim -match '^DLE_ENTERPRISE_DB_PASSWORD=(.*)$') { $saPassword = $Matches[1].Trim().Trim('"').Trim("'") }
  elseif ($trim -match '^DLE_ENTERPRISE_DB_USER=(.*)$') { $dbUser = $Matches[1].Trim().Trim('"').Trim("'") }
}
$escaped = $saPassword.Replace("'", "''")
$loginSql = "IF SUSER_ID(N'$dbUser') IS NULL CREATE LOGIN [$dbUser] WITH PASSWORD = N'$escaped', CHECK_POLICY = OFF; ELSE ALTER LOGIN [$dbUser] WITH PASSWORD = N'$escaped', CHECK_POLICY = OFF; ALTER LOGIN [$dbUser] ENABLE; ALTER SERVER ROLE sysadmin ADD MEMBER [$dbUser];"
& $sqlcmd -S 'localhost' -E -l 30 -b -Q $loginSql | Out-Null
Log ('login reset exit=' + $LASTEXITCODE)
$check = & $sqlcmd -S 'localhost' -E -h -1 -W -Q "SET NOCOUNT ON; SELECT name + ' ' + state_desc FROM sys.databases WHERE name = N'DLE_Enterprise';"
Log ('database=' + (($check | Select-Object -First 1) -join ' '))
@(Get-NetTCPConnection -LocalPort 1433 -State Listen -ErrorAction SilentlyContinue) | ForEach-Object { Log ('listen 1433 pid=' + $_.OwningProcess) }
Log 'done'
