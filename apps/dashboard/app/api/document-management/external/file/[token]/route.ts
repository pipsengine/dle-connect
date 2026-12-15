import { NextRequest, NextResponse } from 'next/server';
import { DocumentRuleError, readExternalSignFile } from '@/lib/document-management/repository';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: NextRequest, context: { params: Promise<{ token: string }> }) {
  const { token } = await context.params;
  const code = request.headers.get('x-external-code') || '';
  try {
    const file = await readExternalSignFile(token, code);
    return new NextResponse(new Uint8Array(file.content), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="${file.fileName.replace(/["\r\n]/g, '')}"`,
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (error) {
    const status = error instanceof DocumentRuleError ? error.status : 500;
    const message = error instanceof Error ? error.message : 'The document could not be loaded.';
    return NextResponse.json({ status: 'error', error: message }, { status });
  }
}
