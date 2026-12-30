import type { BackupDisasterRecoveryState, BackupPolicy } from '@/lib/backup-disaster-recovery-types';
import { defaultCloudBackupLocation, defaultSecondaryBackupRoot } from '@/lib/backup-offsite';
import { defaultDisasterRecoveryRoot } from '@/lib/backup-paths';
import { defaultBackupRoot } from '@/lib/backup-schedule';

export const defaultAutomatedBackupPolicies = (): BackupPolicy[] => [
  {
    type: 'Full database backup',
    schedule: 'Daily 23:00',
    validation: 'RESTORE VERIFYONLY',
    retention: '35 days',
    status: 'Automated',
  },
  {
    type: 'Transaction log backup',
    schedule: 'Real-time (every 5 minutes)',
    validation: 'Log chain validation',
    retention: '8 days',
    status: 'Automated',
  },
  {
    type: 'Differential database backup',
    schedule: 'Daily 12:00',
    validation: 'RESTORE VERIFYONLY',
    retention: '14 days',
    status: 'Automated',
  },
  {
    type: 'Application backup',
    schedule: 'Daily 22:00',
    validation: 'Archive integrity check',
    retention: '14 days',
    status: 'Automated',
  },
  {
    type: 'Configuration backup',
    schedule: 'Every 6 hours',
    validation: 'Archive integrity check',
    retention: '35 days',
    status: 'Automated',
  },
];

const defaultPrimaryLocation = () => defaultBackupRoot();
const defaultDisasterRecoveryLocation = () => defaultDisasterRecoveryRoot();

export const defaultBackupDisasterRecoveryState = (): BackupDisasterRecoveryState => ({
  schemaVersion: 1,
  serviceMetrics: [],
  backupPolicies: defaultAutomatedBackupPolicies(),
  replicationTargets: [
    { target: 'Primary Backup', location: defaultPrimaryLocation(), status: 'Configured', lastCopy: '', lag: '' },
    { target: 'Secondary Backup', location: defaultSecondaryBackupRoot(), status: defaultSecondaryBackupRoot() ? 'Configured' : 'Not configured', lastCopy: '', lag: '' },
    { target: 'Disaster Recovery Backup', location: defaultDisasterRecoveryLocation(), status: defaultDisasterRecoveryLocation() ? 'Configured' : 'Not configured', lastCopy: '', lag: '' },
    { target: 'Cloud Backup', location: defaultCloudBackupLocation(), status: defaultCloudBackupLocation() ? 'Configured' : 'Not configured', lastCopy: '', lag: '' },
  ],
  executionQueue: [],
  failureRecoveryRules: [],
  storageAutomation: [],
  incidents: [],
  restoreReadiness: [],
  audit: [],
  lastOperation: null,
  payrollCutover: {
    enabled: true,
    requireBeforeNextPeriodOpen: true,
    records: [],
  },
  offsiteConfirmations: [],
  offsiteBatches: [],
  offsiteNotifySince: '',
  updatedAt: new Date().toISOString(),
  updatedBy: 'System',
});
