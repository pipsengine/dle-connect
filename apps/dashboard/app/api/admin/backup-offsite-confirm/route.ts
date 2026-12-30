import { NextResponse } from 'next/server';
import { AUTH_COOKIE, verifySessionToken } from '@/lib/auth/session';
import {
  confirmBackupOffsiteStatus,
  readBackupOffsiteBatch,
  readBackupOffsiteConfirmation,
} from '@/lib/backup-notification-service';
import { verifyBackupOffsiteConfirmToken } from '@/lib/backup-offsite-confirm-token';

const ok = <T,>(data: T) => NextResponse.json({ status: 'success', data });
const err = (status: number, error: string) => NextResponse.json({ status: 'error', error }, { status });

const sessionFrom = async (request: Request) => {
  const cookie = request.headers.get('cookie') || '';
  const token = cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${AUTH_COOKIE}=`))?.slice(AUTH_COOKIE.length + 1);
  return verifySessionToken(token);
};

const actorAllowed = (session: Awaited<ReturnType<typeof verifySessionToken>>, recipientUsername: string) => {
  if (!session) return false;
  if (session.isGlobalAdmin) return true;
  const keys = [session.username, session.employeeCode, session.employeeId].map((value) => String(value || '').trim().toUpperCase());
  return keys.includes(recipientUsername.trim().toUpperCase()) || keys.includes('P0146');
};

const previewFor = async (confirmationId: string) => {
  const batchPreview = await readBackupOffsiteBatch(confirmationId);
  if (batchPreview) {
    return {
      batch: batchPreview.batch,
      records: batchPreview.records,
      record: batchPreview.records[0] || null,
    };
  }
  const record = await readBackupOffsiteConfirmation(confirmationId);
  if (!record) return null;
  return { batch: null, records: [record], record };
};

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const token = url.searchParams.get('token') || '';
    const payload = verifyBackupOffsiteConfirmToken(token);
    const session = await sessionFrom(request);
    const preview = await previewFor(payload.confirmationId);
    if (!preview) return err(404, 'Backup confirmation record was not found.');
    return ok({
      authenticated: Boolean(session),
      authorized: actorAllowed(session, payload.recipientUsername),
      requiresLogin: !session,
      ...preview,
    });
  } catch (error) {
    return err(400, error instanceof Error ? error.message : 'Unable to load backup confirmation.');
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({})) as {
      token?: string;
      confirmationId?: string;
      takenOffServer?: boolean;
      note?: string;
    };
    const session = await sessionFrom(request);
    if (!session) return err(401, 'Sign in to confirm this backup.');

    let confirmationId = String(body.confirmationId || '').trim();
    if (body.token) {
      const payload = verifyBackupOffsiteConfirmToken(body.token);
      if (!actorAllowed(session, payload.recipientUsername)) {
        return err(403, 'Only P0146 can confirm this backup.');
      }
      confirmationId = payload.confirmationId;
    } else if (!session.isGlobalAdmin && String(session.employeeCode || session.username).toUpperCase() !== 'P0146') {
      return err(403, 'Only P0146 can confirm this backup.');
    }

    if (!confirmationId || typeof body.takenOffServer !== 'boolean') {
      return err(400, 'confirmationId and takenOffServer are required.');
    }

    const result = await confirmBackupOffsiteStatus({
      confirmationId,
      takenOffServer: body.takenOffServer,
      actor: session.fullName || session.username,
      note: body.note,
    });
    return ok(result);
  } catch (error) {
    return err(400, error instanceof Error ? error.message : 'Unable to confirm backup status.');
  }
}
