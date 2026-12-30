import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { readUsers } from '@/lib/auth/auth-store';
import { ensureCombinedBackupPackage } from '@/lib/backup-combined-package';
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

const compact = (value: unknown) => String(value || '').trim();

const confirmationIdFor = (zipPath: string) =>
  createHash('sha256').update(zipPath.replace(/\//g, '\\').toLowerCase()).digest('hex').slice(0, 16);

const localDateKey = (value = new Date()) => {
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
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

const uploadCombinedIfNeeded = async (batch: BackupOffsiteBatch, primaryRoot: string) => {
  if (!batch.combinedZipPath) return batch;
  if (batch.oneDriveStatus === 'uploaded' && batch.packageFingerprint) return batch;
  if (!isOneDriveBackupConfigured()) {
    return {
      ...batch,
      oneDriveStatus: 'not-configured' as const,
      oneDriveDetail: 'Microsoft Graph credentials are required before OneDrive upload can run.',
    };
  }
  try {
    const uploaded = await uploadBackupToOneDrive(batch.combinedZipPath, primaryRoot);
    if (!uploaded.uploaded) {
      return { ...batch, oneDriveStatus: 'pending' as const, oneDriveDetail: uploaded.reason };
    }
    return {
      ...batch,
      oneDriveStatus: 'uploaded' as const,
      oneDrivePath: uploaded.remotePath,
      oneDriveDetail: uploaded.webUrl,
    };
  } catch (error) {
    return {
      ...batch,
      oneDriveStatus: 'failed' as const,
      oneDriveDetail: error instanceof Error ? error.message : 'OneDrive upload failed.',
    };
  }
};

const persistState = async (
  state: BackupDisasterRecoveryState,
  extra: Partial<BackupDisasterRecoveryState>,
) => writeBackupDisasterRecoveryState({ ...state, ...extra }, ACTOR);

const sendBatchEmail = async (batch: BackupOffsiteBatch, reminder: boolean) => {
  const recipient = await resolveNotifyRecipient();
  const token = createBackupOffsiteConfirmToken({
    confirmationId: batch.id,
    recipientEmail: recipient.email,
    recipientUsername: recipient.username,
  });
  const email = buildBackupCompletedEmail({
    recipientName: recipient.fullName,
    batch,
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
  if (backupTypeFromZipPath(zipPath) === 'Combined database and application backup') return null;
  const state = await readBackupDisasterRecoveryState();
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

  const latest = await readBackupDisasterRecoveryState();
  const records = upsertConfirmation(latest.offsiteConfirmations || [], record);
  await persistState(latest, {
    offsiteConfirmations: records,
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

export const syncBackupOffsiteNotifications = async () => {
  const state = await readBackupDisasterRecoveryState();
  const primaryRoot = backupRootFromLocation(
    state.replicationTargets.find((item) => item.target === 'Primary Backup')?.location || defaultBackupRoot(),
  );
  if (!state.offsiteNotifySince) {
    await writeBackupDisasterRecoveryState({ ...state, offsiteNotifySince: new Date().toISOString() }, ACTOR);
  }

  let packaged = null as Awaited<ReturnType<typeof ensureCombinedBackupPackage>>;
  try {
    packaged = await ensureCombinedBackupPackage(primaryRoot);
  } catch (error) {
    const latest = await readBackupDisasterRecoveryState();
    const message = error instanceof Error ? error.message : 'Backup upload blocked by ransomware or locked-file checks.';
    await persistState(latest, {
      incidents: [{
        severity: 'Critical',
        message,
        owner: 'Backup ransomware guard',
        status: 'Open',
      }, ...latest.incidents].slice(0, 50),
      audit: [{
        at: new Date().toISOString(),
        actor: ACTOR,
        action: 'Backup upload blocked',
        detail: message,
      }, ...latest.audit].slice(0, 100),
    });
    return { records: latest.offsiteConfirmations || [], batches: latest.offsiteBatches || [] };
  }
  const latest = await readBackupDisasterRecoveryState();
  let records = [...(latest.offsiteConfirmations || [])];
  let batches = [...(latest.offsiteBatches || [])];

  if (packaged) {
    for (const member of packaged.members) {
      const recorded = await notifyBackupZipCompleted(member.zipPath, primaryRoot);
      if (recorded) records = upsertConfirmation(records, recorded);
    }

    const dateKey = localDateKey();
    const batchId = `set-${dateKey}`;
    const existing = batches.find((item) => item.id === batchId);
    const fingerprintChanged = Boolean(existing?.packageFingerprint && existing.packageFingerprint !== packaged.fingerprint);
    let batch: BackupOffsiteBatch = {
      ...(existing || {
        id: batchId,
        reminderCount: 0,
        takenOffServer: null,
      }),
      id: batchId,
      label: `${dateKey} combined database and application backup`,
      itemIds: packaged.members.map((item) => confirmationIdFor(item.zipPath)),
      combinedZipPath: packaged.zipPath,
      packageFingerprint: packaged.fingerprint,
      completedAt: packaged.completedAt,
      memberZipPaths: packaged.members.map((item) => item.zipPath),
      reminderCount: existing?.reminderCount || 0,
      takenOffServer: existing?.takenOffServer ?? null,
    };

    if (fingerprintChanged && batch.takenOffServer !== true) {
      batch = {
        ...batch,
        notifiedAt: undefined,
        lastReminderAt: undefined,
        oneDriveStatus: 'pending',
        oneDrivePath: undefined,
        oneDriveDetail: undefined,
      };
    }

    if (batch.oneDriveStatus !== 'uploaded' || fingerprintChanged) {
      batch = await uploadCombinedIfNeeded({ ...batch, oneDriveStatus: batch.oneDriveStatus === 'uploaded' && !fingerprintChanged ? 'uploaded' : 'pending' }, primaryRoot);
    }

    const uploaded = batch.oneDriveStatus === 'uploaded';
    if (uploaded && batch.takenOffServer !== true && (!batch.notifiedAt || reminderDue(batch))) {
      const reminder = Boolean(batch.notifiedAt);
      const mail = await sendBatchEmail(batch, reminder);
      batch = {
        ...batch,
        notifiedAt: batch.notifiedAt || (mail.sent ? new Date().toISOString() : batch.notifiedAt),
        lastReminderAt: mail.sent && reminder ? new Date().toISOString() : batch.lastReminderAt,
        reminderCount: mail.sent && reminder ? batch.reminderCount + 1 : batch.reminderCount,
        lastMailStatus: mail.sent
          ? (reminder ? 'Combined reminder email sent' : 'Combined completion email sent')
          : (mail.reason || 'Combined backup email not sent'),
      };
    } else if (!uploaded && !batch.notifiedAt) {
      batch = {
        ...batch,
        lastMailStatus: batch.oneDriveDetail || 'Waiting for the combined backup zip to upload before sending email.',
      };
    }

    batches = upsertBatch(batches, batch);

    const afterNotify = await readBackupDisasterRecoveryState();
    const cloud = afterNotify.replicationTargets.map((target) => target.target === 'Cloud Backup' && uploaded
      ? { ...target, lastCopy: new Date().toISOString(), status: 'Verified', lag: '0 min' }
      : target);
    await persistState(afterNotify, {
      offsiteConfirmations: records,
      offsiteBatches: batches,
      replicationTargets: cloud,
    });
    return { records, batches };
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
        detail: updatedBatch.combinedZipPath || updatedBatch.label,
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
