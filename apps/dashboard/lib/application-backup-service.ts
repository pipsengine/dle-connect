import { cp, mkdir, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { applicationBackupRoot } from '@/lib/backup-paths';
import { parseRetentionDays } from '@/lib/backup-schedule';
import { finalizeBackupArtifacts } from '@/lib/backup-zip';
import { assertBackupSafeForUpload } from '@/lib/backup-ransomware-guard';

const resolveDashboardRoot = () => {
  if (process.env.DLE_DASHBOARD_ROOT) return path.resolve(process.env.DLE_DASHBOARD_ROOT);
  if (process.env.DLE_AUTH_DATA_DIR) return path.dirname(path.dirname(process.env.DLE_AUTH_DATA_DIR));
  const cwd = process.cwd();
  if (path.basename(cwd).toLowerCase() === 'site') return cwd;
  if (path.basename(cwd).toLowerCase() === 'dashboard') return cwd;
  return path.join(cwd, 'apps', 'dashboard');
};

const existingDir = async (candidate: string) => {
  try {
    const info = await stat(candidate);
    return info.isDirectory() ? candidate : null;
  } catch {
    return null;
  }
};

const looksLikeRepoRoot = async (candidate: string) => {
  const dashboardRoot = await existingDir(path.join(candidate, 'apps', 'dashboard'));
  return Boolean(dashboardRoot);
};

const resolveRepoRoot = async () => {
  const candidates = [
    process.env.DLE_REPO_ROOT,
    process.env.DLE_HRIS_DATA_DIR ? path.dirname(path.dirname(process.env.DLE_HRIS_DATA_DIR)) : '',
    process.env.DLE_FINANCE_DATA_DIR ? path.dirname(path.dirname(process.env.DLE_FINANCE_DATA_DIR)) : '',
    path.resolve(process.cwd(), '..', '..'),
    path.resolve(process.cwd(), '..'),
    process.cwd(),
    'D:\\Applications\\dle-connect',
  ].filter(Boolean) as string[];

  for (const candidate of candidates) {
    const resolved = path.resolve(candidate);
    if (await looksLikeRepoRoot(resolved)) return resolved;
  }
  throw new Error('Unable to locate the DLE Connect repository root for a full application backup.');
};

const skipRepoEntry = (src: string) => {
  const name = path.basename(src).toLowerCase();
  return name === 'node_modules' || name === '.next';
};

const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');

const resolveSources = async (kind: 'application' | 'document' | 'configuration' | 'snapshot') => {
  const root = resolveDashboardRoot();
  const authDir = process.env.DLE_AUTH_DATA_DIR
    ? path.resolve(process.env.DLE_AUTH_DATA_DIR)
    : path.join(root, 'data', 'auth');
  const hrisDir = process.env.DLE_HRIS_DATA_DIR
    ? path.resolve(process.env.DLE_HRIS_DATA_DIR)
    : path.join(root, 'data', 'hris');
  const dataRoot = path.join(root, 'data');

  const sources: Array<{ label: string; path: string }> = [];
  const pushIfExists = async (label: string, candidate: string) => {
    const found = await existingDir(candidate);
    if (found) sources.push({ label, path: found });
  };

  if (kind === 'application' || kind === 'snapshot') {
    const repoRoot = await resolveRepoRoot();
    sources.push({ label: 'dle-connect', path: repoRoot });
    return sources;
  }
  if (kind === 'configuration') {
    await pushIfExists('auth', authDir);
  }
  if (kind === 'document') {
    await pushIfExists('hris', hrisDir);
    await pushIfExists('documents', path.join(dataRoot, 'documents'));
    await pushIfExists('uploads', path.join(dataRoot, 'uploads'));
    await pushIfExists('files', path.join(dataRoot, 'files'));
  }
  if (kind === 'configuration') {
    await pushIfExists('config', path.join(root, 'config'));
  }

  // De-duplicate by absolute path.
  const seen = new Set<string>();
  return sources.filter((item) => {
    const key = path.resolve(item.path).toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

export const applicationBackupDirectory = (primaryLocation: string, kind: string) =>
  applicationBackupRoot(primaryLocation, kind);

export const runApplicationFileBackup = async (options: {
  primaryLocation: string;
  kind: 'application' | 'document' | 'configuration' | 'snapshot';
  retention: string;
  recoveryLocation?: string;
}) => {
  const sources = await resolveSources(options.kind);
  if (!sources.length) {
    throw new Error(`No local ${options.kind} data directories found to back up.`);
  }
  const rootDir = applicationBackupDirectory(options.primaryLocation, options.kind);
  const targetDir = path.join(rootDir, stamp());
  await mkdir(targetDir, { recursive: true });

  const copied: string[] = [];
  for (const source of sources) {
    const destination = path.join(targetDir, source.label);
    await cp(source.path, destination, {
      recursive: true,
      force: true,
      filter: (src) => !skipRepoEntry(src),
    });
    copied.push(source.label);
  }
  await assertBackupSafeForUpload([targetDir]);

  const days = parseRetentionDays(options.retention);
  if (days && days > 0) {
    try {
      const entries = await readdir(rootDir, { withFileTypes: true });
      const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
      await Promise.all(entries.map(async (entry) => {
        const full = path.join(rootDir, entry.name);
        const isBackupFolder = entry.isDirectory();
        const isBackupZip = entry.isFile() && entry.name.toLowerCase().endsWith('.zip');
        if (!isBackupFolder && !isBackupZip) return;
        try {
          const info = await stat(full);
          if (info.mtimeMs < cutoff) await rm(full, { recursive: true, force: true });
        } catch {
          // ignore retention cleanup errors
        }
      }));
    } catch {
      // ignore
    }
  }

  const finalized = await finalizeBackupArtifacts({
    sourcePath: targetDir,
    primaryRoot: options.primaryLocation,
    recoveryRoot: options.recoveryLocation,
  });

  return {
    targetDir,
    zipPath: finalized.zipPath,
    copied,
    message: `${options.kind} backup wrote ${copied.join(', ')} to ${targetDir} and ${finalized.zipPath}`,
  };
};
