import { buildDleEmail, formatEmailDateTime, resolveEmailLogoUrl } from '@/lib/email-templates';
import type { BackupOffsiteBatch, BackupOffsiteConfirmation } from '@/lib/backup-disaster-recovery-types';

const oneDriveLabel = (record: BackupOffsiteConfirmation) => {
  if (record.oneDriveStatus === 'uploaded') return record.oneDrivePath || 'Uploaded to OneDrive';
  if (record.oneDriveStatus === 'failed') return record.oneDriveDetail || 'OneDrive upload failed';
  if (record.oneDriveStatus === 'pending') return 'OneDrive upload pending';
  return 'OneDrive upload waiting for Microsoft Graph credentials';
};

const SET_ORDER = [
  'Full database backup',
  'Differential database backup',
  'Application backup',
  'Configuration backup',
  'Document repository backup',
  'System snapshot',
];

export const sortBackupSetRecords = (records: BackupOffsiteConfirmation[]) =>
  [...records].sort((left, right) => {
    const leftIndex = SET_ORDER.indexOf(left.backupType);
    const rightIndex = SET_ORDER.indexOf(right.backupType);
    return (leftIndex === -1 ? 99 : leftIndex) - (rightIndex === -1 ? 99 : rightIndex);
  });

export const buildBackupCompletedEmail = (input: {
  recipientName: string;
  batch: BackupOffsiteBatch;
  records: BackupOffsiteConfirmation[];
  confirmUrl: string;
  reminder?: boolean;
  baseUrl?: string | null;
}) => {
  const reminder = Boolean(input.reminder);
  const records = sortBackupSetRecords(input.records);
  return buildDleEmail({
    recipientName: input.recipientName,
    subject: reminder
      ? `Reminder: confirm DLE Connect backups moved off the server — ${input.batch.label}`
      : `DLE Connect backups completed — ${input.batch.label}`,
    module: 'Backup & Disaster Recovery',
    headline: reminder ? 'Backups still need off-server confirmation' : 'Database and application backups completed',
    intro: reminder
      ? 'These backups are still waiting for your confirmation that they have been taken off the DLE Connect server.'
      : 'The DLE Connect database and application backups have completed. Please confirm whether this backup set has been taken off the server.',
    tone: reminder ? 'warning' : 'success',
    logoUrl: resolveEmailLogoUrl(input.baseUrl),
    details: [
      { label: 'Backup set', value: input.batch.label },
      ...records.flatMap((record) => ([
        { label: record.backupType, value: `${formatEmailDateTime(record.completedAt)} · ${record.zipPath}` },
        { label: `${record.backupType} OneDrive`, value: oneDriveLabel(record) },
      ])),
    ],
    actions: [{ href: input.confirmUrl, label: 'Confirm off-server status', tone: 'primary' }],
    footerNote: 'Open the confirmation page, sign in as P0146, and record whether this backup set has been taken off the server.',
    preheader: reminder
      ? `Reminder to confirm ${input.batch.label}`
      : `${input.batch.label} completed`,
    statusBadge: reminder ? 'Reminder' : 'Completed',
  });
};
