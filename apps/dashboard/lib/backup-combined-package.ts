import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  applicationBackupRoot,
  backupRootFromLocation,
  combinedBackupDirectory,
  defaultDisasterRecoveryRoot,
  disasterRecoveryCopyPath,
  sqlDifferentialBackupDirectory,
  sqlFullBackupDirectory,
} from '@/lib/backup-paths';
import { backupTypeFromZipPath } from '@/lib/backup-notify-paths';
import { assertBackupSafeForUpload } from '@/lib/backup-ransomware-guard';

const execFileAsync = promisify(execFile);

export type CombinedBackupMember = {
  backupType: string;
  zipPath: string;
  size: number;
  mtimeMs: number;
};

export type CombinedBackupPackage = {
  zipPath: string;
  fingerprint: string;
  completedAt: string;
  members: CombinedBackupMember[];
};

const REQUIRED_TYPES = ['Full database backup', 'Application backup'];
const OPTIONAL_TYPES = ['Differential database backup', 'Configuration backup'];

const pathExists = async (candidate: string) => {
  try {
    await stat(candidate);
    return true;
  } catch {
    return false;
  }
};

const stamp = (value = new Date()) => value.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');

const existingCombinedZipForFingerprint = async (directory: string, fingerprint: string) => {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return '';
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.zip')) continue;
    const zipPath = path.win32.join(directory, entry.name);
    if (await readSidecarFingerprint(zipPath) === fingerprint) return zipPath;
  }
  return '';
};

const latestZipInDirectory = async (directory: string): Promise<CombinedBackupMember | null> => {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return null;
  }
  let latest: CombinedBackupMember | null = null;
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.zip')) continue;
    const zipPath = path.win32.join(directory, entry.name);
    const backupType = backupTypeFromZipPath(zipPath);
    if (!backupType) continue;
    try {
      const info = await stat(zipPath);
      if (!latest || info.mtimeMs > latest.mtimeMs) {
        latest = { backupType, zipPath, size: info.size, mtimeMs: info.mtimeMs };
      }
    } catch {
      // Skip unreadable zip files.
    }
  }
  return latest;
};

export const latestCombinedBackupMembers = async (primaryRoot: string) => {
  const root = backupRootFromLocation(primaryRoot);
  const candidates = await Promise.all([
    latestZipInDirectory(sqlFullBackupDirectory(root)),
    latestZipInDirectory(sqlDifferentialBackupDirectory(root)),
    latestZipInDirectory(applicationBackupRoot(root, 'application')),
    latestZipInDirectory(applicationBackupRoot(root, 'configuration')),
  ]);
  return candidates.filter((item): item is CombinedBackupMember => Boolean(item));
};

export const combinedPackageReady = (members: CombinedBackupMember[]) =>
  REQUIRED_TYPES.every((type) => members.some((item) => item.backupType === type));

export const combinedPackageFingerprint = (members: CombinedBackupMember[]) =>
  createHash('sha256')
    .update(members
      .slice()
      .sort((left, right) => left.zipPath.localeCompare(right.zipPath))
      .map((item) => `${item.backupType}|${item.zipPath}|${item.size}|${Math.round(item.mtimeMs)}`)
      .join('\n'))
    .digest('hex');

const relativeMemberPath = (primaryRoot: string, zipPath: string) => {
  const root = backupRootFromLocation(primaryRoot).replace(/[\\/]+$/, '');
  const normalizedRoot = root.replace(/\//g, '\\');
  const normalizedZip = zipPath.replace(/\//g, '\\');
  return normalizedZip.toLowerCase().startsWith(`${normalizedRoot.toLowerCase()}\\`)
    ? normalizedZip.slice(normalizedRoot.length + 1)
    : path.win32.basename(normalizedZip);
};

const sidecarPathFor = (zipPath: string) => `${zipPath}.json`;

const readSidecarFingerprint = async (zipPath: string) => {
  try {
    const parsed = JSON.parse(await readFile(sidecarPathFor(zipPath), 'utf8')) as { fingerprint?: string };
    return String(parsed.fingerprint || '');
  } catch {
    return '';
  }
};

const runTarCombinedZip = async (primaryRoot: string, zipPath: string, members: CombinedBackupMember[], manifestPath: string) => {
  const root = backupRootFromLocation(primaryRoot);
  const relativeMembers = members.map((item) => relativeMemberPath(root, item.zipPath));
  await execFileAsync('tar.exe', ['-a', '-cf', zipPath, '-C', root, ...relativeMembers, '-C', path.win32.dirname(manifestPath), path.win32.basename(manifestPath)], {
    windowsHide: true,
    timeout: Number(process.env.DLE_BACKUP_COMBINED_ZIP_TIMEOUT_MS || 1800000),
  });
};

const runPowerShellCombinedZip = async (primaryRoot: string, zipPath: string, members: CombinedBackupMember[], manifestPath: string) => {
  const root = backupRootFromLocation(primaryRoot);
  const entries = [
    ...members.map((item) => ({ source: item.zipPath, name: relativeMemberPath(root, item.zipPath).replace(/\\/g, '/') })),
    { source: manifestPath, name: 'MANIFEST.txt' },
  ];
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zipPath = ${JSON.stringify(zipPath)}
if (Test-Path -LiteralPath $zipPath) { Remove-Item -LiteralPath $zipPath -Force }
$archive = [System.IO.Compression.ZipFile]::Open($zipPath, 'Create')
try {
  $entries = ConvertFrom-Json ${JSON.stringify(JSON.stringify(entries))}
  foreach ($entry in $entries) {
    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $entry.source, $entry.name) | Out-Null
  }
} finally {
  $archive.Dispose()
}
`;
  await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true,
    timeout: Number(process.env.DLE_BACKUP_COMBINED_ZIP_TIMEOUT_MS || 1800000),
  });
};

const copyCombinedToRecovery = async (zipPath: string, primaryRoot: string) => {
  const recoveryRoot = defaultDisasterRecoveryRoot();
  if (!recoveryRoot) return;
  const destination = disasterRecoveryCopyPath(zipPath, primaryRoot, recoveryRoot);
  if (!destination) return;
  await mkdir(path.win32.dirname(destination), { recursive: true });
  await copyFile(zipPath, destination);
};

export const ensureCombinedBackupPackage = async (primaryRoot: string): Promise<CombinedBackupPackage | null> => {
  const members = (await latestCombinedBackupMembers(primaryRoot))
    .filter((item) => REQUIRED_TYPES.includes(item.backupType) || OPTIONAL_TYPES.includes(item.backupType));
  if (!combinedPackageReady(members)) return null;

  await assertBackupSafeForUpload(members.map((item) => item.zipPath));

  const fingerprint = combinedPackageFingerprint(members);
  const directory = combinedBackupDirectory(primaryRoot);
  const existingZip = await existingCombinedZipForFingerprint(directory, fingerprint);
  if (existingZip && await pathExists(existingZip)) {
    await assertBackupSafeForUpload([existingZip]);
    const info = await stat(existingZip);
    return { zipPath: existingZip, fingerprint, completedAt: info.mtime.toISOString(), members };
  }
  const zipPath = path.win32.join(directory, `DLE_Connect_Combined_${stamp()}.zip`);

  await mkdir(directory, { recursive: true });
  const manifestPath = path.win32.join(directory, 'MANIFEST.txt');
  const manifest = [
    'DLE Connect combined backup package',
    `Created: ${new Date().toISOString()}`,
    'Contents:',
    ...members.map((item) => `- ${item.backupType}: ${item.zipPath}`),
    '',
  ].join('\r\n');
  await writeFile(manifestPath, manifest, 'utf8');

  try {
    await runTarCombinedZip(primaryRoot, zipPath, members, manifestPath);
  } catch {
    await runPowerShellCombinedZip(primaryRoot, zipPath, members, manifestPath);
  }
  if (!(await pathExists(zipPath))) {
    throw new Error(`Combined backup zip was not created at ${zipPath}`);
  }

  await assertBackupSafeForUpload([zipPath]);
  await writeFile(sidecarPathFor(zipPath), JSON.stringify({ fingerprint, members, createdAt: new Date().toISOString() }, null, 2), 'utf8');
  await copyCombinedToRecovery(zipPath, primaryRoot);
  const info = await stat(zipPath);
  return { zipPath, fingerprint, completedAt: info.mtime.toISOString(), members };
};
