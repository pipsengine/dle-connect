$log = 'F:\Dorman-Long\dle-connect\tmp-sql-apply.txt'
function Log([string]$message) { Add-Content -LiteralPath $log -Value ((Get-Date).ToString('HH:mm:ss') + ' ' + $message) }
Remove-Item -LiteralPath $log -ErrorAction SilentlyContinue
$ErrorActionPreference = 'Stop'
Log 'apply start'
$binn = 'C:\Program Files\Microsoft SQL Server\MSSQL17.MSSQLSERVER\MSSQL\Binn'
$dllSource = 'F:\Dorman-Long\dle-connect\tmp-sqlk32fx.dll'
$backupDir = 'G:\DLE_Connect\sql2025-binary-backup'
New-Item -ItemType Directory -Force -Path $backupDir | Out-Null
Copy-Item -LiteralPath $dllSource -Destination (Join-Path $binn 'sqlk32fx.dll') -Force
Log 'forwarder copied'

function Get-PeInfo([byte[]]$bytes) {
  $pe = [BitConverter]::ToInt32($bytes, 0x3C)
  $opt = $pe + 24
  return @{
    Bytes = $bytes
    Opt = $opt
    SectionCount = [BitConverter]::ToUInt16($bytes, $pe + 6)
    SectionStart = $opt + [BitConverter]::ToUInt16($bytes, $pe + 20)
  }
}
function Convert-RvaToOffset($info, [uint32]$rva) {
  $bytes = $info.Bytes
  for ($i = 0; $i -lt $info.SectionCount; $i++) {
    $off = $info.SectionStart + ($i * 40)
    $va = [BitConverter]::ToUInt32($bytes, $off + 12)
    $span = [Math]::Max([BitConverter]::ToUInt32($bytes, $off + 8), [BitConverter]::ToUInt32($bytes, $off + 16))
    $raw = [BitConverter]::ToUInt32($bytes, $off + 20)
    if ($rva -ge $va -and $rva -lt ($va + $span)) { return [int]($raw + ($rva - $va)) }
  }
  return -1
}
function Read-Ascii($bytes, [int]$offset) {
  $end = $offset
  while ($end -lt $bytes.Length -and $bytes[$end] -ne 0) { $end++ }
  return [Text.Encoding]::ASCII.GetString($bytes, $offset, $end - $offset)
}

$replacement = [Text.Encoding]::ASCII.GetBytes("sqlk32fx.dll")
foreach ($name in @('sqlservr.exe','sqlmin.dll','sqllang.dll','sqldk.dll')) {
  $path = Join-Path $binn $name
  $destBackup = Join-Path $backupDir $name
  if (-not (Test-Path -LiteralPath $destBackup)) { Copy-Item -LiteralPath $path -Destination $destBackup }
  $bytes = [IO.File]::ReadAllBytes($path)
  $info = Get-PeInfo $bytes
  $opt = $info.Opt
  [Array]::Clear($bytes, $opt + 64, 4)
  [Array]::Clear($bytes, $opt + 200, 8)
  $patched = 0
  foreach ($dir in @(
    @{ Rva = [BitConverter]::ToUInt32($bytes, $opt + 120); NameAt = 12; Step = 20 },
    @{ Rva = [BitConverter]::ToUInt32($bytes, $opt + 216); NameAt = 4; Step = 32 }
  )) {
    if ($dir.Rva -eq 0) { continue }
    $imp = Convert-RvaToOffset $info $dir.Rva
    if ($imp -lt 0) { continue }
    for ($guard = 0; $guard -lt 4096 -and ($imp + $dir.Step) -lt $bytes.Length; $guard++) {
      $nameRva = [BitConverter]::ToUInt32($bytes, $imp + $dir.NameAt)
      if ($nameRva -eq 0) { break }
      $nameOff = Convert-RvaToOffset $info $nameRva
      if ($nameOff -ge 0) {
        $dll = Read-Ascii $bytes $nameOff
        if ($dll -eq 'KERNEL32.dll') {
          [Array]::Copy($replacement, 0, $bytes, $nameOff, $replacement.Length)
          if ($dir.Step -eq 20) { [Array]::Clear($bytes, $imp + 4, 4); $bytes[$imp + 4] = 0xFF; $bytes[$imp + 5] = 0xFF; $bytes[$imp + 6] = 0xFF; $bytes[$imp + 7] = 0xFF }
          $patched++
        }
      }
      $imp += $dir.Step
    }
  }
  [IO.File]::WriteAllBytes($path, $bytes)
  Log ("patched {0} descriptors={1}" -f $name, $patched)
}

Push-Location $binn
& .\sqlservr.exe -? > 'F:\Dorman-Long\dle-connect\tmp-sqlservr-out.txt' 2> 'F:\Dorman-Long\dle-connect\tmp-sqlservr-err.txt'
$code = $LASTEXITCODE
Pop-Location
Log ("sqlservr help exit=" + $code + " out=" + (Get-Item 'F:\Dorman-Long\dle-connect\tmp-sqlservr-out.txt').Length)
if ($code -eq -1073741511) { Log 'import fix did not load'; Log 'done'; exit 1 }

Log 'starting MSSQLSERVER'
try { Start-Service -Name 'MSSQLSERVER' -ErrorAction Stop; Log 'start returned' } catch { Log ('START_ERROR: ' + $_.Exception.Message) }
Log ('service=' + (Get-Service -Name 'MSSQLSERVER').Status)
$elog = 'C:\Program Files\Microsoft SQL Server\MSSQL17.MSSQLSERVER\MSSQL\DATA\ERRORLOG'
$elog2 = 'C:\Program Files\Microsoft SQL Server\MSSQL17.MSSQLSERVER\MSSQL\Log\ERRORLOG'
foreach ($candidate in @($elog, $elog2)) {
  if (Test-Path -LiteralPath $candidate) { Log ('--- ' + $candidate + ' ---'); Get-Content -LiteralPath $candidate -Tail 30 | ForEach-Object { Log $_ } }
}
if ((Get-Service -Name 'MSSQLSERVER').Status -ne 'Running') { Log 'done'; exit 1 }

$sqlcmd = @(
  'C:\Program Files\Microsoft SQL Server\Client SDK\ODBC\170\Tools\Binn\SQLCMD.EXE',
  'G:\Program Files\Microsoft SQL Server\Client SDK\ODBC\130\Tools\Binn\SQLCMD.EXE'
) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
Log ('sqlcmd=' + $sqlcmd)
$fileList = & $sqlcmd -S 'localhost' -E -l 30 -W -s '|' -h -1 -Q "SET NOCOUNT ON; RESTORE FILELISTONLY FROM DISK = N'G:\DLE_Connect\DLE_Enterprise_FULL_20261214T220020Z.bak';"
Log ('filelist exit=' + $LASTEXITCODE)
$fileList | Select-Object -First 15 | ForEach-Object { Log $_ }
if ($LASTEXITCODE -ne 0) { Log 'done'; exit $LASTEXITCODE }
$dataDir = 'C:\Program Files\Microsoft SQL Server\MSSQL17.MSSQLSERVER\MSSQL\DATA'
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
if (-not $moves.Count) { Log 'no files to move'; exit 1 }
$restoreSql = "RESTORE DATABASE [DLE_Enterprise] FROM DISK = N'G:\DLE_Connect\DLE_Enterprise_FULL_20261214T220020Z.bak' WITH " + ($moves -join ', ') + ', REPLACE, RECOVERY;'
Log 'restoring DLE_Enterprise'
& $sqlcmd -S 'localhost' -E -l 120 -b -Q $restoreSql | ForEach-Object { Log $_ }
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
$rows = @(Get-NetTCPConnection -LocalPort 1433 -State Listen -ErrorAction SilentlyContinue)
if (-not $rows.Count) { Log 'free 1433' } else { $rows | ForEach-Object { Log ('listen 1433 pid=' + $_.OwningProcess) } }
Log 'done'
