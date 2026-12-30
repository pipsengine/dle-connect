import { buildDleEmail, formatEmailDateTime, resolveEmailLogoUrl } from '@/lib/email-templates';
import type { BackupOffsiteBatch, BackupOffsiteConfirmation } from '@/lib/backup-disaster-recovery-types';

const oneDriveLabel = (batch: BackupOffsiteBatch) => {
  if (batch.oneDriveStatus === 'uploaded') return batch.oneDriveDetail || batch.oneDrivePath || 'Uploaded to OneDrive';
  if (batch.oneDriveStatus === 'failed') return batch.oneDriveDetail || 'OneDrive upload failed';
  if (batch.oneDriveStatus === 'pending') return 'OneDrive upload pending';
  return 'OneDrive upload waiting for Microsoft Graph credentials';
};

const SET_ORDER = [
  'Full database backup',
  'Differential database backup',
  'Application backup',
  'Configuration backup',
  'Document repository backup',
  'System snapshot',
  'Combined database and application backup',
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
  records?: BackupOffsiteConfirmation[];
  confirmUrl: string;
  reminder?: boolean;
  baseUrl?: string | null;
}) => {
  const reminder = Boolean(input.reminder);
  const zipPath = input.batch.combinedZipPath || input.records?.[0]?.zipPath || 'Combined backup zip';
  const completedAt = input.batch.completedAt || input.records?.[0]?.completedAt;
  return buildDleEmail({
    recipientName: input.recipientName,
    subject: reminder
      ? `Reminder: confirm DLE Connect backup moved off the server — ${input.batch.label}`
      : `DLE Connect backup completed — ${input.batch.label}`,
    module: 'Backup & Disaster Recovery',
    headline: reminder ? 'Backup still needs off-server confirmation' : 'Database and application backup completed',
    intro: reminder
      ? 'The combined backup zip is still waiting for your confirmation that it has been taken off the DLE Connect server.'
      : 'The DLE Connect database and application backups have been combined into one zip and uploaded. Please confirm whether this backup has been taken off the server.',
    tone: reminder ? 'warning' : 'success',
    logoUrl: resolveEmailLogoUrl(input.baseUrl),
    details: [
      { label: 'Backup set', value: input.batch.label },
      { label: 'Completed', value: formatEmailDateTime(completedAt) },
      { label: 'Zip file', value: zipPath },
      { label: 'OneDrive', value: oneDriveLabel(input.batch) },
    ],
    actions: [{ href: input.confirmUrl, label: 'Confirm off-server status', tone: 'primary' }],
    footerNote: 'Open the confirmation page, sign in as P0146, and record whether this combined backup zip has been taken off the server.',
    preheader: reminder
      ? `Reminder to confirm ${input.batch.label}`
      : `${input.batch.label} completed`,
    statusBadge: reminder ? 'Reminder' : 'Completed',
  });
};
