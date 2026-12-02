import { NextRequest, NextResponse } from 'next/server';
import { authorizeManHours } from '@/lib/project-man-hours/authorize';
import { listDeliveries } from '@/lib/project-man-hours/repository';
import { runManHourDailyDispatch } from '@/lib/project-man-hours/scheduler';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const dateOnly = (value: unknown) => {
  const text = String(value || '');
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : '';
};

export async function GET(request: NextRequest) {
  const access = await authorizeManHours(request);
  if (!access) return NextResponse.json({ error: 'Unauthenticated' }, { status: 401 });
  if (!access.view) return NextResponse.json({ error: 'You do not have permission to view man-hour deliveries.' }, { status: 403 });
  try {
    const rows = await listDeliveries(40);
    const visible = access.administer ? rows : rows.filter((row) => row.recipientId.startsWith(`${access.userId}~`));
    return NextResponse.json({
      rows: visible.map((row) => ({
        ...row,
        email: access.administer || row.recipientId.startsWith(`${access.userId}~`) ? row.email : '',
      })),
    });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Unable to list deliveries.' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const access = await authorizeManHours(request);
  if (!access) return NextResponse.json({ error: 'Unauthenticated' }, { status: 401 });
  if (!access.administer) return NextResponse.json({ error: 'Only Cost Control can send man-hour summary mail.' }, { status: 403 });
  const body = await request.json().catch(() => ({})) as { date?: string; revision?: string; basis?: string };
  const date = dateOnly(body.date);
  if (!date) return NextResponse.json({ error: 'Choose a work date.' }, { status: 400 });
  const revision = String(body.revision || '').trim();
  if (!revision || !/^[A-Za-z0-9._-]{1,40}$/.test(revision)) {
    return NextResponse.json({ error: 'Revision must be a short reference such as 2.' }, { status: 400 });
  }
  const basis = body.basis === 'approved' ? 'approved' : 'booked';
  try {
    const results = await runManHourDailyDispatch({ date, revision, basis });
    return NextResponse.json({ results });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Unable to send the summary.' }, { status: 500 });
  }
}
