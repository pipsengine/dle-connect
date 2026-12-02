import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { AUTH_COOKIE, verifySessionToken } from '@/lib/auth/session';
import { canViewAllPaymentRequests, isMdCeoActor } from '@/lib/finance-intelligence/payment-access';
import { permissionsForRoles } from '@/lib/auth/rbac';
import { buildFinanceCommandCentre } from '@/lib/finance-intelligence/command-centre-service';
import { buildFinanceExecutiveOverview } from '@/lib/finance-intelligence/executive-overview-service';
import { ExecutiveFilterError } from '@/lib/finance-intelligence/executive-overview';
import { buildReportExport, reportFileName } from '@/lib/finance-intelligence/reporting-export';
import { buildFinanceReportingDashboard, canReadFinanceReports, findReportingReport, recordReportExport } from '@/lib/finance-intelligence/reporting-dashboard-service';
import { applyReportingTabAction, exportReportingTabRow, isReportingTab, loadReportingTab } from '@/lib/finance-intelligence/reporting-tabs-service';
import {
  buildFinanceApprovalCentre,
  buildFinanceBadges,
  listFinanceApprovalRequests,
} from '@/lib/finance-intelligence/store';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const jsonOk = <T,>(data: T) => NextResponse.json({ status: 'success', data }, { headers: { 'Cache-Control': 'no-store' } });
const jsonErr = (status: number, error: string) => NextResponse.json({ status: 'error', error }, { status });

const resolveReportActor = async () => {
  const jar = await cookies();
  const token = jar.get(AUTH_COOKIE)?.value;
  const session = token ? await verifySessionToken(token) : null;
  if (!session) return null;
  return {
    actorCode: String(session.employeeCode || session.employeeId || session.username || session.sub || '').trim(),
    actorName: session.fullName || session.username || session.sub || '',
    roles: session.roles || [],
    permissions: session.isGlobalAdmin ? ['*'] : permissionsForRoles(session.roles || []),
    isGlobalAdmin: Boolean(session.isGlobalAdmin),
    department: session.department || '',
    unit: session.unit || '',
  };
};

const resolveBadgeActor = async () => {
  const jar = await cookies();
  const token = jar.get(AUTH_COOKIE)?.value;
  const session = token ? await verifySessionToken(token) : null;
  const actorCode = String(session?.employeeCode || session?.employeeId || session?.username || session?.sub || '').trim();
  const actor = {
    actorCode,
    roles: session?.roles || [],
    isGlobalAdmin: Boolean(session?.isGlobalAdmin),
  };
  return {
    actorCode,
    includeMdCeoStage: isMdCeoActor(actor),
  };
};

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const view = String(searchParams.get('view') || 'command-centre');

    if (view === 'badges') {
      const actor = await resolveBadgeActor();
      return jsonOk(await buildFinanceBadges(actor));
    }
    if (view === 'approval-centre') {
      return jsonOk(await buildFinanceApprovalCentre());
    }
    if (view === 'reporting' || view === 'reporting-export') {
      const actor = await resolveReportActor();
      if (!actor) return jsonErr(401, 'Sign in to view financial reports.');
      if (!canReadFinanceReports(actor)) return jsonErr(403, 'You do not have access to financial reports.');
      const filters = {
        company: searchParams.get('company') || undefined,
        year: searchParams.get('year') || undefined,
        period: searchParams.get('period') || undefined,
        currency: searchParams.get('currency') || undefined,
      };
      try {
        if (view === 'reporting-export') {
          const format = String(searchParams.get('format') || '').toLowerCase();
          if (format !== 'pdf' && format !== 'xlsx' && format !== 'pptx') return jsonErr(400, 'Choose a pdf, xlsx or pptx export.');
          const report = await findReportingReport(String(searchParams.get('id') || ''), filters);
          if (!report) return jsonErr(404, 'That report is not in the authorised catalogue.');
          const file = buildReportExport(report, format);
          await recordReportExport({ reportId: report.id, format, actorCode: actor.actorCode, actorName: actor.actorName }).catch(() => undefined);
          return new NextResponse(new Uint8Array(file.body), {
            headers: {
              'Content-Type': file.contentType,
              'Content-Disposition': `attachment; filename="${reportFileName(report, file.extension)}"`,
              'Cache-Control': 'no-store',
            },
          });
        }
        return jsonOk(await buildFinanceReportingDashboard(filters));
      } catch (error) {
        if (error instanceof ExecutiveFilterError) return jsonErr(400, error.message);
        throw error;
      }
    }
    if (view === 'reporting-tab' || view === 'reporting-tab-export') {
      const actor = await resolveReportActor();
      if (!actor) return jsonErr(401, 'Sign in to view financial reports.');
      if (!canReadFinanceReports(actor)) return jsonErr(403, 'You do not have access to financial reports.');
      const tab = String(searchParams.get('tab') || '');
      if (!isReportingTab(tab)) return jsonErr(400, 'Choose a reporting tab.');
      const filters = {
        company: searchParams.get('company') || undefined,
        year: searchParams.get('year') || undefined,
        period: searchParams.get('period') || undefined,
        currency: searchParams.get('currency') || undefined,
      };
      try {
        if (view === 'reporting-tab-export') {
          const format = String(searchParams.get('format') || '').toLowerCase();
          if (format !== 'pdf' && format !== 'xlsx' && format !== 'pptx') return jsonErr(400, 'Choose a pdf, xlsx or pptx export.');
          const exported = await exportReportingTabRow(String(searchParams.get('id') || ''), format, filters);
          if (!exported) return jsonErr(404, 'That report is not in the authorised catalogue.');
          await recordReportExport({ reportId: exported.report.id, format, actorCode: actor.actorCode, actorName: actor.actorName }).catch(() => undefined);
          return new NextResponse(new Uint8Array(exported.file.body), {
            headers: {
              'Content-Type': exported.file.contentType,
              'Content-Disposition': `attachment; filename="${exported.fileName}"`,
              'Cache-Control': 'no-store',
            },
          });
        }
        return jsonOk(await loadReportingTab(tab, filters));
      } catch (error) {
        if (error instanceof ExecutiveFilterError) return jsonErr(400, error.message);
        throw error;
      }
    }
    if (view === 'executive') {
      const actor = await resolveReportActor();
      if (!actor) return jsonErr(401, 'Sign in to view executive financials.');
      if (!canViewAllPaymentRequests(actor)) return jsonErr(403, 'You do not have access to executive financials.');
      try {
        return jsonOk(await buildFinanceExecutiveOverview({
          company: searchParams.get('company') || undefined,
          year: searchParams.get('year') || undefined,
          period: searchParams.get('period') || undefined,
          currency: searchParams.get('currency') || undefined,
        }));
      } catch (error) {
        if (error instanceof ExecutiveFilterError) return jsonErr(400, error.message);
        throw error;
      }
    }
    if (view === 'approvals') {
      const status = searchParams.get('status') || undefined;
      const mineFor = searchParams.get('mineFor') || undefined;
      return jsonOk({ rows: await listFinanceApprovalRequests({ status, mineFor }) });
    }

    return jsonOk(await buildFinanceCommandCentre());
  } catch (error) {
    return jsonErr(500, error instanceof Error ? error.message : 'Unable to load finance workspace.');
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => null) as {
      view?: string;
      tab?: string;
      action?: string;
      id?: string;
      values?: Record<string, string>;
      company?: string;
      year?: string;
      period?: string;
      currency?: string;
    } | null;
    if (body?.view !== 'reporting-tab') return jsonErr(404, 'That finance action is not available.');
    const actor = await resolveReportActor();
    if (!actor) return jsonErr(401, 'Sign in to update financial reports.');
    if (!canReadFinanceReports(actor)) return jsonErr(403, 'You do not have access to update financial reports.');
    const tab = String(body.tab || '');
    if (!isReportingTab(tab)) return jsonErr(400, 'Choose a reporting tab.');
    try {
      const snapshot = await applyReportingTabAction({
        tab,
        action: String(body.action || ''),
        id: body.id,
        values: body.values,
        filters: { company: body.company, year: body.year, period: body.period, currency: body.currency },
        actor,
      });
      return jsonOk(snapshot);
    } catch (error) {
      if (error instanceof ExecutiveFilterError) return jsonErr(400, error.message);
      return jsonErr(400, error instanceof Error ? error.message : 'The finance register rejected that change.');
    }
  } catch (error) {
    return jsonErr(500, error instanceof Error ? error.message : 'Unable to update the finance register.');
  }
}
