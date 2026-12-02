import { NextRequest, NextResponse } from 'next/server';
import { authorizeManHours } from '@/lib/project-man-hours/authorize';
import { exportTabFrom, reportPdf, reportPdfLines, reportWorkbook } from '@/lib/project-man-hours/export-pack';
import { filtersFrom, presentManHours } from '@/lib/project-man-hours/present';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  const access = await authorizeManHours(request);
  if (!access) return NextResponse.json({ error: 'Unauthenticated' }, { status: 401 });
  if (!access.view) return NextResponse.json({ error: 'You do not have permission to export project man-hours.' }, { status: 403 });
  try {
    const params = request.nextUrl.searchParams;
    const filters = filtersFrom(params);
    const presented = await presentManHours(access, filters, params.get('fresh') === '1');
    const tab = exportTabFrom(params.get('tab') || params.get('formatTab'));
    const format = params.get('format') === 'pdf' ? 'pdf' : 'xlsx';
    const title = `Timesheets and Man-Hours ${filters.from || 'all'} to ${filters.to || 'all'}`;
    if (format === 'pdf') {
      const body = reportPdf(reportPdfLines({
        rows: presented.rows,
        plans: presented.plans,
        tab,
        costAccess: presented.costAccess,
        title,
        basis: filters.basis || 'booked',
      }));
      return new NextResponse(new Uint8Array(body), {
        status: 200,
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `attachment; filename="DLE-Man-Hours-${tab}.pdf"`,
        },
      });
    }
    const body = reportWorkbook({
      rows: presented.rows,
      plans: presented.plans,
      tab,
      groupBy: filters.groupBy,
      costAccess: presented.costAccess,
      title,
    });
    return new NextResponse(new Uint8Array(body), {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="DLE-Man-Hours-${tab}.xlsx"`,
      },
    });
  } catch (error) {
    console.error('[project-man-hours export]', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Unable to export man-hours.' },
      { status: 500 },
    );
  }
}
