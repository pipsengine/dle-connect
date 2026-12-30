import { createHash } from 'node:crypto';
import { copyFile, mkdir, open, stat } from 'node:fs/promises';
import path from 'node:path';
import { backupRootFromLocation, disasterRecoveryCopyPath } from '@/lib/backup-paths';
import {
  defaultOneDriveBackupLocation,
  isOneDriveBackupConfigured,
  uploadBackupToOneDrive,
} from '@/lib/backup-onedrive';

const BLOCK_SIZE = 8 * 1024 * 1024;

const cloudContainerUrl = () => String(process.env.DLE_BACKUP_CLOUD_CONTAINER_URL || '').trim().replace(/\/+$/, '');
const cloudSas = () => {
  const raw = String(process.env.DLE_BACKUP_CLOUD_SAS || '').trim();
  if (!raw) return '';
  return raw.startsWith('?') ? raw : `?${raw}`;
};

export const defaultSecondaryBackupRoot = () => String(process.env.DLE_BACKUP_SECONDARY_ROOT || '').trim();

export const defaultCloudBackupLocation = () => cloudContainerUrl() || defaultOneDriveBackupLocation();

export const isCloudBackupConfigured = () => Boolean(cloudContainerUrl() && cloudSas()) || isOneDriveBackupConfigured();

const blobNameFor = (sourcePath: string, primaryRoot: string) => {
  const relative = disasterRecoveryCopyPath(sourcePath, primaryRoot, 'cloud').replace(/^cloud\\/, '');
  return relative.replace(/\\/g, '/');
};

const copyToSecondary = async (sourcePath: string, primaryRoot: string, secondaryRoot: string) => {
  if (!secondaryRoot) return '';
  const destination = disasterRecoveryCopyPath(sourcePath, primaryRoot, secondaryRoot);
  if (!destination) return '';
  await mkdir(path.win32.dirname(destination), { recursive: true });
  await copyFile(sourcePath, destination);
  return destination;
};

const putAzureBlockBlob = async (filePath: string, blobUrl: string) => {
  const info = await stat(filePath);
  if (info.size <= BLOCK_SIZE) {
    const handle = await open(filePath, 'r');
    try {
      const buffer = Buffer.alloc(info.size);
      await handle.read(buffer, 0, info.size, 0);
      const response = await fetch(blobUrl, {
        method: 'PUT',
        headers: {
          'x-ms-blob-type': 'BlockBlob',
          'x-ms-version': '2021-08-06',
          'Content-Type': 'application/octet-stream',
        },
        body: buffer,
      });
      if (!response.ok) {
        throw new Error(`Cloud upload failed (${response.status}) for ${path.win32.basename(filePath)}`);
      }
    } finally {
      await handle.close();
    }
    return;
  }

  const handle = await open(filePath, 'r');
  const blockIds: string[] = [];
  try {
    let offset = 0;
    let index = 0;
    while (offset < info.size) {
      const size = Math.min(BLOCK_SIZE, info.size - offset);
      const buffer = Buffer.alloc(size);
      await handle.read(buffer, 0, size, offset);
      const blockId = Buffer.from(String(index).padStart(8, '0')).toString('base64');
      const blockUrl = `${blobUrl}${blobUrl.includes('?') ? '&' : '?'}comp=block&blockid=${encodeURIComponent(blockId)}`;
      const response = await fetch(blockUrl, {
        method: 'PUT',
        headers: {
          'x-ms-version': '2021-08-06',
          'Content-Type': 'application/octet-stream',
        },
        body: buffer,
      });
      if (!response.ok) {
        throw new Error(`Cloud block upload failed (${response.status}) for ${path.win32.basename(filePath)}`);
      }
      blockIds.push(blockId);
      offset += size;
      index += 1;
    }
  } finally {
    await handle.close();
  }

  const listXml = `<?xml version="1.0" encoding="utf-8"?><BlockList>${blockIds.map((id) => `<Latest>${id}</Latest>`).join('')}</BlockList>`;
  const listUrl = `${blobUrl}${blobUrl.includes('?') ? '&' : '?'}comp=blocklist`;
  const listResponse = await fetch(listUrl, {
    method: 'PUT',
    headers: {
      'x-ms-version': '2021-08-06',
      'Content-Type': 'application/xml',
    },
    body: listXml,
  });
  if (!listResponse.ok) {
    throw new Error(`Cloud block list failed (${listResponse.status}) for ${path.win32.basename(filePath)}`);
  }
};

export const replicateBackupOffsite = async (options: {
  sourcePaths: string[];
  primaryRoot: string;
  secondaryRoot?: string;
}) => {
  const primaryRoot = backupRootFromLocation(options.primaryRoot);
  const secondaryRoot = (options.secondaryRoot || defaultSecondaryBackupRoot()).trim();
  const uploaded: string[] = [];
  const copied: string[] = [];

  for (const sourcePath of options.sourcePaths) {
    if (!sourcePath) continue;
    try {
      const info = await stat(sourcePath);
      if (info.isDirectory()) continue;
    } catch {
      continue;
    }

    if (secondaryRoot) {
      const destination = await copyToSecondary(sourcePath, primaryRoot, secondaryRoot);
      if (destination) copied.push(destination);
    }

    if (cloudContainerUrl() && cloudSas()) {
      const blobName = blobNameFor(sourcePath, primaryRoot);
      const blobUrl = `${cloudContainerUrl()}/${blobName.split('/').map(encodeURIComponent).join('/')}${cloudSas()}`;
      await putAzureBlockBlob(sourcePath, blobUrl);
      uploaded.push(blobName);
    }

    if (isOneDriveBackupConfigured()) {
      const oneDrive = await uploadBackupToOneDrive(sourcePath, primaryRoot);
      if (oneDrive.uploaded) uploaded.push(oneDrive.remotePath);
    }
  }

  return {
    copied,
    uploaded,
    cloudConfigured: isCloudBackupConfigured(),
    fingerprint: createHash('sha256').update(options.sourcePaths.join('|')).digest('hex').slice(0, 12),
  };
};
