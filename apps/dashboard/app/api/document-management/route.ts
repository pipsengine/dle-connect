import { NextRequest, NextResponse } from 'next/server';
import { AUTH_COOKIE, verifySessionToken } from '@/lib/auth/session';
import { applyDocumentDelta, DocumentRuleError, loadDocumentWorkspace, type DocumentActor, type DocumentDelta } from '@/lib/document-management/repository';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const actorFrom = async (request: NextRequest): Promise<DocumentActor | null> => {
  const session = await verifySessionToken(request.cookies.get(AUTH_COOKIE)?.value);
  if (!session) return null;
  const headerPermissions = (request.headers.get('x-auth-permissions') || '').split(',').map((item) => item.trim()).filter(Boolean);
  return {
    session,
    permissions: [...new Set([...headerPermissions, ...(session.permissions || [])])],
    isGlobalAdmin: request.headers.get('x-auth-global-admin') === '1' || Boolean(session.isGlobalAdmin),
  };
};

const fail = (error: unknown) => {
  const status = error instanceof DocumentRuleError ? error.status : 500;
  const message = error instanceof Error ? error.message : 'Document Management could not reach DLE Enterprise.';
  return NextResponse.json({ status: 'error', error: message }, { status });
};

export async function GET(request: NextRequest) {
  const actor = await actorFrom(request);
  if (!actor) return NextResponse.json({ status: 'error', error: 'Unauthenticated' }, { status: 401 });
  try {
    const data = await loadDocumentWorkspace(actor);
    return NextResponse.json({ status: 'success', data });
  } catch (error) {
    return fail(error);
  }
}

export async function POST(request: NextRequest) {
  const actor = await actorFrom(request);
  if (!actor) return NextResponse.json({ status: 'error', error: 'Unauthenticated' }, { status: 401 });
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') return NextResponse.json({ status: 'error', error: 'Request body is required.' }, { status: 400 });
  try {
    const deliveries = await applyDocumentDelta(actor, body as DocumentDelta);
    return NextResponse.json({ status: 'success', deliveries });
  } catch (error) {
    return fail(error);
  }
}
