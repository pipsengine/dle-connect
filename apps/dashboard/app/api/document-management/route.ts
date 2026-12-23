import { NextRequest, NextResponse } from 'next/server';
import { documentActorFrom } from '@/lib/document-management/actor';
import { applyDocumentDelta, DocumentRuleError, loadDocumentWorkspace, type DocumentDelta } from '@/lib/document-management/repository';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const fail = (error: unknown) => {
  const status = error instanceof DocumentRuleError ? error.status : 500;
  const message = error instanceof Error ? error.message : 'Document Management could not reach DLE Enterprise.';
  return NextResponse.json({ status: 'error', error: message }, { status });
};

export async function GET(request: NextRequest) {
  const actor = await documentActorFrom(request);
  if (!actor) return NextResponse.json({ status: 'error', error: 'Unauthenticated' }, { status: 401 });
  try {
    const data = await loadDocumentWorkspace(actor);
    return NextResponse.json({ status: 'success', data });
  } catch (error) {
    return fail(error);
  }
}

export async function POST(request: NextRequest) {
  const actor = await documentActorFrom(request);
  if (!actor) return NextResponse.json({ status: 'error', error: 'Unauthenticated' }, { status: 401 });
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') return NextResponse.json({ status: 'error', error: 'Request body is required.' }, { status: 400 });
  try {
    const saved = await applyDocumentDelta(actor, body as DocumentDelta);
    return NextResponse.json({ status: 'success', deliveries: saved.deliveries, refs: saved.refs });
  } catch (error) {
    return fail(error);
  }
}
