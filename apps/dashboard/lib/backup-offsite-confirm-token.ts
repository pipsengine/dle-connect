import crypto from 'node:crypto';
import { resolveWorkflowLinkOrigin } from '@/lib/public-app-url';

export type BackupOffsiteConfirmPayload = {
  confirmationId: string;
  recipientEmail: string;
  recipientUsername: string;
  exp: number;
};

const secret = () => process.env.AUTH_SESSION_SECRET || process.env.NEXTAUTH_SECRET || 'dle-development-session-secret-change-before-production';
const compact = (value: unknown) => String(value || '').trim();
const base64UrlEncode = (value: string) => Buffer.from(value, 'utf8').toString('base64url');
const base64UrlDecode = (value: string) => Buffer.from(value, 'base64url').toString('utf8');
const sign = (payload: string) => crypto.createHmac('sha256', secret()).update(payload).digest('base64url');

export const createBackupOffsiteConfirmToken = (input: {
  confirmationId: string;
  recipientEmail: string;
  recipientUsername: string;
  ttlDays?: number;
}) => {
  const payload: BackupOffsiteConfirmPayload = {
    confirmationId: compact(input.confirmationId),
    recipientEmail: compact(input.recipientEmail).toLowerCase(),
    recipientUsername: compact(input.recipientUsername),
    exp: Date.now() + ((input.ttlDays ?? 14) * 24 * 60 * 60 * 1000),
  };
  if (!payload.confirmationId || !payload.recipientEmail || !payload.recipientUsername) {
    throw new Error('Backup confirmation token requires confirmationId, recipientEmail, and recipientUsername.');
  }
  const encoded = base64UrlEncode(JSON.stringify(payload));
  return `${encoded}.${sign(encoded)}`;
};

export const verifyBackupOffsiteConfirmToken = (token: string) => {
  const [encoded, signature] = String(token || '').split('.');
  if (!encoded || !signature || sign(encoded) !== signature) {
    throw new Error('Backup confirmation link is invalid or has been tampered with.');
  }
  const payload = JSON.parse(base64UrlDecode(encoded)) as BackupOffsiteConfirmPayload;
  if (!payload?.confirmationId || !payload.recipientEmail || !payload.recipientUsername) {
    throw new Error('Backup confirmation link is invalid.');
  }
  if (payload.exp < Date.now()) {
    throw new Error('Backup confirmation link has expired. Open Backup & Disaster Recovery to confirm this backup.');
  }
  return payload;
};

export const backupOffsiteConfirmPageUrl = (token: string, baseUrl?: string | null) =>
  `${resolveWorkflowLinkOrigin(baseUrl)}/administration/backup-offsite-confirm?token=${encodeURIComponent(token)}`;
