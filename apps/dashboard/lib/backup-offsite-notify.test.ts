import assert from 'node:assert/strict';
import { backupTypeFromZipPath, shouldNotifyBackupZip } from './backup-notify-paths.ts';
import { oneDriveRelativePathFor } from './backup-onedrive.ts';
import {
  createBackupOffsiteConfirmToken,
  verifyBackupOffsiteConfirmToken,
} from './backup-offsite-confirm-token.ts';
import { isPlaceholderSecret } from './graph-credentials.ts';
import { sortBackupSetRecords } from './backup-email-builders.ts';

assert.equal(backupTypeFromZipPath('F:\\Backups\\SQL\\Full\\DLE_Enterprise_FULL_20261230T230000Z.bak.zip'), 'Full database backup');
assert.equal(backupTypeFromZipPath('F:\\Backups\\SQL\\Differential\\DLE_Enterprise_DIFF_20261230T120000Z.bak.zip'), 'Differential database backup');
assert.equal(backupTypeFromZipPath('F:\\Backups\\Applications\\application\\20261230T091347Z.zip'), 'Application backup');
assert.equal(backupTypeFromZipPath('F:\\Backups\\Applications\\configuration\\20261230T100000Z.zip'), 'Configuration backup');
assert.equal(shouldNotifyBackupZip('F:\\Backups\\SQL\\TransactionLogs\\DLE_Enterprise_LOG_20261230T100000Z.trn.zip'), false);
assert.equal(shouldNotifyBackupZip('F:\\Backups\\SQL\\Full\\DLE_Enterprise_FULL_20261230T230000Z.bak.zip'), true);

assert.equal(
  oneDriveRelativePathFor('F:\\Backups\\SQL\\Full\\DLE_Enterprise_FULL_20261230T230000Z.bak.zip', 'F:\\Backups'),
  'DLE-Connect-Backups/SQL/Full/DLE_Enterprise_FULL_20261230T230000Z.bak.zip',
);

const token = createBackupOffsiteConfirmToken({
  confirmationId: 'abc123',
  recipientEmail: 'chrisogbaisi@dormanlongeng.com',
  recipientUsername: 'P0146',
});
const payload = verifyBackupOffsiteConfirmToken(token);
assert.equal(payload.confirmationId, 'abc123');
assert.equal(payload.recipientUsername, 'P0146');

assert.equal(isPlaceholderSecret('YOUR_AZURE_TENANT_ID'), true);
assert.equal(isPlaceholderSecret('real-tenant-id'), false);

const ordered = sortBackupSetRecords([
  { id: '2', backupType: 'Application backup', zipPath: 'a.zip', completedAt: '2026-12-30T10:15:00.000Z', reminderCount: 0, oneDriveStatus: 'uploaded', takenOffServer: null },
  { id: '1', backupType: 'Full database backup', zipPath: 'f.zip', completedAt: '2026-12-30T09:49:00.000Z', reminderCount: 0, oneDriveStatus: 'uploaded', takenOffServer: null },
]);
assert.equal(ordered[0].backupType, 'Full database backup');
assert.equal(ordered[1].backupType, 'Application backup');

console.log('backup offsite notification tests passed');
