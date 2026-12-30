import { createHash } from 'node:crypto';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { readUsers } from '@/lib/auth/auth-store';
import { backupRootFromLocation } from '@/lib/backup-paths';
import { defaultBackupRoot } from '@/lib/backup-schedule';
import { readBackupDisasterRecoveryState, writeBackupDisasterRecoveryState } from '@/lib/backup-disaster-recovery-store';
import type {
  BackupDisasterRecoveryState,
  BackupOffsiteBatch,
  BackupOffsiteConfirmation,
} from '@/lib/backup-disaster-recovery-types';
import { isOneDriveBackupConfigured, uploadBackupToOneDrive } from '@/lib/backup-onedrive';
import {
  backupOffsiteConfirmPageUrl,
  createBackupOffsiteConfirmToken,
} from '@/lib/backup-offsite-confirm-token';
import { buildBackupCompletedEmail, sortBackupSetRecords } from '@/lib/backup-email-builders';
import { sendTransactionalEmail } from '@/lib/mail-service';
import { backupTypeFromZipPath, shouldNotifyBackupZip } from '@/lib/backup-notify-paths';

export { backupTypeFromZipPath, shouldNotifyBackupZip };

const NOTIFY_EMPLOYEE = () => String(process.env.DLE_BACKUP_NOTIFY_EMPLOYEE || 'P0146').trim().toUpperCase();
const REMINDER_HOURS = () => Math.max(1, Number(process.env.DLE_BACKUP_REMINDER_HOURS || 12));
const ACTOR = 'DLE Backup Notifier';
const SET_TYPES = [
  'Full database backup',
  'Differential database backup',
  'Application backup',
  'Configuration backup',
];

const compact = (value: unknown) => String(value || '').trim();

const confirmationIdFor = (zipPath: string) =>
  createHash('sha256').update(zipPath.replace(/\//g, '\\').toLowerCase()).digest('hex').slice(0, 16);

const localDateKey = (value = new Date()) => {
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

const walkZipFiles = async (directory: string): Promise<string[]> => {
  const found: string[] = [];
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    const full = path.win32.join(directory, entry.name);
    if (entry.isDirectory()) {
      found.push(...await walkZipFiles(full));
      continue;
    }
    if (entry.isFile() && entry.name.toLowerCase().endsWith('.zip')) found.push(full);
  }
  return found;
};

const notifyableZipRoots = (primaryRoot: string) => {
  const root = backupRootFromLocation(primaryRoot);
  return [
    path.win32.join(root, 'SQL', 'Full'),
    path.win32.join(root, 'SQL', 'Differential'),
    path.win32.join(root, 'Applications'),
  ];
};

const resolveNotifyRecipient = async () => {
  const code = NOTIFY_EMPLOYEE();
  const users = await readUsers();
  const match = users.find((user) =>
    [user.employeeCode, user.employeeId, user.username].some((value) => compact(value).toUpperCase() === code),
  );
  if (!match?.email) {
    throw new Error(`Backup notification recipient ${code} does not have an email address.`);
  }
  return {
    employeeCode: match.employeeCode || match.username,
    username: match.username,
    email: match.email,
    fullName: match.fullName || match.username,
  };
};

const upsertConfirmation = (
  records: BackupOffsiteConfirmation[],
  next: BackupOffsiteConfirmation,
) => [next, ...records.filter((item) => item.id !== next.id)].slice(0, 80);

const upsertBatch = (
  batches: BackupOffsiteBatch[],
  next: BackupOffsiteBatch,
) => [next, ...batches.filter((item) => item.id !== next.id)].slice(0, 40);

const uploadIfNeeded = async (record: BackupOffsiteConfirmation, primaryRoot: string) => {
  if (record.oneDriveStatus === 'uploaded') return record;
  if (!isOneDriveBackupConfigured()) {
    return {
      ...record,
      oneDriveStatus: 'not-configured' as const,
      oneDriveDetail: 'Microsoft Graph credentials are required before OneDrive upload can run.',
    };
  }
  try {
    const uploaded = await uploadBackupToOneDrive(record.zipPath, primaryRoot);
    if (!uploaded.uploaded) {
      return { ...record, oneDriveStatus: 'pending' as const, oneDriveDetail: uploaded.reason };
    }
    return {
      ...record,
      oneDriveStatus: 'uploaded' as const,
      oneDrivePath: uploaded.remotePath,
      oneDriveDetail: uploaded.webUrl,
    };
  } catch (error) {
    return {
      ...record,
      oneDriveStatus: 'failed' as const,
      oneDriveDetail: error instanceof Error ? error.message : 'OneDrive upload failed.',
    };
  }
};

const persistState = async (
  state: BackupDisasterRecoveryState,
  extra: Partial<BackupDisasterRecoveryState>,
) => writeBackupDisasterRecoveryState({ ...state, ...extra }, ACTOR);

const latestRecordsForSet = (records: BackupOffsiteConfirmation[]) => {
  const latest = new Map<string, BackupOffsiteConfirmation>();
  for (const record of records) {
    if (!SET_TYPES.includes(record.backupType)) continue;
    const current = latest.get(record.backupType);
    if (!current || record.completedAt > current.completedAt) latest.set(record.backupType, record);
  }
  return sortBackupSetRecords([...latest.values()]);
};

const sendBatchEmail = async (
  batch: BackupOffsiteBatch,
  records: BackupOffsiteConfirmation[],
  reminder: boolean,
) => {
  const recipient = await resolveNotifyRecipient();
  const token = createBackupOffsiteConfirmToken({
    confirmationId: batch.id,
    recipientEmail: recipient.email,
    recipientUsername: recipient.username,
  });
  const email = buildBackupCompletedEmail({
    recipientName: recipient.fullName,
    batch,
    records,
    confirmUrl: backupOffsiteConfirmPageUrl(token),
    reminder,
  });
  return sendTransactionalEmail({
    to: recipient.email,
    subject: email.subject,
    text: email.text,
    html: email.html,
  });
};

export const notifyBackupZipCompleted = async (zipPath: string, primaryRoot?: string) => {
  if (!shouldNotifyBackupZip(zipPath)) return null;
  const state = await readBackupDisasterRecoveryState();
  const root = backupRootFromLocation(primaryRoot || state.replicationTargets.find((item) => item.target === 'Primary Backup')?.location || defaultBackupRoot());
  const id = confirmationIdFor(zipPath);
  const existing = (state.offsiteConfirmations || []).find((item) => item.id === id);
  let record: BackupOffsiteConfirmation = existing || {
    id,
    backupType: backupTypeFromZipPath(zipPath),
    zipPath,
    completedAt: new Date().toISOString(),
    reminderCount: 0,
    oneDriveStatus: 'pending',
    takenOffServer: null,
  };
  try {
    const info = await stat(zipPath);
    record = { ...record, completedAt: info.mtime.toISOString() };
  } catch {
    // Keep the current timestamp if the zip cannot be stated.
  }
  record = await uploadIfNeeded(record, root);

  const latest = await readBackupDisasterRecoveryState();
  const records = upsertConfirmation(latest.offsiteConfirmations || [], record);
  const cloud = latest.replicationTargets.map((target) => target.target === 'Cloud Backup' && record.oneDriveStatus === 'uploaded'
    ? { ...target, lastCopy: new Date().toISOString(), status: 'Verified', lag: '0 min' }
    : target);
  await persistState(latest, {
    offsiteConfirmations: records,
    replicationTargets: cloud,
    audit: [{
      at: new Date().toISOString(),
      actor: ACTOR,
      action: 'Backup completion recorded',
      detail: `${record.backupType} | ${record.zipPath}`,
    }, ...latest.audit].slice(0, 100),
  });
  return record;
};

const reminderDue = (batch: BackupOffsiteBatch) => {
  if (batch.takenOffServer === true) return false;
  const last = batch.lastReminderAt || batch.notifiedAt;
  if (!last) return true;
  return Date.now() - new Date(last).getTime() >= REMINDER_HOURS() * 60 * 60 * 1000;
};

const ensureLatestRecords = async (primaryRoot: string) => {
  const zipFiles = (await Promise.all(notifyableZipRoots(primaryRoot).map((directory) => walkZipFiles(directory)))).flat();
  const latestByType = new Map<string, { zipPath: string; mtimeMs: number }>();
  for (const zipPath of zipFiles) {
    if (!shouldNotifyBackupZip(zipPath)) continue;
    try {
      const info = await stat(zipPath);
      const backupType = backupTypeFromZipPath(zipPath);
      if (!SET_TYPES.includes(backupType)) continue;
      const current = latestByType.get(backupType);
      if (!current || info.mtimeMs > current.mtimeMs) latestByType.set(backupType, { zipPath, mtimeMs: info.mtimeMs });
    } catch {
      // Skip unreadable zip files.
    }
  }
  for (const item of latestByType.values()) {
    await notifyBackupZipCompleted(item.zipPath, primaryRoot);
  }
};

export const syncBackupOffsiteNotifications = async () => {
  const state = await readBackupDisasterRecoveryState();
  const primaryRoot = backupRootFromLocation(
    state.replicationTargets.find((item) => item.target === 'Primary Backup')?.location || defaultBackupRoot(),
  );
  if (!state.offsiteNotifySince) {
    await writeBackupDisasterRecoveryState({ ...state, offsiteNotifySince: new Date().toISOString() }, ACTOR);
  }

  await ensureLatestRecords(primaryRoot);

  const latest = await readBackupDisasterRecoveryState();
  let records = [...(latest.offsiteConfirmations || [])];
  for (const record of records) {
    if (record.oneDriveStatus === 'uploaded') continue;
    const uploaded = await uploadIfNeeded(record, primaryRoot);
    records = upsertConfirmation(records, uploaded);
  }

  const setRecords = latestRecordsForSet(records);
  const hasDatabase = setRecords.some((item) => item.backupType === 'Full database backup');
  const hasApplication = setRecords.some((item) => item.backupType === 'Application backup');
  let batches = [...(latest.offsiteBatches || [])];

  if (hasDatabase && hasApplication) {
    const dateKey = localDateKey();
    const batchId = `set-${dateKey}`;
    const existing = batches.find((item) => item.id === batchId);
    let batch: BackupOffsiteBatch = existing || {
      id: batchId,
      label: `${dateKey} database and application backups`,
      itemIds: setRecords.map((item) => item.id),
      reminderCount: 0,
      takenOffServer: null,
    };
    batch = { ...batch, itemIds: setRecords.map((item) => item.id), label: `${dateKey} database and application backups` };
    const batchRecords = setRecords.filter((item) => batch.itemIds.includes(item.id));

    if (!batch.notifiedAt || reminderDue(batch)) {
      const reminder = Boolean(batch.notifiedAt);
      const mail = await sendBatchEmail(batch, batchRecords, reminder);
      batch = {
        ...batch,
        notifiedAt: batch.notifiedAt || (mail.sent ? new Date().toISOString() : batch.notifiedAt),
        lastReminderAt: mail.sent && reminder ? new Date().toISOString() : batch.lastReminderAt,
        reminderCount: mail.sent && reminder ? batch.reminderCount + 1 : batch.reminderCount,
        lastMailStatus: mail.sent
          ? (reminder ? 'Combined reminder email sent' : 'Combined completion email sent')
          : (mail.reason || 'Combined backup email not sent'),
      };
    }
    batches = upsertBatch(batches, batch);
  }

  await persistState(latest, {
    offsiteConfirmations: records,
    offsiteBatches: batches,
  });
  return { records, batches };
};

export const readBackupOffsiteConfirmation = async (confirmationId: string) => {
  const state = await readBackupDisasterRecoveryState();
  return (state.offsiteConfirmations || []).find((item) => item.id === confirmationId) || null;
};

export const readBackupOffsiteBatch = async (batchId: string) => {
  const state = await readBackupDisasterRecoveryState();
  const batch = (state.offsiteBatches || []).find((item) => item.id === batchId) || null;
  if (!batch) return null;
  const records = sortBackupSetRecords(
    (state.offsiteConfirmations || []).filter((item) => batch.itemIds.includes(item.id)),
  );
  return { batch, records };
};

export const confirmBackupOffsiteStatus = async (input: {
  confirmationId: string;
  takenOffServer: boolean;
  actor: string;
  note?: string;
}) => {
  const state = await readBackupDisasterRecoveryState();
  const batch = (state.offsiteBatches || []).find((item) => item.id === input.confirmationId);
  const confirmedAt = new Date().toISOString();
  if (batch) {
    const updatedBatch: BackupOffsiteBatch = {
      ...batch,
      takenOffServer: input.takenOffServer,
      confirmedAt,
      confirmedBy: input.actor,
      confirmationNote: compact(input.note) || undefined,
    };
    const records = (state.offsiteConfirmations || []).map((item) => batch.itemIds.includes(item.id)
      ? {
          ...item,
          takenOffServer: input.takenOffServer,
          confirmedAt,
          confirmedBy: input.actor,
          confirmationNote: compact(input.note) || undefined,
        }
      : item);
    await persistState(state, {
      offsiteBatches: upsertBatch(state.offsiteBatches || [], updatedBatch),
      offsiteConfirmations: records,
      audit: [{
        at: confirmedAt,
        actor: input.actor,
        action: input.takenOffServer ? 'Backup set confirmed off server' : 'Backup set confirmed still on server',
        detail: updatedBatch.label,
      }, ...state.audit].slice(0, 100),
    });
    return {
      batch: updatedBatch,
      records: sortBackupSetRecords(records.filter((item) => updatedBatch.itemIds.includes(item.id))),
    };
  }

  const current = (state.offsiteConfirmations || []).find((item) => item.id === input.confirmationId);
  if (!current) throw new Error('Backup confirmation record was not found.');
  const updated: BackupOffsiteConfirmation = {
    ...current,
    takenOffServer: input.takenOffServer,
    confirmedAt,
    confirmedBy: input.actor,
    confirmationNote: compact(input.note) || undefined,
  };
  await persistState(state, {
    offsiteConfirmations: upsertConfirmation(state.offsiteConfirmations || [], updated),
    audit: [{
      at: confirmedAt,
      actor: input.actor,
      action: input.takenOffServer ? 'Backup confirmed off server' : 'Backup confirmed still on server',
      detail: `${updated.backupType} | ${updated.zipPath}`,
    }, ...state.audit].slice(0, 100),
  });
  return { batch: null, records: [updated] };
};
