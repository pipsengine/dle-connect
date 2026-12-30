import { execFile } from 'node:child_process';
import { copyFile, mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { disasterRecoveryCopyPath } from '@/lib/backup-paths';
import { replicateBackupOffsite } from '@/lib/backup-offsite';
import { notifyBackupZipCompleted } from '@/lib/backup-notification-service';
import { assertBackupSafeForUpload } from '@/lib/backup-ransomware-guard';

const execFileAsync = promisify(execFile);

export const zipPathForBackup = (sourcePath: string) => `${sourcePath.trim()}.zip`;

const pathExists = async (candidate: string) => {
  try {
    await stat(candidate);
    return true;
  } catch {
    return false;
  }
};

const runTarZip = async (sourcePath: string, zipPath: string) => {
  const parent = path.win32.dirname(sourcePath);
  const name = path.win32.basename(sourcePath);
  await execFileAsync('tar.exe', ['-a', '-cf', zipPath, '-C', parent, name], {
    windowsHide: true,
    timeout: Number(process.env.DLE_BACKUP_ZIP_TIMEOUT_MS || 900000),
  });
};

const runPowerShellZip = async (sourcePath: string, zipPath: string) => {
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$source = ${JSON.stringify(sourcePath)}
$zipPath = ${JSON.stringify(zipPath)}
if (Test-Path -LiteralPath $zipPath) { Remove-Item -LiteralPath $zipPath -Force }
$item = Get-Item -LiteralPath $source
if ($item.PSIsContainer) {
  [System.IO.Compression.ZipFile]::CreateFromDirectory($source, $zipPath)
} else {
  $archive = [System.IO.Compression.ZipFile]::Open($zipPath, 'Create')
  try {
    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $source, $item.Name) | Out-Null
  } finally {
    $archive.Dispose()
  }
}
`;
  await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true,
    timeout: Number(process.env.DLE_BACKUP_ZIP_TIMEOUT_MS || 900000),
  });
};

export const zipBackupArtifact = async (sourcePath: string) => {
  const source = sourcePath.trim();
  if (!source) throw new Error('Backup path is empty; cannot create zip.');
  if (!(await pathExists(source))) throw new Error(`Backup artifact not found for zip: ${source}`);

  const zipPath = zipPathForBackup(source);
  try {
    await runTarZip(source, zipPath);
  } catch {
    await runPowerShellZip(source, zipPath);
  }

  if (!(await pathExists(zipPath))) {
    throw new Error(`Zip file was not created for ${source}`);
  }
  return zipPath;
};

const copyIfPresent = async (sourcePath: string, destinationPath: string) => {
  if (!sourcePath || !destinationPath || !(await pathExists(sourcePath))) return;
  await mkdir(path.win32.dirname(destinationPath), { recursive: true });
  const info = await stat(sourcePath);
  if (info.isDirectory()) return;
  await copyFile(sourcePath, destinationPath);
};

export const replicateBackupArtifacts = async (options: {
  sourcePaths: string[];
  primaryRoot: string;
  recoveryRoot: string;
}) => {
  const recoveryRoot = options.recoveryRoot.trim();
  if (!recoveryRoot) return [] as string[];
  const copied: string[] = [];
  for (const sourcePath of options.sourcePaths) {
    const destination = disasterRecoveryCopyPath(sourcePath, options.primaryRoot, recoveryRoot);
    if (!destination) continue;
    await copyIfPresent(sourcePath, destination);
    copied.push(destination);
  }
  return copied;
};

export const finalizeBackupArtifacts = async (options: {
  sourcePath: string;
  primaryRoot: string;
  recoveryRoot?: string;
}) => {
  await assertBackupSafeForUpload([options.sourcePath]);
  const zipPath = await zipBackupArtifact(options.sourcePath);
  await assertBackupSafeForUpload([zipPath]);
  const copies = await replicateBackupArtifacts({
    sourcePaths: [options.sourcePath, zipPath],
    primaryRoot: options.primaryRoot,
    recoveryRoot: options.recoveryRoot || '',
  });
  const offsite = await replicateBackupOffsite({
    sourcePaths: [zipPath],
    primaryRoot: options.primaryRoot,
  });
  try {
    await notifyBackupZipCompleted(zipPath, options.primaryRoot);
  } catch (error) {
    console.error('[backup-zip] completion notification failed', error);
  }
  return { zipPath, copies, offsite };
};
