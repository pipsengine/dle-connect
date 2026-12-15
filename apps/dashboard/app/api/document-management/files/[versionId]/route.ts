import { NextRequest, NextResponse } from 'next/server';
import { AUTH_COOKIE, verifySessionToken } from '@/lib/auth/session';
import { DocumentRuleError, readDocumentFile, saveDocumentFile, type DocumentActor } from '@/lib/document-management/repository';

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
  const message = error instanceof Error ? error.message : 'The file could not be stored in DLE Enterprise.';
  return NextResponse.json({ status: 'error', error: message }, { status });
};

export async function GET(request: NextRequest, context: { params: Promise<{ versionId: string }> }) {
  const actor = await actorFrom(request);
  if (!actor) return NextResponse.json({ status: 'error', error: 'Unauthenticated' }, { status: 401 });
  const { versionId } = await context.params;
  try {
    const file = await readDocumentFile(actor, versionId);
    return new NextResponse(new Uint8Array(file.content), {
      status: 200,
      headers: {
        'Content-Type': file.mimeType,
        'Content-Disposition': `inline; filename="${file.fileName.replace(/["\r\n]/g, '')}"`,
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (error) {
    if (!(error instanceof DocumentRuleError) || error.status >= 500) {
      console.error('[document-management] file read failed', versionId, error instanceof Error ? error.message : error);
    }
    return fail(error);
  }
}

export async function PUT(request: NextRequest, context: { params: Promise<{ versionId: string }> }) {
  const actor = await actorFrom(request);
  if (!actor) return NextResponse.json({ status: 'error', error: 'Unauthenticated' }, { status: 401 });
  const { versionId } = await context.params;
  try {
    const form = await request.formData();
    const entry = form.get('file');
    if (!(entry instanceof File)) return NextResponse.json({ status: 'error', error: 'Choose a file to upload.' }, { status: 400 });
    const bytes = Buffer.from(await entry.arrayBuffer());
    await saveDocumentFile(actor, versionId, { name: entry.name || 'document', type: entry.type || 'application/octet-stream', bytes });
    return NextResponse.json({ status: 'success' });
  } catch (error) {
    if (!(error instanceof DocumentRuleError) || error.status >= 500) {
      console.error('[document-management] file store failed', versionId, error instanceof Error ? error.message : error);
    }
    return fail(error);
  }
}
