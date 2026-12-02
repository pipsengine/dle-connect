import { NextRequest, NextResponse } from 'next/server';
import { authorizeManHours } from '@/lib/project-man-hours/authorize';
import { filtersFrom, presentManHours } from '@/lib/project-man-hours/present';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  const access = await authorizeManHours(request);
  if (!access) return NextResponse.json({ error: 'Unauthenticated' }, { status: 401 });
  if (!access.view) return NextResponse.json({ error: 'You do not have permission to view project man-hours.' }, { status: 403 });
  try {
    const filters = filtersFrom(request.nextUrl.searchParams);
    const fresh = request.nextUrl.searchParams.get('fresh') === '1';
    return NextResponse.json(await presentManHours(access, filters, fresh));
  } catch (error) {
    console.error('[project-man-hours]', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Unable to load man-hours.' },
      { status: 500 },
    );
  }
}
