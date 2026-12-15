import { NextRequest, NextResponse } from 'next/server';
import { DocumentRuleError, openExternalSign, submitExternalDecision } from '@/lib/document-management/repository';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const fail = (error: unknown) => {
  const status = error instanceof DocumentRuleError ? error.status : 500;
  const message = error instanceof Error ? error.message : 'The signing link could not be opened.';
  return NextResponse.json({ status: 'error', error: message }, { status });
};

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null) as { token?: unknown; code?: unknown; action?: unknown; comment?: unknown } | null;
  const token = String(body?.token || '');
  const code = String(body?.code || '');
  const action = String(body?.action || 'open');
  try {
    if (action === 'open') {
      const data = await openExternalSign(token, code);
      return NextResponse.json({ status: 'success', data });
    }
    if (action !== 'approve' && action !== 'reject' && action !== 'changes') {
      return NextResponse.json({ status: 'error', error: 'Choose a response.' }, { status: 400 });
    }
    const result = await submitExternalDecision({ token, code, action, comment: String(body?.comment || '') });
    return NextResponse.json({ status: 'success', ...result });
  } catch (error) {
    return fail(error);
  }
}
