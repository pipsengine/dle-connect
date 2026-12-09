import { NextRequest, NextResponse } from 'next/server';
import { AUTH_COOKIE, verifySessionToken } from '@/lib/auth/session';
import { deleteDocumentFiles, DocumentRuleError, type DocumentActor } from '@/lib/document-management/repository';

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

export async function DELETE(request: NextRequest) {
  const actor = await actorFrom(request);
  if (!actor) return NextResponse.json({ status: 'error', error: 'Unauthenticated' }, { status: 401 });
  const body = await request.json().catch(() => null);
  const ids = Array.isArray(body?.ids) ? body.ids.map((id: unknown) => String(id)) : [];
  try {
    await deleteDocumentFiles(actor, ids);
    return NextResponse.json({ status: 'success' });
  } catch (error) {
    const status = error instanceof DocumentRuleError ? error.status : 500;
    const message = error instanceof Error ? error.message : 'The file could not be removed.';
    return NextResponse.json({ status: 'error', error: message }, { status });
  }
}
