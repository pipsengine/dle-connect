import { NextRequest, NextResponse } from 'next/server';
import { documentActorFrom } from '@/lib/document-management/actor';
import { deleteDocumentFiles, DocumentRuleError } from '@/lib/document-management/repository';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function DELETE(request: NextRequest) {
  const actor = await documentActorFrom(request);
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
