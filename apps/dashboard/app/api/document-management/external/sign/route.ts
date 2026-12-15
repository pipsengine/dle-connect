import { NextRequest, NextResponse } from 'next/server';
import { DocumentRuleError, submitExternalDecision } from '@/lib/document-management/repository';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  try {
    const form = await request.formData();
    const entry = form.get('file');
    if (!(entry instanceof File)) return NextResponse.json({ status: 'error', error: 'The signed PDF is missing.' }, { status: 400 });
    const result = await submitExternalDecision({
      token: String(form.get('token') || ''),
      code: String(form.get('code') || ''),
      action: 'approve',
      comment: String(form.get('comment') || ''),
      method: String(form.get('method') || ''),
      file: Buffer.from(await entry.arrayBuffer()),
    });
    return NextResponse.json({ status: 'success', ...result });
  } catch (error) {
    const status = error instanceof DocumentRuleError ? error.status : 500;
    const message = error instanceof Error ? error.message : 'The signature could not be recorded.';
    return NextResponse.json({ status: 'error', error: message }, { status });
  }
}
