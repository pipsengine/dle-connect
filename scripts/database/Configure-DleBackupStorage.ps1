param(
  [string]$ServerInstance = 'localhost',
  [string]$BackupRoot = 'F:\Backups',
  [string]$RecoveryRoot = 'F:\Recovery',
  [string]$SqlLogin = 'dormanlong'
)

$ErrorActionPreference = 'Stop'

$folders = @(
  $BackupRoot,
  (Join-Path $BackupRoot 'Applications'),
  (Join-Path $BackupRoot 'Applications\application'),
  (Join-Path $BackupRoot 'Applications\configuration'),
  (Join-Path $BackupRoot 'Applications\document'),
  (Join-Path $BackupRoot 'Applications\snapshot'),
  (Join-Path $BackupRoot 'SQL'),
  (Join-Path $BackupRoot 'SQL\Full'),
  (Join-Path $BackupRoot 'SQL\Differential'),
  (Join-Path $BackupRoot 'SQL\TransactionLogs'),
  (Join-Path $BackupRoot 'SQL\Keys'),
  $RecoveryRoot,
  (Join-Path $RecoveryRoot 'Applications'),
  (Join-Path $RecoveryRoot 'SQL\Full'),
  (Join-Path $RecoveryRoot 'SQL\Differential'),
  (Join-Path $RecoveryRoot 'SQL\TransactionLogs')
)

foreach ($folder in $folders) {
  New-Item -ItemType Directory -Path $folder -Force | Out-Null
}

$aclTargets = @($BackupRoot, $RecoveryRoot)
$principals = @(
  'NT SERVICE\MSSQLSERVER',
  'NT SERVICE\SQLSERVERAGENT',
  'IIS APPPOOL\DLE-CONNECT'
)

foreach ($target in $aclTargets) {
  foreach ($principal in $principals) {
    & icacls $target /grant "${principal}:(OI)(CI)M" | Out-Null
  }
}

$sqlcmd = 'C:\Program Files\Microsoft SQL Server\Client SDK\ODBC\180\Tools\Binn\SQLCMD.EXE'
if (-not (Test-Path -LiteralPath $sqlcmd)) {
  throw "sqlcmd was not found at $sqlcmd"
}

$grantSql = @"
USE [master];
IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'$SqlLogin')
  CREATE USER [$SqlLogin] FOR LOGIN [$SqlLogin];
GRANT EXECUTE ON dbo.xp_create_subdir TO [$SqlLogin];
GRANT EXECUTE ON dbo.xp_fileexist TO [$SqlLogin];
GRANT EXECUTE ON dbo.xp_delete_file TO [$SqlLogin];
GRANT CREATE ANY DATABASE TO [$SqlLogin];
"@
& $sqlcmd -S $ServerInstance -E -C -b -Q $grantSql | Out-Host
if ($LASTEXITCODE -ne 0) { throw "Failed to grant backup directory permissions to $SqlLogin." }

Set-Service -Name SQLSERVERAGENT -StartupType Automatic
if ((Get-Service SQLSERVERAGENT).Status -ne 'Running') {
  Start-Service SQLSERVERAGENT
}

$fullDir = Join-Path $BackupRoot 'SQL\Full'
$diffDir = Join-Path $BackupRoot 'SQL\Differential'
$logDir = Join-Path $BackupRoot 'SQL\TransactionLogs'

$jobSql = @"
USE [msdb];

IF EXISTS (SELECT 1 FROM msdb.dbo.sysjobs WHERE name = N'DLE_Enterprise - Daily FULL Backup')
  EXEC msdb.dbo.sp_delete_job @job_name = N'DLE_Enterprise - Daily FULL Backup', @delete_unused_schedule = 1;
IF EXISTS (SELECT 1 FROM msdb.dbo.sysjobs WHERE name = N'DLE_Enterprise - Real-time LOG Backup')
  EXEC msdb.dbo.sp_delete_job @job_name = N'DLE_Enterprise - Real-time LOG Backup', @delete_unused_schedule = 1;
IF EXISTS (SELECT 1 FROM msdb.dbo.sysjobs WHERE name = N'DLE_Enterprise - Daily DIFFERENTIAL Backup')
  EXEC msdb.dbo.sp_delete_job @job_name = N'DLE_Enterprise - Daily DIFFERENTIAL Backup', @delete_unused_schedule = 1;
IF EXISTS (SELECT 1 FROM msdb.dbo.sysjobs WHERE name = N'DLE_Enterprise - Backup Retention Cleanup')
  EXEC msdb.dbo.sp_delete_job @job_name = N'DLE_Enterprise - Backup Retention Cleanup', @delete_unused_schedule = 1;

DECLARE @jobId uniqueidentifier;

EXEC msdb.dbo.sp_add_job
  @job_name = N'DLE_Enterprise - Daily FULL Backup',
  @enabled = 1,
  @description = N'Daily full backup of DLE_Enterprise to F:\Backups\SQL\Full with a matching zip.',
  @category_name = N'Database Maintenance',
  @job_id = @jobId OUTPUT;

EXEC msdb.dbo.sp_add_jobstep
  @job_id = @jobId,
  @step_name = N'Backup database',
  @subsystem = N'TSQL',
  @database_name = N'master',
  @command = N'
DECLARE @file nvarchar(4000) =
  N''$fullDir\DLE_Enterprise_FULL_'' +
  REPLACE(REPLACE(CONVERT(varchar(19), SYSDATETIME(), 126), '':'', ''''), ''-'', '''') +
  N''.bak'';
BACKUP DATABASE [DLE_Enterprise]
TO DISK = @file
WITH INIT, COMPRESSION, CHECKSUM, STATS = 10;
RESTORE VERIFYONLY FROM DISK = @file WITH CHECKSUM;',
  @retry_attempts = 2,
  @retry_interval = 5,
  @on_success_action = 3;

EXEC msdb.dbo.sp_add_jobstep
  @job_id = @jobId,
  @step_name = N'Zip full backup files',
  @subsystem = N'CmdExec',
  @command = N'powershell.exe -NoProfile -NonInteractive -Command "Get-ChildItem -LiteralPath ''$fullDir'' -Filter *.bak | ForEach-Object { `$zip = `$_.FullName + ''.zip''; if (-not (Test-Path -LiteralPath `$zip) -or (Get-Item -LiteralPath `$zip).LastWriteTime -lt `$_.LastWriteTime) { tar.exe -a -cf `$zip -C `$_.DirectoryName `$_.Name } }; Get-ChildItem -LiteralPath ''$fullDir'' -File | ForEach-Object { Copy-Item -LiteralPath `$_.FullName -Destination (Join-Path ''$RecoveryRoot\SQL\Full'' `$_.Name) -Force }"',
  @on_success_action = 1;

EXEC msdb.dbo.sp_add_schedule
  @schedule_name = N'DLE_Enterprise - Daily 23:00 Full Backup',
  @enabled = 1,
  @freq_type = 4,
  @freq_interval = 1,
  @freq_recurrence_factor = 1,
  @active_start_time = 230000;
EXEC msdb.dbo.sp_attach_schedule @job_id = @jobId, @schedule_name = N'DLE_Enterprise - Daily 23:00 Full Backup';
EXEC msdb.dbo.sp_add_jobserver @job_id = @jobId;

SET @jobId = NULL;
EXEC msdb.dbo.sp_add_job
  @job_name = N'DLE_Enterprise - Daily DIFFERENTIAL Backup',
  @enabled = 1,
  @description = N'Daily differential backup of DLE_Enterprise to F:\Backups\SQL\Differential with a matching zip.',
  @category_name = N'Database Maintenance',
  @job_id = @jobId OUTPUT;

EXEC msdb.dbo.sp_add_jobstep
  @job_id = @jobId,
  @step_name = N'Backup differential',
  @subsystem = N'TSQL',
  @database_name = N'master',
  @command = N'
DECLARE @file nvarchar(4000) =
  N''$diffDir\DLE_Enterprise_DIFF_'' +
  REPLACE(REPLACE(CONVERT(varchar(19), SYSDATETIME(), 126), '':'', ''''), ''-'', '''') +
  N''.bak'';
BACKUP DATABASE [DLE_Enterprise]
TO DISK = @file
WITH DIFFERENTIAL, INIT, COMPRESSION, CHECKSUM, STATS = 10;
RESTORE VERIFYONLY FROM DISK = @file WITH CHECKSUM;',
  @retry_attempts = 2,
  @retry_interval = 5,
  @on_success_action = 3;

EXEC msdb.dbo.sp_add_jobstep
  @job_id = @jobId,
  @step_name = N'Zip differential backup files',
  @subsystem = N'CmdExec',
  @command = N'powershell.exe -NoProfile -NonInteractive -Command "Get-ChildItem -LiteralPath ''$diffDir'' -Filter *.bak | ForEach-Object { `$zip = `$_.FullName + ''.zip''; if (-not (Test-Path -LiteralPath `$zip) -or (Get-Item -LiteralPath `$zip).LastWriteTime -lt `$_.LastWriteTime) { tar.exe -a -cf `$zip -C `$_.DirectoryName `$_.Name } }; Get-ChildItem -LiteralPath ''$diffDir'' -File | ForEach-Object { Copy-Item -LiteralPath `$_.FullName -Destination (Join-Path ''$RecoveryRoot\SQL\Differential'' `$_.Name) -Force }"',
  @on_success_action = 1;

EXEC msdb.dbo.sp_add_schedule
  @schedule_name = N'DLE_Enterprise - Daily 12:00 Differential Backup',
  @enabled = 1,
  @freq_type = 4,
  @freq_interval = 1,
  @freq_recurrence_factor = 1,
  @active_start_time = 120000;
EXEC msdb.dbo.sp_attach_schedule @job_id = @jobId, @schedule_name = N'DLE_Enterprise - Daily 12:00 Differential Backup';
EXEC msdb.dbo.sp_add_jobserver @job_id = @jobId;

SET @jobId = NULL;
EXEC msdb.dbo.sp_add_job
  @job_name = N'DLE_Enterprise - Real-time LOG Backup',
  @enabled = 1,
  @description = N'Transaction log backup every 5 minutes to F:\Backups\SQL\TransactionLogs with a matching zip.',
  @category_name = N'Database Maintenance',
  @job_id = @jobId OUTPUT;

EXEC msdb.dbo.sp_add_jobstep
  @job_id = @jobId,
  @step_name = N'Backup transaction log',
  @subsystem = N'TSQL',
  @database_name = N'master',
  @command = N'
IF NOT EXISTS (
  SELECT 1 FROM msdb.dbo.backupset
  WHERE database_name = N''DLE_Enterprise''
    AND type = ''D''
    AND is_copy_only = 0
)
BEGIN
  RAISERROR(''A full backup is required before transaction log backups can run.'', 16, 1);
  RETURN;
END;
DECLARE @file nvarchar(4000) =
  N''$logDir\DLE_Enterprise_LOG_'' +
  REPLACE(REPLACE(CONVERT(varchar(19), SYSDATETIME(), 126), '':'', ''''), ''-'', '''') +
  N''.trn'';
BACKUP LOG [DLE_Enterprise]
TO DISK = @file
WITH INIT, COMPRESSION, CHECKSUM, STATS = 10;',
  @retry_attempts = 2,
  @retry_interval = 5,
  @on_success_action = 3;

EXEC msdb.dbo.sp_add_jobstep
  @job_id = @jobId,
  @step_name = N'Zip transaction log backup files',
  @subsystem = N'CmdExec',
  @command = N'powershell.exe -NoProfile -NonInteractive -Command "Get-ChildItem -LiteralPath ''$logDir'' -Filter *.trn | ForEach-Object { `$zip = `$_.FullName + ''.zip''; if (-not (Test-Path -LiteralPath `$zip) -or (Get-Item -LiteralPath `$zip).LastWriteTime -lt `$_.LastWriteTime) { tar.exe -a -cf `$zip -C `$_.DirectoryName `$_.Name } }; Get-ChildItem -LiteralPath ''$logDir'' -File | ForEach-Object { Copy-Item -LiteralPath `$_.FullName -Destination (Join-Path ''$RecoveryRoot\SQL\TransactionLogs'' `$_.Name) -Force }"',
  @on_success_action = 1;

EXEC msdb.dbo.sp_add_schedule
  @schedule_name = N'DLE_Enterprise - Every 5 Minutes Log Backup',
  @enabled = 1,
  @freq_type = 4,
  @freq_interval = 1,
  @freq_recurrence_factor = 1,
  @freq_subday_type = 4,
  @freq_subday_interval = 5,
  @active_start_time = 000000;
EXEC msdb.dbo.sp_attach_schedule @job_id = @jobId, @schedule_name = N'DLE_Enterprise - Every 5 Minutes Log Backup';
EXEC msdb.dbo.sp_add_jobserver @job_id = @jobId;

SET @jobId = NULL;
EXEC msdb.dbo.sp_add_job
  @job_name = N'DLE_Enterprise - Backup Retention Cleanup',
  @enabled = 1,
  @description = N'Delete expired backup and zip files from F:\Backups.',
  @category_name = N'Database Maintenance',
  @job_id = @jobId OUTPUT;

EXEC msdb.dbo.sp_add_jobstep
  @job_id = @jobId,
  @step_name = N'Retain full 35 days, differential 14 days, log 8 days',
  @subsystem = N'TSQL',
  @database_name = N'master',
  @command = N'
DECLARE @fullCutoff datetime = DATEADD(DAY, -35, GETDATE());
DECLARE @diffCutoff datetime = DATEADD(DAY, -14, GETDATE());
DECLARE @logCutoff datetime = DATEADD(DAY, -8, GETDATE());
EXEC master.dbo.xp_delete_file 0, N''$fullDir'', N''bak'', @fullCutoff, 1;
EXEC master.dbo.xp_delete_file 0, N''$fullDir'', N''zip'', @fullCutoff, 1;
EXEC master.dbo.xp_delete_file 0, N''$diffDir'', N''bak'', @diffCutoff, 1;
EXEC master.dbo.xp_delete_file 0, N''$diffDir'', N''zip'', @diffCutoff, 1;
EXEC master.dbo.xp_delete_file 0, N''$logDir'', N''trn'', @logCutoff, 1;
EXEC master.dbo.xp_delete_file 0, N''$logDir'', N''zip'', @logCutoff, 1;';

EXEC msdb.dbo.sp_add_schedule
  @schedule_name = N'DLE_Enterprise - Daily 02:00 Backup Cleanup',
  @enabled = 1,
  @freq_type = 4,
  @freq_interval = 1,
  @freq_recurrence_factor = 1,
  @active_start_time = 020000;
EXEC msdb.dbo.sp_attach_schedule @job_id = @jobId, @schedule_name = N'DLE_Enterprise - Daily 02:00 Backup Cleanup';
EXEC msdb.dbo.sp_add_jobserver @job_id = @jobId;
"@

$jobSqlPath = Join-Path $env:TEMP 'dle-enterprise-backup-jobs.sql'
Set-Content -LiteralPath $jobSqlPath -Value $jobSql -Encoding UTF8
& $sqlcmd -S $ServerInstance -E -C -b -i $jobSqlPath | Out-Host
if ($LASTEXITCODE -ne 0) { throw "Failed to create DLE_Enterprise SQL Agent backup jobs." }

Write-Host "Configured DLE backup storage at $BackupRoot with recovery copies at $RecoveryRoot."
