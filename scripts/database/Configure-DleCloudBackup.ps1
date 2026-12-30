param(
  [Parameter(Mandatory = $true)][string]$ContainerUrl,
  [Parameter(Mandatory = $true)][string]$WriteOnlySas
)

$ErrorActionPreference = 'Stop'

if ($WriteOnlySas -match 'sp=[^&]*d') {
  throw 'The SAS token includes delete permission. Create a write-only SAS with create/write only.'
}

$envFiles = @(
  'D:\Applications\dle-connect\apps\dashboard\.env',
  'D:\Applications\dle-connect\deployment\iis\site\.env',
  'D:\Applications\dle-connect\deployment\iis\site\apps\dashboard\.env'
)

foreach ($file in $envFiles) {
  if (-not (Test-Path -LiteralPath $file)) { continue }
  $text = Get-Content -LiteralPath $file -Raw
  $text = [regex]::Replace($text, '(?m)^#?\s*DLE_BACKUP_CLOUD_CONTAINER_URL=.*\r?\n', '')
  $text = [regex]::Replace($text, '(?m)^#?\s*DLE_BACKUP_CLOUD_SAS=.*\r?\n', '')
  $text = $text.TrimEnd() + "`r`nDLE_BACKUP_CLOUD_CONTAINER_URL=`"$ContainerUrl`"`r`nDLE_BACKUP_CLOUD_SAS=`"$WriteOnlySas`"`r`n"
  $utf8NoBom = New-Object System.Text.UTF8Encoding $false
  [System.IO.File]::WriteAllText($file, $text, $utf8NoBom)
}

Write-Host 'Cloud backup settings saved. Recycle the DLE-CONNECT app pool so uploads start after the next backup.'
Write-Host 'Keep the SAS write-only, enable container immutability, versioning, and soft delete in Azure.'
