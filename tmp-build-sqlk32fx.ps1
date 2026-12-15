function Get-PeInfo([byte[]]$bytes) {
  $pe = [BitConverter]::ToInt32($bytes, 0x3C)
  $opt = $pe + 24
  $sectionCount = [BitConverter]::ToUInt16($bytes, $pe + 6)
  $sectionStart = $opt + [BitConverter]::ToUInt16($bytes, $pe + 20)
  return @{ Pe = $pe; Opt = $opt; SectionCount = $sectionCount; SectionStart = $sectionStart; Bytes = $bytes }
}

function Convert-RvaToOffset($info, [uint32]$rva) {
  $bytes = $info.Bytes
  for ($i = 0; $i -lt $info.SectionCount; $i++) {
    $off = $info.SectionStart + ($i * 40)
    $va = [BitConverter]::ToUInt32($bytes, $off + 12)
    $vsz = [BitConverter]::ToUInt32($bytes, $off + 8)
    $rawSz = [BitConverter]::ToUInt32($bytes, $off + 16)
    $raw = [BitConverter]::ToUInt32($bytes, $off + 20)
    $span = [Math]::Max($vsz, $rawSz)
    if ($rva -ge $va -and $rva -lt ($va + $span)) { return [int]($raw + ($rva - $va)) }
  }
  return -1
}

function Get-Ascii($bytes, [int]$offset) {
  $end = $offset
  while ($end -lt $bytes.Length -and $bytes[$end] -ne 0) { $end++ }
  return [Text.Encoding]::ASCII.GetString($bytes, $offset, $end - $offset)
}

function Get-KernelImports([string]$path) {
  $bytes = [IO.File]::ReadAllBytes($path)
  $info = Get-PeInfo $bytes
  $names = New-Object System.Collections.Generic.HashSet[string]
  $dirs = @(
    @{ Rva = [BitConverter]::ToUInt32($bytes, $info.Opt + 120); NameAt = 12; Step = 20 },
    @{ Rva = [BitConverter]::ToUInt32($bytes, $info.Opt + 216); NameAt = 4; Step = 32 }
  )
  foreach ($dir in $dirs) {
    if ($dir.Rva -eq 0) { continue }
    $imp = Convert-RvaToOffset $info $dir.Rva
    if ($imp -lt 0) { continue }
    for ($guard = 0; $guard -lt 4096 -and ($imp + $dir.Step) -lt $bytes.Length; $guard++) {
      $nameRva = [BitConverter]::ToUInt32($bytes, $imp + $dir.NameAt)
      if ($nameRva -eq 0) { break }
      $nameOff = Convert-RvaToOffset $info $nameRva
      $dll = if ($nameOff -ge 0) { Get-Ascii $bytes $nameOff } else { '' }
      $iltRva = [BitConverter]::ToUInt32($bytes, $imp)
      if ($iltRva -eq 0) { $iltRva = [BitConverter]::ToUInt32($bytes, $imp + 16) }
      if ($dll -eq 'KERNEL32.dll' -or $dll -eq 'KERNEL32') {
        $ilt = Convert-RvaToOffset $info $iltRva
        $count = 0
        while ($ilt -gt 0 -and ($ilt + 8) -le $bytes.Length -and $count -lt 4000) {
          $count++
          $top = $bytes[$ilt + 7]
          $low = [BitConverter]::ToUInt32($bytes, $ilt)
          if ($top -eq 0 -and $low -eq 0) { break }
          if (($top -band 0x80) -ne 0) {
            $ord = [BitConverter]::ToUInt16($bytes, $ilt)
            [void]$names.Add(('#' + $ord))
          } else {
            $hint = Convert-RvaToOffset $info $low
            if ($hint -gt 1) { [void]$names.Add((Get-Ascii $bytes ($hint + 2))) }
          }
          $ilt += 8
        }
      }
      $imp += $dir.Step
    }
  }
  return @($names)
}

function New-ForwarderDll([string[]]$exportNames) {
  $sorted = New-Object System.Collections.Generic.List[string]
  $sorted.AddRange($exportNames)
  $sorted.Sort([StringComparer]::Ordinal)
  $names = @($sorted)
  $n = $names.Count
  $kernelBaseOnly = @('SetThreadDescription','GetThreadDescription')
  $forwarders = foreach ($name in $names) {
    if ($kernelBaseOnly -contains $name) { 'KernelBase.' + $name } else { 'KERNEL32.' + $name }
  }
  $dir = 40
  $funcs = $n * 4
  $nameRv = $n * 4
  $ords = $n * 2
  $cursor = $dir + $funcs + $nameRv + $ords
  $dllNameAt = $cursor
  $cursor += [Text.Encoding]::ASCII.GetByteCount('sqlk32fx.dll') + 1
  $exportNameAt = New-Object int[] $n
  $forwardAt = New-Object int[] $n
  for ($i = 0; $i -lt $n; $i++) {
    $exportNameAt[$i] = $cursor
    $cursor += [Text.Encoding]::ASCII.GetByteCount($names[$i]) + 1
  }
  for ($i = 0; $i -lt $n; $i++) {
    $forwardAt[$i] = $cursor
    $cursor += [Text.Encoding]::ASCII.GetByteCount($forwarders[$i]) + 1
  }
  $blob = New-Object byte[] $cursor
  [BitConverter]::GetBytes([uint32](0x1000 + $dllNameAt)).CopyTo($blob, 12)
  [BitConverter]::GetBytes([uint32]1).CopyTo($blob, 16)
  [BitConverter]::GetBytes([uint32]$n).CopyTo($blob, 20)
  [BitConverter]::GetBytes([uint32]$n).CopyTo($blob, 24)
  [BitConverter]::GetBytes([uint32](0x1000 + $dir)).CopyTo($blob, 28)
  [BitConverter]::GetBytes([uint32](0x1000 + $dir + $funcs)).CopyTo($blob, 32)
  [BitConverter]::GetBytes([uint32](0x1000 + $dir + $funcs + $nameRv)).CopyTo($blob, 36)
  [Text.Encoding]::ASCII.GetBytes('sqlk32fx.dll').CopyTo($blob, $dllNameAt)
  for ($i = 0; $i -lt $n; $i++) {
    [BitConverter]::GetBytes([uint32](0x1000 + $forwardAt[$i])).CopyTo($blob, $dir + ($i * 4))
    [BitConverter]::GetBytes([uint32](0x1000 + $exportNameAt[$i])).CopyTo($blob, $dir + $funcs + ($i * 4))
    [BitConverter]::GetBytes([uint16]$i).CopyTo($blob, $dir + $funcs + $nameRv + ($i * 2))
    [Text.Encoding]::ASCII.GetBytes($names[$i]).CopyTo($blob, $exportNameAt[$i])
    [Text.Encoding]::ASCII.GetBytes($forwarders[$i]).CopyTo($blob, $forwardAt[$i])
  }
  $raw = [int](([Math]::Ceiling($blob.Length / 512.0)) * 512)
  $file = New-Object byte[] (0x200 + $raw)
  $file[0] = 0x4D; $file[1] = 0x5A; $file[0x3C] = 0x80
  $file[0x80] = 0x50; $file[0x81] = 0x45
  [BitConverter]::GetBytes([uint16]0x8664).CopyTo($file, 0x84)
  [BitConverter]::GetBytes([uint16]1).CopyTo($file, 0x86)
  [BitConverter]::GetBytes([uint16]0xF0).CopyTo($file, 0x94)
  [BitConverter]::GetBytes([uint16]0x2022).CopyTo($file, 0x96)
  $opt = 0x98
  [BitConverter]::GetBytes([uint16]0x20B).CopyTo($file, $opt)
  [BitConverter]::GetBytes([uint32]$raw).CopyTo($file, $opt + 8)
  [BitConverter]::GetBytes([uint32]0x1000).CopyTo($file, $opt + 20)
  [BitConverter]::GetBytes([uint64]0x180000000).CopyTo($file, $opt + 24)
  [BitConverter]::GetBytes([uint32]0x1000).CopyTo($file, $opt + 32)
  [BitConverter]::GetBytes([uint32]0x200).CopyTo($file, $opt + 36)
  [BitConverter]::GetBytes([uint16]6).CopyTo($file, $opt + 40)
  [BitConverter]::GetBytes([uint16]6).CopyTo($file, $opt + 48)
  $imageSize = [uint32]((([Math]::Ceiling((0x1000 + $blob.Length) / 4096.0)) * 4096))
  [BitConverter]::GetBytes($imageSize).CopyTo($file, $opt + 56)
  [BitConverter]::GetBytes([uint32]0x200).CopyTo($file, $opt + 60)
  [BitConverter]::GetBytes([uint16]2).CopyTo($file, $opt + 68)
  [BitConverter]::GetBytes([uint16]0x0160).CopyTo($file, $opt + 70)
  [BitConverter]::GetBytes([uint64]0x100000).CopyTo($file, $opt + 72)
  [BitConverter]::GetBytes([uint64]0x1000).CopyTo($file, $opt + 80)
  [BitConverter]::GetBytes([uint64]0x100000).CopyTo($file, $opt + 88)
  [BitConverter]::GetBytes([uint64]0x1000).CopyTo($file, $opt + 96)
  [BitConverter]::GetBytes([uint32]16).CopyTo($file, $opt + 108)
  [BitConverter]::GetBytes([uint32]0x1000).CopyTo($file, $opt + 112)
  [BitConverter]::GetBytes([uint32]$blob.Length).CopyTo($file, $opt + 116)
  $sec = $opt + 0xF0
  [Text.Encoding]::ASCII.GetBytes('.edata').CopyTo($file, $sec)
  [BitConverter]::GetBytes([uint32]$blob.Length).CopyTo($file, $sec + 8)
  [BitConverter]::GetBytes([uint32]0x1000).CopyTo($file, $sec + 12)
  [BitConverter]::GetBytes([uint32]$raw).CopyTo($file, $sec + 16)
  [BitConverter]::GetBytes([uint32]0x200).CopyTo($file, $sec + 20)
  [BitConverter]::GetBytes([uint32]0x40000040).CopyTo($file, $sec + 36)
  [Array]::Copy($blob, 0, $file, 0x200, $blob.Length)
  return $file
}

if ($args[0] -eq 'check') {
  $binn = 'C:\Program Files\Microsoft SQL Server\MSSQL17.MSSQLSERVER\MSSQL\Binn'
  foreach ($name in @('vectorffi.dll','sqlmin.dll','sqldk.dll','sqllang.dll','sqlservr.exe','sqlTsEs.dll','qds.dll','svl.dll','SQLOS.dll')) {
    $path = Join-Path $binn $name
    if (-not (Test-Path $path)) { Write-Host "missing $name"; continue }
    $list = @(Get-KernelImports $path)
    $hit = @($list | Where-Object { $_ -eq 'SetThreadDescription' })
    Write-Host ("{0} kernelImports={1} hasSetThread={2}" -f $name, $list.Count, $hit.Count)
  }
  exit 0
}
$binn = 'G:\DLE_Connect\sql2025-binary-backup'
$set = New-Object System.Collections.Generic.HashSet[string]
foreach ($name in @('sqlservr.exe','sqlmin.dll','sqllang.dll','sqldk.dll')) {
  $list = @(Get-KernelImports (Join-Path $binn $name))
  Write-Host ("{0} imports={1}" -f $name, $list.Count)
  foreach ($item in $list) { [void]$set.Add($item) }
}
if (-not $set.Contains('SetThreadDescription')) { throw 'SetThreadDescription was not found in the import tables.' }
$dll = New-ForwarderDll @($set)
$out = 'F:\Dorman-Long\dle-connect\tmp-sqlk32fx.dll'
[IO.File]::WriteAllBytes($out, $dll)
Write-Host ("dll bytes=" + $dll.Length + " exports=" + $set.Count)
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class LoadFx {
  [DllImport("kernel32", CharSet=CharSet.Unicode, SetLastError=true)] public static extern IntPtr LoadLibrary(string name);
  [DllImport("kernel32", CharSet=CharSet.Ansi, SetLastError=true)] public static extern IntPtr GetProcAddress(IntPtr module, string proc);
}
'@
$module = [LoadFx]::LoadLibrary($out)
Write-Host ("load=" + $module + " err=" + [Runtime.InteropServices.Marshal]::GetLastWin32Error())
$thread = [LoadFx]::GetProcAddress($module, 'SetThreadDescription')
$process = [LoadFx]::GetProcAddress($module, 'GetCurrentProcessId')
$realBase = [LoadFx]::GetProcAddress([LoadFx]::LoadLibrary('C:\Windows\System32\KernelBase.dll'), 'SetThreadDescription')
$realK32 = [LoadFx]::GetProcAddress([LoadFx]::LoadLibrary('C:\Windows\System32\kernel32.dll'), 'GetCurrentProcessId')
Write-Host ("SetThreadDescription match=" + ($thread -eq $realBase) + " value=" + $thread)
Write-Host ("GetCurrentProcessId match=" + ($process -eq $realK32) + " value=" + $process)
if ($thread -eq [IntPtr]::Zero -or $thread -ne $realBase) { exit 1 }
