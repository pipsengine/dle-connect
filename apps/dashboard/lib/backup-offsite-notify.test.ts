import assert from 'node:assert/strict';
import { backupTypeFromZipPath, shouldNotifyBackupZip } from './backup-notify-paths.ts';
import { oneDriveRelativePathFor } from './backup-onedrive.ts';
import {
  createBackupOffsiteConfirmToken,
  verifyBackupOffsiteConfirmToken,
} from './backup-offsite-confirm-token.ts';
import { isPlaceholderSecret } from './graph-credentials.ts';
import { sortBackupSetRecords } from './backup-email-builders.ts';
import { combinedPackageFingerprint, combinedPackageReady } from './backup-combined-package.ts';
import { isRansomwareFileName } from './backup-ransomware-guard.ts';

assert.equal(backupTypeFromZipPath('F:\\Backups\\SQL\\Full\\DLE_Enterprise_FULL_20261230T230000Z.bak.zip'), 'Full database backup');
assert.equal(backupTypeFromZipPath('F:\\Backups\\SQL\\Differential\\DLE_Enterprise_DIFF_20261230T120000Z.bak.zip'), 'Differential database backup');
assert.equal(backupTypeFromZipPath('F:\\Backups\\Applications\\application\\20261230T091347Z.zip'), 'Application backup');
assert.equal(backupTypeFromZipPath('F:\\Backups\\Applications\\configuration\\20261230T100000Z.zip'), 'Configuration backup');
assert.equal(backupTypeFromZipPath('F:\\Backups\\Combined\\DLE_Connect_Combined_2026-12-30.zip'), 'Combined database and application backup');
assert.equal(backupTypeFromZipPath('F:\\Backups\\Combined\\DLE_Connect_Combined_20261230T141500Z.zip'), 'Combined database and application backup');
assert.equal(shouldNotifyBackupZip('F:\\Backups\\SQL\\TransactionLogs\\DLE_Enterprise_LOG_20261230T100000Z.trn.zip'), false);
assert.equal(shouldNotifyBackupZip('F:\\Backups\\SQL\\Full\\DLE_Enterprise_FULL_20261230T230000Z.bak.zip'), true);

assert.equal(
  oneDriveRelativePathFor('F:\\Backups\\Combined\\DLE_Connect_Combined_2026-12-30.zip', 'F:\\Backups'),
  'DLE-Connect-Backups/Combined/DLE_Connect_Combined_2026-12-30.zip',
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

assert.equal(combinedPackageReady([
  { backupType: 'Full database backup', zipPath: 'f.zip', size: 1, mtimeMs: 1 },
  { backupType: 'Application backup', zipPath: 'a.zip', size: 1, mtimeMs: 1 },
]), true);
assert.equal(combinedPackageReady([
  { backupType: 'Application backup', zipPath: 'a.zip', size: 1, mtimeMs: 1 },
]), false);
assert.equal(
  combinedPackageFingerprint([
    { backupType: 'Application backup', zipPath: 'a.zip', size: 2, mtimeMs: 2 },
    { backupType: 'Full database backup', zipPath: 'f.zip', size: 1, mtimeMs: 1 },
  ]),
  combinedPackageFingerprint([
    { backupType: 'Full database backup', zipPath: 'f.zip', size: 1, mtimeMs: 1 },
    { backupType: 'Application backup', zipPath: 'a.zip', size: 2, mtimeMs: 2 },
  ]),
);

assert.equal(isRansomwareFileName('F:\\Backups\\SQL\\Full\\DLE_Enterprise_FULL.bak.zip.encrypted'), true);
assert.equal(isRansomwareFileName('F:\\Backups\\Applications\\application\\HOW_TO_DECRYPT.txt'), true);
assert.equal(isRansomwareFileName('F:\\Backups\\Combined\\DLE_Connect_Combined_2026-12-30.zip'), false);

console.log('backup offsite notification tests passed');
