import { open, stat } from 'node:fs/promises';
import path from 'node:path';
import { graphAppConfigured } from '@/lib/graph-credentials';
import { getGraphAccessToken } from '@/lib/microsoft-graph-mail';
import { backupRootFromLocation } from '@/lib/backup-paths';
import { assertBackupSafeForUpload } from '@/lib/backup-ransomware-guard';

const CHUNK_SIZE = 10 * 320 * 1024;
const DEFAULT_USER = 'dleconnect@dormanlongeng.com';
const DEFAULT_SITE = 'https://dormanlong-my.sharepoint.com/personal/dleconnect_dormanlongeng_com';
const DEFAULT_FOLDER = 'DLE-Connect-Backups';

const compact = (value: unknown) => String(value || '').trim();

export const oneDriveBackupUser = () => compact(process.env.DLE_BACKUP_ONEDRIVE_USER) || DEFAULT_USER;
export const oneDriveBackupSiteUrl = () => compact(process.env.DLE_BACKUP_ONEDRIVE_URL) || DEFAULT_SITE;
export const oneDriveBackupFolder = () => compact(process.env.DLE_BACKUP_ONEDRIVE_FOLDER) || DEFAULT_FOLDER;

export const defaultOneDriveBackupLocation = () => oneDriveBackupSiteUrl();

export const isOneDriveBackupConfigured = () => graphAppConfigured() && Boolean(oneDriveBackupUser());

const encodeGraphPath = (relativePath: string) =>
  relativePath.split('/').filter(Boolean).map(encodeURIComponent).join('/');

export const oneDriveRelativePathFor = (sourcePath: string, primaryRoot: string) => {
  const root = backupRootFromLocation(primaryRoot).replace(/[\\/]+$/, '');
  const normalizedSource = sourcePath.replace(/\//g, '\\');
  const normalizedRoot = root.replace(/\//g, '\\');
  const relative = normalizedSource.toLowerCase().startsWith(`${normalizedRoot.toLowerCase()}\\`)
    ? normalizedSource.slice(normalizedRoot.length + 1)
    : path.win32.basename(sourcePath);
  return `${oneDriveBackupFolder()}/${relative.replace(/\\/g, '/')}`;
};

const oneDriveItemUrl = (remotePath: string) => {
  const user = encodeURIComponent(oneDriveBackupUser());
  return `https://graph.microsoft.com/v1.0/users/${user}/drive/root:/${encodeGraphPath(remotePath)}`;
};

export const oneDriveBackupExists = async (remotePath: string) => {
  const token = await getGraphAccessToken();
  const response = await fetch(oneDriveItemUrl(remotePath), {
    headers: { authorization: `Bearer ${token}` },
  });
  if (response.status === 404) return false;
  if (!response.ok) {
    const detail = await response.text().catch(() => `HTTP ${response.status}`);
    throw new Error(`OneDrive request failed (${response.status}): ${detail}`);
  }
  return true;
};

const graphJson = async (url: string, init: RequestInit) => {
  const token = await getGraphAccessToken();
  const response = await fetch(url, {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      ...(init.headers || {}),
    },
  });
  const text = await response.text();
  let payload: Record<string, unknown> = {};
  try {
    payload = text ? JSON.parse(text) as Record<string, unknown> : {};
  } catch {
    payload = { raw: text };
  }
  if (!response.ok) {
    const detail = compact(payload.error && typeof payload.error === 'object'
      ? (payload.error as { message?: string }).message
      : payload.raw) || `HTTP ${response.status}`;
    throw new Error(`OneDrive request failed (${response.status}): ${detail}`);
  }
  return payload;
};

const uploadSmallFile = async (filePath: string, remotePath: string) => {
  const handle = await open(filePath, 'r');
  try {
    const info = await stat(filePath);
    const buffer = Buffer.alloc(info.size);
    await handle.read(buffer, 0, info.size, 0);
    const user = encodeURIComponent(oneDriveBackupUser());
    await graphJson(
      `https://graph.microsoft.com/v1.0/users/${user}/drive/root:/${encodeGraphPath(remotePath)}:/content?@microsoft.graph.conflictBehavior=fail`,
      {
        method: 'PUT',
        headers: { 'content-type': 'application/octet-stream' },
        body: buffer,
      },
    );
  } finally {
    await handle.close();
  }
};

const uploadLargeFile = async (filePath: string, remotePath: string) => {
  const info = await stat(filePath);
  const user = encodeURIComponent(oneDriveBackupUser());
  const session = await graphJson(
    `https://graph.microsoft.com/v1.0/users/${user}/drive/root:/${encodeGraphPath(remotePath)}:/createUploadSession`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        item: { '@microsoft.graph.conflictBehavior': 'fail' },
      }),
    },
  );
  const uploadUrl = compact(session.uploadUrl);
  if (!uploadUrl) throw new Error('OneDrive upload session did not return an upload URL.');

  const handle = await open(filePath, 'r');
  try {
    let offset = 0;
    while (offset < info.size) {
      const size = Math.min(CHUNK_SIZE, info.size - offset);
      const buffer = Buffer.alloc(size);
      await handle.read(buffer, 0, size, offset);
      const response = await fetch(uploadUrl, {
        method: 'PUT',
        headers: {
          'Content-Length': String(size),
          'Content-Range': `bytes ${offset}-${offset + size - 1}/${info.size}`,
        },
        body: buffer,
      });
      if (!response.ok && response.status !== 202) {
        const detail = await response.text().catch(() => `HTTP ${response.status}`);
        throw new Error(`OneDrive chunk upload failed (${response.status}): ${detail}`);
      }
      offset += size;
    }
  } finally {
    await handle.close();
  }
};

export const uploadBackupToOneDrive = async (sourcePath: string, primaryRoot: string) => {
  if (!isOneDriveBackupConfigured()) {
    return { uploaded: false as const, reason: 'Microsoft Graph credentials are required for OneDrive upload.' };
  }
  const info = await stat(sourcePath);
  if (!info.isFile()) {
    return { uploaded: false as const, reason: 'Only backup files can be uploaded to OneDrive.' };
  }
  await assertBackupSafeForUpload([sourcePath]);
  const remotePath = oneDriveRelativePathFor(sourcePath, primaryRoot);
  if (await oneDriveBackupExists(remotePath)) {
    return {
      uploaded: true as const,
      remotePath,
      webUrl: `${oneDriveBackupSiteUrl().replace(/\/+$/, '')}/Documents/${remotePath}`,
    };
  }
  if (info.size <= 4 * 1024 * 1024) {
    await uploadSmallFile(sourcePath, remotePath);
  } else {
    await uploadLargeFile(sourcePath, remotePath);
  }
  return {
    uploaded: true as const,
    remotePath,
    webUrl: `${oneDriveBackupSiteUrl().replace(/\/+$/, '')}/Documents/${remotePath}`,
  };
};
