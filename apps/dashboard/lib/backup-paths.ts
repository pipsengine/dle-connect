import { existsSync } from 'node:fs';
import path from 'node:path';

const trimLocation = (value: string) => value.trim().replace(/[\\/]+$/, '');

const joinWin = (...parts: string[]) => parts.filter(Boolean).join('\\');

export const backupRootFromLocation = (location: string) => {
  const cleaned = trimLocation(location);
  if (/\.(bak|trn|zip)$/i.test(cleaned)) return path.win32.dirname(cleaned);
  return cleaned;
};

/** Dedicated DLEBACKUP volume layout: F:\Backups\{Applications,SQL\Full,SQL\Differential,SQL\TransactionLogs}. */
export const usesEnterpriseBackupLayout = (location: string) => {
  const root = backupRootFromLocation(location);
  if (!root) return false;
  try {
    return existsSync(path.win32.join(root, 'SQL', 'Full'))
      || existsSync(path.win32.join(root, 'Applications'));
  } catch {
    return /\\Backups$/i.test(root);
  }
};

export const sqlFullBackupDirectory = (location: string) => {
  const root = backupRootFromLocation(location);
  if (usesEnterpriseBackupLayout(root)) return joinWin(root, 'SQL', 'Full');
  try {
    if (existsSync(path.win32.join(root, 'Full'))) return joinWin(root, 'Full');
  } catch {
    // Fall through to the primary root.
  }
  return root;
};

export const sqlDifferentialBackupDirectory = (location: string) => {
  const root = backupRootFromLocation(location);
  if (usesEnterpriseBackupLayout(root)) return joinWin(root, 'SQL', 'Differential');
  return joinWin(root, 'Diff');
};

export const sqlLogBackupDirectory = (location: string) => {
  const root = backupRootFromLocation(location);
  if (usesEnterpriseBackupLayout(root)) return joinWin(root, 'SQL', 'TransactionLogs');
  return joinWin(root, 'Log');
};

export const applicationBackupRoot = (location: string, kind: string) => {
  const root = backupRootFromLocation(location);
  const folder = kind.replace(/[^a-z0-9_-]+/gi, '_');
  if (usesEnterpriseBackupLayout(root)) return joinWin(root, 'Applications', folder);
  return joinWin(root, 'Application', folder);
};

export const combinedBackupDirectory = (location: string) => {
  const root = backupRootFromLocation(location);
  if (usesEnterpriseBackupLayout(root)) return joinWin(root, 'Combined');
  return joinWin(root, 'Combined');
};

export const payrollCutoverDirectory = (location: string, payrollPeriod: string) => {
  const periodToken = payrollPeriod.replace(/[^0-9-]/g, '') || 'period';
  const root = backupRootFromLocation(location);
  if (usesEnterpriseBackupLayout(root)) return joinWin(root, 'SQL', 'Full', 'PayrollCutover', periodToken);
  return joinWin(root, 'PayrollCutover', periodToken);
};

export const defaultDisasterRecoveryRoot = () => {
  const fromEnv = String(process.env.DLE_BACKUP_DR_ROOT || '').trim();
  if (fromEnv) return fromEnv;
  try {
    if (existsSync('F:\\Recovery')) return 'F:\\Recovery';
  } catch {
    // Ignore missing recovery volume during local development.
  }
  return '';
};

export const disasterRecoveryCopyPath = (sourcePath: string, primaryRoot: string, recoveryRoot: string) => {
  const source = sourcePath.trim();
  const primary = backupRootFromLocation(primaryRoot);
  const recovery = trimLocation(recoveryRoot);
  if (!source || !recovery) return '';
  const sourceKey = source.replace(/\//g, '\\');
  const primaryKey = primary.replace(/\//g, '\\');
  if (primaryKey && sourceKey.toLowerCase().startsWith(`${primaryKey.toLowerCase()}\\`)) {
    return joinWin(recovery, sourceKey.slice(primaryKey.length + 1));
  }
  return joinWin(recovery, path.win32.basename(sourceKey));
};
