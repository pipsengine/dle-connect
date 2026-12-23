import { NextRequest, NextResponse } from 'next/server';
import { documentActorFrom } from '@/lib/document-management/actor';
import { DocumentRuleError } from '@/lib/document-management/repository';
import { sendManualDocumentReminder } from '@/lib/document-management/reminder-service';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const fail = (error: unknown) => {
  const status = error instanceof DocumentRuleError ? error.status : 500;
  const message = error instanceof Error ? error.message : 'The reminder could not be sent.';
  return NextResponse.json({ status: 'error', error: message }, { status });
};

export async function POST(request: NextRequest) {
  const actor = await documentActorFrom(request);
  if (!actor) return NextResponse.json({ status: 'error', error: 'Unauthenticated' }, { status: 401 });
  const body = await request.json().catch(() => null) as { documentId?: unknown } | null;
  const documentId = String(body?.documentId || '').trim();
  if (!documentId) return NextResponse.json({ status: 'error', error: 'A document is required.' }, { status: 400 });
  try {
    const result = await sendManualDocumentReminder(actor, documentId);
    return NextResponse.json({ status: 'success', data: result });
  } catch (error) {
    return fail(error);
  }
}
