import { NextResponse } from 'next/server';
import { invalidateHrisEmployeeCaches } from '@/lib/hris-employee-cache';
import { invalidatePayrollEmployeeCache } from '@/lib/payroll-employee-source';
import { buildPayrollCalculationFromSnapshot, calculatePayrollForPeriod } from '@/lib/payroll-calculation-service';
import { GM_OPERATIONS_FALLBACK_FX } from '@/lib/gm-operations-goal-seek';
import { applyNayakGoalSeekToRecords } from '@/lib/nayak-goal-seek';
import { applySeniorUsdHalfPackageToRecords } from '@/lib/senior-usd-half-package';
import { resolvePayrollRunUsdNgnRate } from '@/lib/payroll-run-fx';
import { writePayrollEmployeeOption } from '@/lib/payroll-employee-options-store';
import { getActivePayrollPeriod, closePayrollPeriodRecord } from '@/lib/payroll-period-store';
import { runPayrollCutoverBackup } from '@/lib/payroll-cutover-backup-service';
import { buildManagementPayload } from '@/lib/payroll-payload-service';
import { appendPayrollAudit, capturePayrollSnapshot, getPayrollRunForPeriod, listPayrollAudit, readPayrollSnapshot, savePayrollRun, type UnifiedPayrollRun } from '@/lib/payroll-run-store';
import { addPayrollRunComment, listPayrollRunComments, payrollCommentAccessForPeriod } from '@/lib/payroll-run-comments-store';
import { normalizePayrollCommentPeriod } from '@/lib/payroll-run-comments';
import { normalizePayrollApprovalAction } from '@/lib/payroll-approval-workflow';
import { managementPermissions, payrollSessionContext, processingPermissions } from '@/lib/payroll-session';
import { executePayrollWorkflowAction } from '@/lib/payroll-workflow-service';
import { resolveWorkflowLinkOriginFromRequest } from '@/lib/public-app-url';
import { FINANCE_ONLY_PAYROLL_ACTIONS, hasPayrollSalaryReviewAccess, isFinancePayrollOnlyUser } from '@/lib/access/payroll-access';
import { buildExcelHtml, buildExcelWorkbookXml, excelMimeType, tableExportResponse } from '@/lib/excel-export';
import { buildStatutoryHubExportTable, isStatutoryHubReport } from '@/lib/statutory-tab-export';
import { buildSageJournalCsv, buildSageJournalExportRows, savePayrollJournalMappings } from '@/lib/payroll-journal-service';
import { buildSalarySetupExportReport } from '@/lib/payroll-salary-setup-export';
import { buildPayrollReviewExportReport, previousPayrollPeriod } from '@/lib/payroll-review-export';
import { buildOfficialPayrollExcelWorksheets, isOfficialPayrollExcelReport } from '@/lib/payroll-official-excel-export';
import {
  buildDayratePaymentScheduleXlsx,
  dayrateScheduleXlsxMimeType,
} from '@/lib/dayrate-schedule-template-export';
import { isDleUsdPayrollEmployee } from '@/lib/payroll-bank-schedule-packs';
import { isPensionEligibleStaff } from '@/lib/payroll-employee-classification';
import { displayEmploymentGrade } from '@/lib/payroll-earnings-engine';
import { readPayrollEmployees } from '@/lib/payroll-employee-source';
import { readPayrollSnapshotsByPeriods } from '@/lib/payroll-run-store';
import { normalizePayrollCompany, resolvePayrollCompany } from '@/lib/payroll-schedule-scope';

const jsonOk = <T,>(data: T) => NextResponse.json({ status: 'success', data });
const jsonErr = (status: number, error: string) => NextResponse.json({ status: 'error', error }, { status });
const jsonSoftErr = (error: string) => NextResponse.json({ status: 'error', error });
const nowIso = () => new Date().toISOString();
const roundMoney = (value: number) => Math.round((Number.isFinite(value) ? value : 0) * 100) / 100;
const compact = (value: unknown) => String(value || '').trim();

const emptyPayload = async (request: Request, error: unknown) => {
  const { role, isGlobalAdmin, permissions } = await payrollSessionContext(request);
  const message = error instanceof Error ? error.message : 'Payroll data is temporarily unavailable.';
  const period = await getActivePayrollPeriod().catch(() => '2026-05');
  const auditTrail = await listPayrollAudit(50).catch(() => []);
  return {
    generatedAt: nowIso(),
    source: 'Payroll service fallback',
    dataSource: { source: 'Payroll service fallback', databaseAvailable: false, warning: message, employeeCount: 0 },
    role,
    permissions: managementPermissions(role, { isGlobalAdmin, permissions }),
    access: { financeOnlyAccess: false, salaryReviewAccess: false },
    period,
    periodLabel: period,
    summary: {
      totalEmployees: 0,
      payrollEligible: 0,
      readyEmployees: 0,
      reviewEmployees: 0,
      blockedEmployees: 0,
      payrollCoveragePct: 0,
      grossPay: 0,
      deductions: 0,
      netPay: 0,
      basePay: 0,
      allowances: 0,
      exceptionCount: 1,
    },
    runs: [],
    records: [],
    exceptions: [{ id: 'payroll-service-error', employeeId: 'SYSTEM', employeeName: 'Payroll Management', issue: message, severity: 'High' as const, owner: 'System Administrator' }],
    breakdowns: { byPayrollGroup: [], byDepartment: [], byEmploymentType: [] },
    controls: [
      { id: 'master-data', label: 'Master Data Validation', status: 'Unavailable', tone: 'red' },
      { id: 'statutory', label: 'PAYE and Pension Estimate', status: 'Unavailable', tone: 'red' },
      { id: 'approval', label: 'Segregated Approval', status: 'Paused', tone: 'amber' },
      { id: 'audit', label: 'Payroll Audit Trail', status: 'Enabled', tone: 'cyan' },
    ],
    workflow: { currentStatus: 'Validation', nextOwner: 'System Administrator', blockedActions: [`Payroll data could not be loaded: ${message}`], approvalStage: 'Data unavailable' },
    auditTrail,
    artifacts: [],
  };
};

const payrollExportColumns = ['Employee ID', 'Name', 'Department', 'Employment Grade', 'Type', 'Status', 'Payroll Group', 'Salary Structure', 'Daily Rate', 'Hourly Rate', 'Currency', 'Gross Pay', 'Deductions', 'Net Pay', 'Payroll Status', 'Exceptions'];
const payrollExportRows = (records: any[]) => records.map((r) => [
  r.employeeId, r.fullName, r.department, r.employmentGrade || displayEmploymentGrade(r), r.employmentType, r.employmentStatus, r.payrollGroup, r.salaryStructure || r.salaryGrade, r.ratePerDay ?? '', r.ratePerHour ?? '', r.payCurrency, r.grossPay, r.deductions, r.netPay, r.payrollStatus, (r.exceptions || []).join('; '),
]);

const stampEmploymentGrades = <T extends { employeeId?: string; employeeCode?: string; fullName?: string; salaryGrade?: unknown; jobGrade?: unknown; employmentGrade?: string }>(
  records: T[],
  employees: Array<{ employeeCode?: string | null; employeeId?: string | null; fullName?: string | null; salaryGrade?: string | null; jobGrade?: string | null }>,
) => {
  const grades = new Map<string, { salaryGrade?: string | null; jobGrade?: string | null }>();
  for (const employee of employees) {
    for (const key of [employee.employeeCode, employee.employeeId, employee.fullName]) {
      const token = compact(key).toUpperCase();
      if (token) grades.set(token, employee);
    }
  }
  return records.map((record) => {
    const directory = grades.get(compact(record.employeeCode).toUpperCase())
      || grades.get(compact(record.employeeId).toUpperCase())
      || grades.get(compact(record.fullName).toUpperCase());
    return {
      ...record,
      employmentGrade: displayEmploymentGrade(record, directory),
    };
  });
};

const reportTitle = (report: string) => ({
  'payroll-summary': 'Payroll Summary Report',
  'payroll-register': 'Payroll Register',
  'salary-analysis': 'Salary Analysis Report',
  'tax-report': 'PAYE Tax Report',
  'pension-report': 'Pension Report',
  'deduction-report': 'Deduction Report',
  'bank-payment-report': 'Bank Payment Report',
  'bank-schedule': 'Bank Salary Schedule',
  'payroll-detail': 'Official Payroll Detail',
  'dayrate-schedule': 'Daily Rate Payment Schedule',
  'compliance-report': 'Compliance Report',
  'audit-report': 'Payroll Audit Report',
  'executive-analytics': 'Executive Payroll Analytics',
  'salary-setup': 'Employee Salary Setup',
  'payroll-review': 'Payroll Review (Month-on-Month)',
  'journal-sage': 'Sage Payroll Journal',
  'payroll-journal': 'Payroll Journal',
  'statutory-overview': 'Statutory Overview',
  'statutory-compliance': 'Statutory Compliance',
  'statutory-exceptions': 'Statutory Exceptions',
}[report] || 'Payroll Register');

const storedPackCalculation = async (
  period: string,
  pack: 'salaried' | 'daily-rate',
  company: 'DLE' | 'DLPC' | null,
  scheduleId?: string | null,
) => {
  if (!period) return null;
  const run = await getPayrollRunForPeriod(period, pack, company || 'DLE', scheduleId).catch(() => null);
  if (!run) return null;
  const snapshot = await readPayrollSnapshot(run.id);
  if (!snapshot?.records?.length) return null;
  return buildPayrollCalculationFromSnapshot(period, snapshot);
};

const loadReviewRecordsForPeriod = async (period: string) => {
  if (!period) return [];
  const snapshots = await readPayrollSnapshotsByPeriods([period]);
  const snapshot = snapshots.get(period);
  if (snapshot?.records?.length) {
    const payrollFx = await resolvePayrollRunUsdNgnRate(period).catch(() => null);
    const quotedRate = Number(payrollFx?.rate);
    const goalSeekFx = quotedRate > 0 ? quotedRate : GM_OPERATIONS_FALLBACK_FX;
    return applySeniorUsdHalfPackageToRecords(
      applyNayakGoalSeekToRecords(snapshot.records, period, goalSeekFx),
      period,
      goalSeekFx,
    );
  }
  return [];
};

const dailyRateDaysWorked = (record: {
  timesheetDaysWorked?: number | string | null;
  timesheetWeekdayDays?: number | string | null;
  timesheetSaturdayDays?: number | string | null;
  timesheetSundayDays?: number | string | null;
  daysWorked?: number | string | null;
  grossPay?: number | string | null;
}) => {
  const gross = Number(record?.grossPay || 0);
  if (Number.isFinite(gross) && gross > 0) return 1;
  const days = Number(record?.timesheetWeekdayDays || 0)
    + Number(record?.timesheetSaturdayDays || 0)
    + Number(record?.timesheetSundayDays || 0)
    + Number(record?.timesheetDaysWorked || 0)
    + Number(record?.daysWorked || 0);
  return days > 0 ? days : 0;
};

const employeeWorkedInPeriod = (record: {
  isDailyRate?: boolean;
  timesheetDaysWorked?: number | string | null;
  daysWorked?: number | string | null;
}) => {
  // Salaried / stipend staff are always included.
  // Daily-rate export must only include employees with Days Worked > 0 for the period.
  if (!record?.isDailyRate) return true;
  return dailyRateDaysWorked(record) > 0;
};

const filterExportRecords = (records: any[], status: string | null, pack?: string | null, currency?: string | null, company?: string | null) => {
  // Daily Rate pack sheet: always require days worked, even if isDailyRate flag is missing.
  const worked = records.filter((record) => {
    if (pack === 'daily-rate') return dailyRateDaysWorked(record) > 0;
    return employeeWorkedInPeriod(record);
  });
  const byStatus = status && status !== 'All'
    ? worked.filter((record) => record.payrollStatus === status)
    : worked;
  const companyCode = normalizePayrollCompany(company);
  const byCompany = companyCode
    ? byStatus.filter((record) => resolvePayrollCompany(record) === companyCode)
    : byStatus;
  const currencyToken = String(currency || '').trim().toLowerCase();
  if (!currencyToken || currencyToken === 'all') return byCompany;
  if (currencyToken === 'usd' || currencyToken === 'dle-usd' || currencyToken === 'dle_usd') {
    return byCompany.filter((record) => isDleUsdPayrollEmployee(record));
  }
  if (currencyToken === 'ngn' || currencyToken === 'naira') {
    return byCompany.filter((record) => !isDleUsdPayrollEmployee(record));
  }
  return byCompany;
};

const csvFromReport = (reportData: { columns: string[]; rows: unknown[][] }) => {
  const escape = (value: unknown) => `"${String(value ?? '').replace(/"/g, '""')}"`;
  const lines = reportData.rows.map((row) => row.map(escape).join(','));
  return [reportData.columns.join(','), ...lines].join('\n');
};

const buildPdfBytes = (title: string, lines: string[]) => {
  const escapePdf = (s: string) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const clean = (s: string) => escapePdf(s.replace(/\r?\n/g, ' ').slice(0, 170));
  const fontSize = 10;
  const lineHeight = 12;
  const startY = 760;
  const x = 40;
  const all = [title, ...lines].slice(0, 55);
  const streamParts: string[] = [];
  streamParts.push(`BT /F1 ${fontSize} Tf ${x} ${startY} Td`);
  for (let i = 0; i < all.length; i++) {
    streamParts.push(`(${clean(all[i] || '')}) Tj`);
    if (i !== all.length - 1) streamParts.push(`0 -${lineHeight} Td`);
  }
  streamParts.push('ET');
  const stream = streamParts.join('\n');
  const encoder = new TextEncoder();
  const xref: number[] = [0];
  let out = '%PDF-1.4\n';
  const pushObj = (obj: string) => {
    xref.push(out.length);
    out += obj;
  };
  pushObj('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  pushObj('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');
  pushObj('3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n');
  pushObj('4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n');
  const streamBytes = encoder.encode(stream);
  pushObj(`5 0 obj\n<< /Length ${streamBytes.length} >>\nstream\n${stream}\nendstream\nendobj\n`);
  const startXref = out.length;
  out += `xref\n0 ${xref.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < xref.length; i++) out += `${String(xref[i]).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${xref.length} /Root 1 0 R >>\nstartxref\n${startXref}\n%%EOF\n`;
  return encoder.encode(out);
};

const buildSpoolHtml = (title: string, subtitle: string, reportData: { columns: string[]; rows: unknown[][] }) => {
  const body = buildExcelHtml({ title, subtitle, sheetName: title.slice(0, 31), columns: reportData.columns, rows: reportData.rows as (string | number)[][] });
  return body.replace('</body>', `<script>window.addEventListener('load', () => { window.setTimeout(() => window.print(), 250); });</script>\n<style>@media print { body { margin: 0; } }</style>\n</body>`);
};

const reportActions = new Set([
  'generate-report', 'export-pdf', 'export-csv', 'export-excel', 'save-report-view', 'schedule-report', 'email-report', 'filter-report',
]);

const reportExport = (records: any[], report: string) => {
  if (report === 'payroll-summary' || report === 'executive-analytics') {
    return {
      columns: ['Metric', 'Value'],
      rows: [
        ['Employees', records.length],
        ['Ready Employees', records.filter((r) => r.payrollStatus === 'Ready').length],
        ['Review Employees', records.filter((r) => r.payrollStatus === 'Review').length],
        ['Blocked Employees', records.filter((r) => r.payrollStatus === 'Blocked').length],
        ['Gross Pay', roundMoney(records.reduce((sum, r) => sum + Number(r.grossPay || 0), 0))],
        ['Deductions', roundMoney(records.reduce((sum, r) => sum + Number(r.deductions || 0), 0))],
        ['Net Pay', roundMoney(records.reduce((sum, r) => sum + Number(r.netPay || 0), 0))],
      ],
    };
  }
  if (report === 'tax-report') {
    return { columns: ['Employee ID', 'Name', 'Department', 'Taxable Pay', 'PAYE', 'Payroll Status', 'Exceptions'], rows: records.map((r) => [r.employeeId, r.fullName, r.department, r.taxablePay ?? '', r.paye ?? 0, r.payrollStatus, (r.exceptions || []).join('; ')]) };
  }
  if (report === 'pension-report') {
    const pensionRows = records.filter((r) => isPensionEligibleStaff({ employeeId: r.employeeId, employeeCode: r.employeeCode || r.employeeId }));
    return {
      columns: ['Employee ID', 'Name', 'Department', 'Gross Pay', 'Pension EE', 'Pension ER Estimate', 'Payroll Status'],
      rows: pensionRows.map((r) => [r.employeeId, r.fullName, r.department, r.grossPay ?? 0, r.pension ?? 0, roundMoney(Number(r.pension || 0) * 1.25), r.payrollStatus]),
    };
  }
  if (report === 'deduction-report' || report === 'compliance-report') {
    return {
      columns: ['Employee ID', 'Name', 'Department', 'PAYE', 'Pension', 'Other / NHF / Union', 'Total Deductions', 'Payroll Status'],
      rows: records.map((r) => {
        const pensionEligible = isPensionEligibleStaff({ employeeId: r.employeeId, employeeCode: r.employeeCode || r.employeeId });
        return [r.employeeId, r.fullName, r.department, r.paye ?? 0, pensionEligible ? (r.pension ?? 0) : '', pensionEligible ? (r.otherDeductions ?? 0) : (r.otherDeductions ?? 0), r.deductions ?? 0, r.payrollStatus];
      }),
    };
  }
  if (report === 'bank-payment-report' || report === 'bank-schedule') {
    return { columns: ['Employee Code', 'Employee Name', 'Bank', 'Account No', 'Sort Code', 'NET Salary', 'Location'], rows: records.map((r) => [r.employeeId, r.fullName, r.bankName || '', r.accountNo || '', r.sortCode || r.branchCode || r.bankCode || '', r.netPay ?? 0, r.location || '']) };
  }
  if (report === 'salary-analysis') {
    return { columns: ['Employee ID', 'Name', 'Department', 'Employment Grade', 'Employment Type', 'Salary Structure', 'Base Pay', 'Allowances', 'Gross Pay', 'Net Pay', 'Payroll Status'], rows: records.map((r) => [r.employeeId, r.fullName, r.department, r.employmentGrade || displayEmploymentGrade(r), r.employmentType, r.salaryStructure || r.salaryGrade, r.basePay ?? 0, r.allowances ?? 0, r.grossPay ?? 0, r.netPay ?? 0, r.payrollStatus]) };
  }
  if (report === 'salary-setup') {
    return buildSalarySetupExportReport(records);
  }
  return { columns: payrollExportColumns, rows: payrollExportRows(records) };
};

const applySuperAdminEndToEndApproval = async (
  run: UnifiedPayrollRun,
  actor: string,
  role: string,
  payload: Awaited<ReturnType<typeof buildManagementPayload>>,
  reason: string,
  comment: string,
  ip: string | null,
) => {
  const stamp = nowIso();
  const auditStep = async (auditAction: string, oldValue: string | null, newValue: string, detail?: string) => {
    await appendPayrollAudit({
      user: actor,
      role,
      action: auditAction,
      record: run.id,
      oldValue,
      newValue,
      reason: reason || 'Global Super Administrator end-to-end payroll workflow approval',
      comment: detail || comment || 'Approved through Global Super Administrator end-to-end workflow override.',
      ip,
    });
  };

  const setStatus = async (auditAction: string, status: UnifiedPayrollRun['status'], detail?: string) => {
    const oldValue = run.status;
    run.status = status;
    await auditStep(auditAction, oldValue, status, detail);
  };

  run.employeeCount = payload.summary.payrollEligible;
  run.grossPay = payload.summary.grossPay ?? 0;
  run.deductions = payload.summary.deductions ?? 0;
  run.netPay = payload.summary.netPay ?? 0;
  run.updatedBy = actor;

  run.validatedAt = run.validatedAt || stamp;
  run.validatedBy = run.validatedBy || actor;
  await setStatus('validate-payroll', payload.summary.exceptionCount > 0 ? 'Validation' : 'Validated', `${payload.summary.exceptionCount} validation exceptions recorded before Super Administrator override.`);
  await setStatus('create-run', 'Computed');
  run.submittedAt = run.submittedAt || stamp;
  run.submittedBy = run.submittedBy || actor;
  await setStatus('submit-run', 'Submitted');
  run.hrReviewedAt = run.hrReviewedAt || stamp;
  run.hrReviewedBy = actor;
  await setStatus('hr-manager-approve', 'HR Approved', 'HR Manager stage approved by Global Super Administrator.');
  run.financeReviewedAt = run.financeReviewedAt || stamp;
  run.financeReviewedBy = actor;
  await setStatus('finance-manager-approve', 'Finance Approved', 'Finance Manager stage approved by Global Super Administrator.');
  run.cfoReviewedAt = run.cfoReviewedAt || stamp;
  run.cfoReviewedBy = actor;
  await setStatus('cfo-approve', 'CFO Approved', 'CFO stage approved by Global Super Administrator.');
  run.approvedAt = run.approvedAt || stamp;
  run.approvedBy = actor;
  await setStatus('md-ceo-approve', 'Approved', 'MD / CEO stage approved by Global Super Administrator.');
  run.releasedAt = run.releasedAt || stamp;
  run.releasedBy = actor;
  run.lockedAt = run.lockedAt || stamp;
  await setStatus('release-run', 'Released');
  run.bankScheduleGeneratedAt = run.bankScheduleGeneratedAt || stamp;
  run.bankScheduleGeneratedBy = actor;
  await auditStep('generate-bank-schedule', run.status, 'Bank schedule generated');
  run.payslipsGeneratedAt = run.payslipsGeneratedAt || stamp;
  run.payslipsGeneratedBy = actor;
  await setStatus('generate-payslips', 'Published', 'Payslips published as part of end-to-end workflow approval.');
  run.statutorySchedulesGeneratedAt = run.statutorySchedulesGeneratedAt || stamp;
  run.statutorySchedulesGeneratedBy = actor;
  await auditStep('generate-statutory-schedules', run.status, 'Statutory schedules generated');
  run.postedAt = run.postedAt || stamp;
  run.postedBy = actor;
  await setStatus('post-run', 'Posted');
  run.closedAt = run.closedAt || stamp;
  run.lockedAt = run.lockedAt || stamp;
  await setStatus('close-period', 'Closed', 'Payroll period closed through Global Super Administrator end-to-end approval.');
  await closePayrollPeriodRecord(run.period, actor, reason || 'Super Administrator end-to-end payroll close');
  void runPayrollCutoverBackup(run.period, actor).then(async (payrollCutoverBackup) => {
    await auditStep('payroll-cutover-backup', 'Closed', payrollCutoverBackup.skipped ? 'Skipped' : 'Completed', payrollCutoverBackup.skipped ? payrollCutoverBackup.reason : payrollCutoverBackup.record?.backupFilePath);
  }).catch((error) => {
    console.error('[payroll] cutover backup after end-to-end close failed', error);
  });
  const calculation = await calculatePayrollForPeriod(run.period);
  await capturePayrollSnapshot(run.id, 'approve-entire-workflow', actor, calculation.summary as unknown as Record<string, unknown>, calculation.records);
  invalidateHrisEmployeeCaches();
  return savePayrollRun(run);
};

const workflowActions = new Set([
  'create-period', 'open-period', 'validate-payroll', 'create-run', 'submit-run',
  'hr-manager-approve', 'finance-manager-approve', 'cfo-approve', 'md-ceo-approve', 'approve-run',
  'release-run', 'generate-payslips', 'generate-bank-schedule', 'generate-statutory-schedules', 'post-run', 'lock-run',
  'close-period', 'reopen-period', 'reject-run', 'request-revision', 'reverse-journal-posting',
]);

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    if (url.searchParams.get('comments') === '1') {
      try {
        const { role, actor, isGlobalAdmin, session } = await payrollSessionContext(request);
        const periodCode = normalizePayrollCommentPeriod(url.searchParams.get('period') || (await getActivePayrollPeriod()));
        if (!periodCode) return jsonErr(400, 'Payroll period is required.');
        const access = await payrollCommentAccessForPeriod({ period: periodCode, role, isGlobalAdmin });
        if (!access.canView) return jsonErr(403, 'Permission denied');
        const comments = await listPayrollRunComments(periodCode);
        return jsonOk({
          comments,
          viewer: {
            canComment: access.canComment,
            actorCode: compact(session?.employeeCode || session?.username),
            actorName: actor,
          },
        });
      } catch (error) {
        return jsonErr(500, error instanceof Error ? error.message : 'Unable to load comments.');
      }
    }
    const period = url.searchParams.get('period') || undefined;
    const requestedPack = url.searchParams.get('pack') || undefined;
    const requestedCompany = url.searchParams.get('company') || undefined;
    const startedAt = Date.now();
    const payload = await buildManagementPayload(request, period, requestedPack === 'all' ? 'salaried' : requestedPack, requestedCompany);
    console.info('[payroll-management] display', JSON.stringify({
      ms: Date.now() - startedAt,
      period: payload.period,
      pack: payload.pack,
      company: payload.company,
      dataMode: payload.dataMode,
      records: Array.isArray(payload.records) ? payload.records.length : 0,
      payrollComputed: payload.payrollComputed,
    }));
    const report = compact(url.searchParams.get('report')) || 'payroll-register';
    const format = compact(url.searchParams.get('format')).toLowerCase();
    if (isStatutoryHubReport(report)) {
      if (!payload.permissions.canExport) return jsonErr(403, 'Permission denied');
      const table = buildStatutoryHubExportTable({
        report,
        periodLabel: payload.periodLabel,
        employeesInScope: payload.summary.totalEmployees || payload.records.length,
        runStatus: payload.currentRun?.status || payload.workflow?.currentStatus || payload.periodRecord?.status || 'Draft',
        schedulesGenerated: Boolean(payload.currentRun?.statutorySchedulesGeneratedAt),
        schedulesGeneratedAt: payload.currentRun?.statutorySchedulesGeneratedAt || null,
        exceptions: payload.exceptions || [],
      });
      if (format === 'csv' || format === 'xls' || format === 'excel') {
        return tableExportResponse(format, table);
      }
    }
    const currencyParam = compact(url.searchParams.get('currency'));
    // Excel defaults to NGN salaried/stipend only — DLE_USD is a separate export (currency=usd).
    const currencyScope = currencyParam || ((format === 'xls' || format === 'excel') ? 'ngn' : 'all');
    const exportCompany = requestedCompany || payload.company || null;
    const exportRecords = filterExportRecords(payload.records, url.searchParams.get('status'), payload.pack, currencyScope, exportCompany);
    if (url.searchParams.get('audit') === '1') return jsonOk({ auditTrail: payload.auditTrail });
    const wantsEmploymentGrade = format === 'csv' || format === 'html' || format === 'pdf' || url.searchParams.get('spool') === '1';
    const gradeDirectory = wantsEmploymentGrade
      ? (await readPayrollEmployees().catch(() => ({ employees: [] as Awaited<ReturnType<typeof readPayrollEmployees>>['employees'] }))).employees
      : [];
    const gradedExportRecords = wantsEmploymentGrade ? stampEmploymentGrades(exportRecords, gradeDirectory) : exportRecords;
    let reportData = reportExport(gradedExportRecords, report);
    const previousPeriod = previousPayrollPeriod(payload.period);
    if (report === 'payroll-review') {
      const previousRecords = previousPeriod ? await loadReviewRecordsForPeriod(previousPeriod) : [];
      reportData = buildPayrollReviewExportReport(
        gradedExportRecords,
        wantsEmploymentGrade ? stampEmploymentGrades(previousRecords, gradeDirectory) : previousRecords,
        payload.periodLabel,
        previousPeriod || 'Previous Month',
      );
    }
    const exportTitle = `${reportTitle(report)} - ${payload.periodLabel}`;
    const exportSubtitle = report === 'payroll-review'
      ? `${exportRecords.length} current / ${previousPeriod ? `compared to ${previousPeriod}` : 'no previous period'}`
      : `${exportRecords.length} records / ${payload.summary.exceptionCount} total payroll exceptions`;

    if (report === 'journal-sage' || report === 'payroll-journal') {
      if (!payload.permissions.canExport) return jsonErr(403, 'Permission denied');
      const journal = payload.journal;
      const batch = journal?.activeBatch || (journal ? {
        batchId: `DRAFT-${payload.period}-${payload.pack || 'salaried'}`,
        period: payload.period,
        pack: payload.pack || 'salaried',
        packLabel: payload.packLabel || 'Salaries',
        lines: journal.draft.lines,
        postedAt: null,
        postedBy: null,
        totalDebit: journal.draft.totalDebit,
        totalCredit: journal.draft.totalCredit,
        balanced: journal.draft.balanced,
        employeeCount: journal.draft.employeeCount,
        grossPay: journal.draft.grossPay,
        deductions: journal.draft.deductions,
        netPay: journal.draft.netPay,
        status: 'Draft' as const,
        periodLabel: payload.periodLabel,
        runId: payload.currentRun?.id || '',
        reversedAt: null,
        reversedBy: null,
        reverseReason: null,
        exportFileName: null,
        createdAt: payload.generatedAt,
        updatedAt: payload.generatedAt,
      } : null);
      if (!batch?.lines?.length) return jsonErr(404, 'No payroll journal lines available for export.');
      const format = url.searchParams.get('format') || 'csv';
      if (format === 'csv') {
        return new Response(buildSageJournalCsv(batch), {
          headers: {
            'content-type': 'text/csv; charset=utf-8',
            'content-disposition': `attachment; filename="${batch.exportFileName || `sage-payroll-journal-${payload.period}-${payload.pack || 'salaried'}.csv`}"`,
            'cache-control': 'no-store',
          },
        });
      }
      const exportRows = buildSageJournalExportRows(batch as any);
      return new Response(buildExcelWorkbookXml({
        worksheets: [{
          title: `${reportTitle(report)} - ${payload.periodLabel}`,
          subtitle: `${payload.packLabel || 'Payroll'} · ${batch.lines.length} lines · Debit ${batch.totalDebit} / Credit ${batch.totalCredit}`,
          sheetName: 'Payroll Journal',
          columns: exportRows.columns,
          rows: exportRows.rows,
        }],
      }), {
        headers: {
          'content-type': excelMimeType,
          'content-disposition': `attachment; filename="sage-payroll-journal-${payload.period}-${payload.pack || 'salaried'}.xls"`,
          'cache-control': 'no-store',
        },
      });
    }

    if (url.searchParams.get('format') === 'csv') {
      if (!payload.permissions.canExport) return jsonErr(403, 'Permission denied');
      return new Response(csvFromReport(reportData), {
        headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${report}-${payload.period}.csv"` },
      });
    }
    if (url.searchParams.get('format') === 'xls' || url.searchParams.get('format') === 'excel') {
      if (!payload.permissions.canExport) return jsonErr(403, 'Permission denied');
      if (report === 'salary-setup') {
        const livePeriod = String(payload.period || '').trim() || (await getActivePayrollPeriod().catch(() => ''));
        const exportCompanyCode = normalizePayrollCompany(requestedCompany);
        const [salariedLive, dayrateLive] = await Promise.all([
          livePeriod
            ? storedPackCalculation(livePeriod, 'salaried', exportCompanyCode).then((stored) => stored || calculatePayrollForPeriod(livePeriod, { pack: 'salaried', company: exportCompanyCode }).catch(() => null))
            : null,
          livePeriod
            ? storedPackCalculation(livePeriod, 'daily-rate', exportCompanyCode).then((stored) => stored || calculatePayrollForPeriod(livePeriod, { pack: 'daily-rate', company: exportCompanyCode }).catch(() => null))
            : null,
        ]);
        const statusFilter = url.searchParams.get('status');
        const salariedRecords = filterExportRecords(salariedLive?.records || payload.records, statusFilter, 'salaried', 'all', requestedCompany)
          .filter((record) => !record.isDailyRate);
        const dayrateRecords = filterExportRecords(dayrateLive?.records || [], statusFilter, 'daily-rate', 'all', requestedCompany)
          .filter((record) => record.isDailyRate);
        const salariedReport = buildSalarySetupExportReport(salariedRecords);
        const dayrateReport = buildSalarySetupExportReport(dayrateRecords);
        const worksheets = [
          {
            title: `${reportTitle(report)} - ${payload.periodLabel}`,
            subtitle: `Salaries · ${salariedRecords.length} records`,
            sheetName: 'Salaries',
            columns: salariedReport.columns,
            rows: salariedReport.rows,
          },
          {
            title: `${reportTitle(report)} - ${payload.periodLabel}`,
            subtitle: `Wages · ${dayrateRecords.length} records`,
            sheetName: 'Wages',
            columns: dayrateReport.columns,
            rows: dayrateReport.rows,
          },
        ];
        return new Response(buildExcelWorkbookXml({ worksheets }), {
          headers: {
            'content-type': excelMimeType,
            'content-disposition': `attachment; filename="salary-setup-${payload.period}.xls"`,
            'cache-control': 'no-store',
          },
        });
      }
      const packPayloads = requestedPack === 'all'
        ? [
            payload,
            await buildManagementPayload(request, period, 'daily-rate', requestedCompany),
          ]
        : [payload];
      const filePack = currencyScope === 'usd' || currencyScope === 'dle-usd' || currencyScope === 'dle_usd'
        ? 'dle-usd'
        : requestedPack === 'all'
          ? 'both-packs'
          : `${payload.company || exportCompany || 'DLE'}-${payload.pack || 'salaried'}`;

      if (isOfficialPayrollExcelReport(report) && report !== 'payroll-review') {
        // Official workbooks (payroll-register / payroll-detail / salary-analysis / bank-schedule / dayrate-schedule)
        // must ALWAYS export 100% current data regardless of any session mask flags.
        // Rebuild LIVE unmasked records via calculatePayrollForPeriod for each needed pack,
        // so any "Computed / pending" summary pending state or role mask on UI does not
        // accidentally leak into the generated file. Permission gate (canExport) already checked above.
        const livePeriod = String(payload.period || '').trim() || (await getActivePayrollPeriod().catch(() => ''));
        const exportCompanyCode = normalizePayrollCompany(exportCompany);
        const needSalaried = requestedPack !== 'daily-rate' && payload.pack !== 'daily-rate';
        const needDayrate = requestedPack === 'daily-rate' || requestedPack === 'all' || payload.pack === 'daily-rate' || report === 'dayrate-schedule';
        const dayrateExportReport = report === 'dayrate-schedule'
          || (report === 'payroll-register' && (requestedPack === 'daily-rate' || payload.pack === 'daily-rate'));
        // Each pack export stays on that pack: DLE Salaries is DLE only, DLPC Salaries is DLPC only, and the same for day-rate.
        const packCompany = exportCompanyCode || 'DLE';
        const isUsdScope = currencyScope === 'usd' || currencyScope === 'dle-usd' || currencyScope === 'dle_usd';
        const loadSalariedCompany = async (company: 'DLE' | 'DLPC') => (
          await storedPackCalculation(livePeriod, 'salaried', company, isUsdScope ? 'dle-usd' : null)
          || await calculatePayrollForPeriod(livePeriod, { pack: 'salaried', company }).catch(() => null)
        );
        const salariedRawCalc = livePeriod && needSalaried
          ? await loadSalariedCompany(packCompany)
          : null;
        const dailyRateRawCalc = livePeriod && needDayrate
          ? await storedPackCalculation(livePeriod, 'daily-rate', packCompany)
            || await calculatePayrollForPeriod(livePeriod, {
              pack: 'daily-rate',
              company: packCompany,
            }).catch(() => null)
          : null;
        const statusFilter = url.searchParams.get('status');
        const directory = await readPayrollEmployees().catch(() => ({ employees: [] as Awaited<ReturnType<typeof readPayrollEmployees>>['employees'] }));

        const salariedLiveRecords = salariedRawCalc?.records ?? packPayloads.find((item) => item.pack !== 'daily-rate')?.records ?? [];
        const dayrateLiveRecords = dailyRateRawCalc?.records
          ?? packPayloads.find((item) => item.pack === 'daily-rate')?.records
          ?? (payload.pack === 'daily-rate' ? payload.records : []);

        const officialSalaryWorkbook = isOfficialPayrollExcelReport(report)
          && report !== 'dayrate-schedule'
          && requestedPack !== 'daily-rate'
          && payload.pack !== 'daily-rate';
        const salariedExportCurrency = currencyParam
          ? currencyScope
          : (officialSalaryWorkbook ? 'all' : currencyScope);

        const salariedRecords = filterExportRecords(
          salariedLiveRecords,
          statusFilter,
          'salaried',
          salariedExportCurrency,
          exportCompany || packCompany,
        )
          .filter((record) => !record.isDailyRate);
        const dayrateRecordsForTemplate = dayrateExportReport
          ? (() => {
            const statusFiltered = (statusFilter && statusFilter !== 'All'
              ? dayrateLiveRecords.filter((record) => record.payrollStatus === statusFilter)
              : dayrateLiveRecords);
            return filterExportRecords(statusFiltered, null, 'daily-rate', 'all', exportCompany || packCompany)
              .filter((record) => record.isDailyRate || requestedPack === 'daily-rate');
          })()
          : filterExportRecords(dayrateLiveRecords, statusFilter, 'daily-rate', 'all', exportCompany || packCompany)
            .filter((record) => record.isDailyRate || requestedPack === 'daily-rate');

        if (dayrateExportReport) {
          try {
            const workbook = await buildDayratePaymentScheduleXlsx({
              period: payload.period,
              periodLabel: payload.periodLabel,
              records: dayrateRecordsForTemplate,
              directoryEmployees: directory.employees,
              company: exportCompanyCode || packCompany,
            });
            return new Response(new Uint8Array(workbook.buffer), {
              headers: {
                'content-type': dayrateScheduleXlsxMimeType,
                'content-disposition': `attachment; filename="${workbook.fileName}"`,
                'cache-control': 'no-store',
              },
            });
          } catch (error) {
            console.error('[payroll-management] dayrate template export failed', error);
            return jsonErr(
              500,
              error instanceof Error ? error.message : 'Dayrate Payment Schedule export failed. Check template file and try again.',
            );
          }
        }

        const dayrateRecords = dayrateRecordsForTemplate;

        const worksheets = await buildOfficialPayrollExcelWorksheets({
          report,
          pack: requestedPack === 'all' ? (payload.pack || 'salaried') : (requestedPack || payload.pack || 'salaried'),
          period: payload.period,
          periodLabel: payload.periodLabel,
          salariedRecords,
          dayrateRecords,
          directoryEmployees: directory.employees,
          currencyScope: salariedExportCurrency,
          company: exportCompanyCode || packCompany,
        });
        if (worksheets.length) {
          const fallbackName = `${report}-${payload.period}-${filePack}.xls`;
          return new Response(buildExcelWorkbookXml({ worksheets }), {
            headers: {
              'content-type': excelMimeType,
              'content-disposition': `attachment; filename="${fallbackName}"`,
              'cache-control': 'no-store',
            },
          });
        }
      }

      const gradeDirectory = (await readPayrollEmployees().catch(() => ({ employees: [] as Awaited<ReturnType<typeof readPayrollEmployees>>['employees'] }))).employees;
      const worksheets = await Promise.all(packPayloads.map(async (packPayload) => {
        const packRecords = stampEmploymentGrades(
          filterExportRecords(packPayload.records, url.searchParams.get('status'), packPayload.pack, packPayload.pack === 'daily-rate' ? 'all' : currencyScope, packPayload.company || exportCompany),
          gradeDirectory,
        );
        let packReportData = reportExport(packRecords, report);
        if (report === 'payroll-review') {
          const packPreviousPeriod = previousPayrollPeriod(packPayload.period);
          const previousRecords = packPreviousPeriod ? await loadReviewRecordsForPeriod(packPreviousPeriod) : [];
          packReportData = buildPayrollReviewExportReport(
            packRecords,
            stampEmploymentGrades(previousRecords, gradeDirectory),
            packPayload.periodLabel,
            packPreviousPeriod || 'Previous Month',
          );
        }
        const sheetName = packPayload.pack === 'daily-rate'
          ? 'Wages'
          : (currencyScope === 'usd' || currencyScope === 'dle-usd' || currencyScope === 'dle_usd' ? 'DLE USD' : 'Salaries');
        return {
          title: `${reportTitle(report)} - ${packPayload.periodLabel}`,
          subtitle: `${packPayload.packLabel || 'Payroll'} pack · ${sheetName} · ${packRecords.length} records · ${packPayload.summary.exceptionCount} exceptions`,
          sheetName,
          columns: packReportData.columns,
          rows: packReportData.rows,
        };
      }));
      return new Response(buildExcelWorkbookXml({ worksheets }), {
        headers: {
          'content-type': excelMimeType,
          'content-disposition': `attachment; filename="${report}-${payload.period}-${filePack}.xls"`,
          'cache-control': 'no-store',
        },
      });
    }
    if (url.searchParams.get('format') === 'pdf') {
      if (!payload.permissions.canExport) return jsonErr(403, 'Permission denied');
      const lines = [
        `Period: ${payload.periodLabel}`,
        `Generated: ${new Date().toISOString()}`,
        '',
        ...reportData.rows.slice(0, 48).map((row) => row.map((cell) => String(cell ?? '')).join(' | ')),
      ];
      return new Response(buildPdfBytes(`DLE HRIS — ${exportTitle}`, lines), {
        headers: { 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="${report}-${payload.period}.pdf"` },
      });
    }
    if (url.searchParams.get('format') === 'html' || url.searchParams.get('spool') === '1') {
      if (!payload.permissions.canExport) return jsonErr(403, 'Permission denied');
      return new Response(buildSpoolHtml(exportTitle, exportSubtitle, reportData), {
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    }
    return jsonOk(payload);
  } catch (error) {
    console.error('Payroll Management API Error:', error);
    const url = new URL(request.url);
    const format = compact(url.searchParams.get('format')).toLowerCase();
    const isExport = Boolean(format) || url.searchParams.get('spool') === '1';
    try {
      const payload = await emptyPayload(request, error);
      const warning = payload.dataSource.warning || 'Payroll employee source is unavailable.';
      if (url.searchParams.get('audit') === '1') return jsonOk({ auditTrail: payload.auditTrail, warning });
      if (isExport) return jsonSoftErr(warning);
      return jsonOk(payload);
    } catch (fallbackError) {
      console.error('Payroll Management fallback failed:', fallbackError);
      const message = error instanceof Error ? error.message : 'Payroll data is temporarily unavailable.';
      return jsonSoftErr(message);
    }
  }
}

export async function POST(request: Request) {
  const { role, actor, ip, isGlobalAdmin, processingPerms, permissions, session } = await payrollSessionContext(request);
  const perms = managementPermissions(role, { isGlobalAdmin, permissions });
  const body = await request.json().catch(() => ({}));
  const action = normalizePayrollApprovalAction(compact(body.action));
  const period = compact(body.period) || (await getActivePayrollPeriod());
  const reason = compact(body.reason);
  const comment = compact(body.comment);
  const identity = {
    isGlobalAdmin,
    roles: session?.roles || [],
    employeeCode: session?.employeeCode,
    username: session?.username,
  };

  if (
    isFinancePayrollOnlyUser(permissions || [], identity)
    && !FINANCE_ONLY_PAYROLL_ACTIONS.has(action)
  ) {
    return jsonErr(403, 'Finance users are restricted to Bank & Finance payroll actions only.');
  }

  if (action === 'add-comment') {
    const periodCode = normalizePayrollCommentPeriod(period);
    if (!periodCode) return jsonErr(400, 'Payroll period is required.');
    const access = await payrollCommentAccessForPeriod({ period: periodCode, role, isGlobalAdmin });
    if (!access.canView) return jsonErr(403, 'Permission denied');
    if (!access.canComment) return jsonErr(403, 'This payroll chat is read-only.');
    try {
      const result = await addPayrollRunComment({
        period: periodCode,
        actor,
        actorCode: compact(session?.employeeCode || session?.username),
        body: comment,
        baseUrl: resolveWorkflowLinkOriginFromRequest(request),
      });
      return jsonOk({
        ...result,
        viewer: {
          canComment: access.canComment,
          actorCode: compact(session?.employeeCode || session?.username),
          actorName: actor,
        },
      });
    } catch (error) {
      return jsonErr(400, error instanceof Error ? error.message : 'Unable to send comment.');
    }
  }

  if (action === 'set-nhf-applicability') {
    if (!perms.canManageRun && !perms.canConfigure) return jsonErr(403, 'Permission denied');
    const employeeId = compact(body.employeeId || body.employeeCode);
    if (!employeeId) return jsonErr(400, 'Employee ID is required.');
    if (typeof body.nhfApplicable !== 'boolean') return jsonErr(400, 'NHF applicability must be true or false.');
    const option = await writePayrollEmployeeOption({ employeeId, employeeCode: employeeId, nhfApplicable: body.nhfApplicable, updatedBy: actor });
    invalidatePayrollEmployeeCache();
    await appendPayrollAudit({ user: actor, role, action, record: employeeId, oldValue: null, newValue: body.nhfApplicable ? 'NHF enabled' : 'NHF disabled', reason: reason || null, comment: comment || null, ip });
    return jsonOk({ option });
  }

  if (action === 'save-journal-mapping') {
    if (!perms.canPost && !perms.canConfigure) return jsonErr(403, 'Permission denied');
    const mappings = Array.isArray(body.mappings) ? body.mappings : [];
    if (!mappings.length) return jsonErr(400, 'Provide payroll journal GL mappings to save.');
    try {
      const saved = await savePayrollJournalMappings({ mappings, actor });
      await appendPayrollAudit({
        user: actor,
        role,
        action: 'Saved payroll journal GL mapping',
        record: period,
        oldValue: null,
        newValue: `${saved.mapping.filter((item) => item.configured).length}/${saved.mapping.length} components mapped`,
        reason: reason || null,
        comment: comment || 'Live GL mapping updated from Bank & Finance → Payroll Journal.',
        ip,
      });
      return jsonOk({
        mapping: saved.mapping,
        mappingComplete: saved.mappingComplete,
        updatedAt: saved.updatedAt,
        updatedBy: saved.updatedBy,
        message: saved.mappingComplete
          ? 'Payroll journal GL mapping saved. All components are mapped.'
          : `Payroll journal GL mapping saved. ${saved.mapping.filter((item) => item.configured).length} of ${saved.mapping.length} components mapped.`,
      });
    } catch (error) {
      return jsonErr(400, error instanceof Error ? error.message : 'Unable to save payroll journal GL mapping.');
    }
  }

  if (action === 'fix-payroll-setup') {
    if (!perms.canManageRun && !perms.canConfigure) return jsonErr(403, 'Permission denied');
    const employeeId = compact(body.employeeId || body.employeeCode);
    if (!employeeId) return jsonErr(400, 'Employee ID is required.');
    const numberOption = (value: unknown) => {
      if (value === null || value === undefined || compact(value) === '') return undefined;
      const numeric = Number(value);
      return Number.isFinite(numeric) ? numeric : undefined;
    };
    const updates = {
      ...(typeof body.setupAssignedToPayroll === 'boolean' ? { setupAssignedToPayroll: body.setupAssignedToPayroll } : {}),
      ...(compact(body.payrollGroup) ? { payrollGroup: compact(body.payrollGroup) } : {}),
      ...(compact(body.salaryGrade) ? { salaryGrade: compact(body.salaryGrade), jobGrade: compact(body.salaryGrade) } : {}),
      ...(numberOption(body.ratePerDay) !== undefined ? { ratePerDay: numberOption(body.ratePerDay) } : {}),
      ...(numberOption(body.ratePerHour) !== undefined ? { ratePerHour: numberOption(body.ratePerHour) } : {}),
      ...(numberOption(body.hoursPerDay) !== undefined ? { hoursPerDay: numberOption(body.hoursPerDay) } : {}),
    };
    if (!Object.keys(updates).length) return jsonErr(400, 'Provide at least one payroll setup value to update.');
    const option = await writePayrollEmployeeOption({ employeeId, employeeCode: employeeId, ...updates, updatedBy: actor });
    invalidatePayrollEmployeeCache();
    await appendPayrollAudit({ user: actor, role, action, record: employeeId, oldValue: null, newValue: JSON.stringify(updates), reason: reason || 'Payroll issue fixed from dashboard', comment: comment || 'Payroll setup correction applied from the issue resolution panel.', ip });
    return jsonOk({ option });
  }

  if (action === 'exclude-from-payroll-run') {
    if (!perms.canManageRun && !perms.canConfigure) return jsonErr(403, 'Permission denied');
    const employeeId = compact(body.employeeId || body.employeeCode);
    if (!employeeId) return jsonErr(400, 'Employee ID is required.');
    const { setPayrollRunExclusion } = await import('@/lib/payroll-run-exclusion-service');
    const option = await setPayrollRunExclusion({ employeeId, excluded: true, updatedBy: actor, reason });
    await appendPayrollAudit({
      user: actor,
      role,
      action: 'Excluded from payroll run',
      record: employeeId,
      oldValue: 'Included',
      newValue: 'Excluded',
      reason: reason || 'Removed from payroll run — unconfigured daily-rate contract.',
      comment: comment || null,
      ip,
    });
    return jsonOk({ option, message: `${employeeId} removed from this payroll run.` });
  }

  if (action === 'include-in-payroll-run') {
    if (!perms.canManageRun && !perms.canConfigure) return jsonErr(403, 'Permission denied');
    const employeeId = compact(body.employeeId || body.employeeCode);
    if (!employeeId) return jsonErr(400, 'Employee ID is required.');
    const { setPayrollRunExclusion } = await import('@/lib/payroll-run-exclusion-service');
    const option = await setPayrollRunExclusion({ employeeId, excluded: false, updatedBy: actor, reason });
    await appendPayrollAudit({
      user: actor,
      role,
      action: 'Included in payroll run',
      record: employeeId,
      oldValue: 'Excluded',
      newValue: 'Included',
      reason: reason || 'Restored to payroll run.',
      comment: comment || null,
      ip,
    });
    return jsonOk({ option, message: `${employeeId} restored to payroll run.` });
  }

  if (action === 'exclude-unconfigured-daily-rate-contracts') {
    if (!perms.canManageRun && !perms.canConfigure) return jsonErr(403, 'Permission denied');
    const { excludeUnconfiguredDailyRateContracts } = await import('@/lib/payroll-run-exclusion-service');
    const employeeIds = Array.isArray(body.employeeIds) ? body.employeeIds.map((value: unknown) => compact(value)).filter(Boolean) : undefined;
    const result = await excludeUnconfiguredDailyRateContracts({ period, employeeIds, updatedBy: actor });
    await appendPayrollAudit({
      user: actor,
      role,
      action: 'Bulk excluded unconfigured daily-rate contracts',
      record: period,
      oldValue: null,
      newValue: `${result.succeeded}/${result.processed} excluded`,
      reason: reason || 'Removed invalid daily-rate contract employees from payroll run.',
      comment: comment || null,
      ip,
    });
    return jsonOk({
      ...result,
      message: result.succeeded
        ? `${result.succeeded} employee(s) removed from payroll run.`
        : 'No unconfigured daily-rate contract employees matched for removal.',
    });
  }

  if (action === 'approve-entire-workflow') {
    if (role !== 'Super Admin') return jsonErr(403, 'Only the Global Super Administrator can approve the entire payroll workflow end-to-end.');
    const payload = await buildManagementPayload(request, period, compact(body.pack) || null, compact(body.company) || null);
    let run = await getPayrollRunForPeriod(period, compact(body.pack) === 'daily-rate' ? 'daily-rate' : 'salaried', normalizePayrollCompany(body.company) || 'DLE');
    if (!run) return jsonErr(404, 'Payroll run not found');
    if (run.status === 'Closed') return jsonOk({ run, message: 'Payroll workflow is already closed.' });
    if (!['Submitted', 'Under Review'].includes(run.status)) return jsonErr(409, 'Submit payroll first. Entire workflow approval activates after submission.');
    const approvedRun = await applySuperAdminEndToEndApproval(run, actor, role, payload, reason, comment, ip);
    return jsonOk({ run: approvedRun, message: 'Global Super Administrator approved the entire payroll workflow end-to-end.' });
  }

  if (reportActions.has(action)) {
    if (!perms.canExport && action !== 'filter-report') return jsonErr(403, 'Permission denied');
    const reportType = compact(body.report) || 'payroll-register';
    const auditLabel = {
      'generate-report': `Generated ${reportTitle(reportType)}`,
      'export-pdf': `Exported ${reportTitle(reportType)} (PDF)`,
      'export-csv': `Exported ${reportTitle(reportType)} (CSV)`,
      'export-excel': `Exported ${reportTitle(reportType)} (Excel)`,
      'save-report-view': `Saved report view: ${reportTitle(reportType)}`,
      'schedule-report': `Scheduled report: ${reportTitle(reportType)}`,
      'email-report': `Emailed report: ${reportTitle(reportType)}`,
      'filter-report': `Applied report filter: ${reportTitle(reportType)}`,
    }[action] || action;
    await appendPayrollAudit({
      user: actor,
      role,
      action: auditLabel,
      record: `${reportType}:${period}`,
      oldValue: null,
      newValue: action,
      reason: reason || null,
      comment: comment || body.reportName || null,
      ip,
    });
    if (action === 'generate-report') return jsonOk({ report: reportType, period, message: `${reportTitle(reportType)} generated.` });
    if (action === 'schedule-report') return jsonOk({ report: reportType, period, scheduled: true, message: 'Report schedule saved.' });
    if (action === 'save-report-view') return jsonOk({ report: reportType, period, saved: true, message: 'Report view saved.' });
    if (action === 'email-report') return jsonOk({ report: reportType, period, queued: true, message: 'Report email queued for delivery.' });
    if (action === 'filter-report') return jsonOk({ report: reportType, period, message: 'Report filter applied.' });
    return jsonOk({ report: reportType, period, message: `${reportTitle(reportType)} export recorded.` });
  }

  if (workflowActions.has(action)) {
    if (action === 'hr-manager-approve' && !processingPerms.canApproveHrManager) return jsonErr(403, 'HR Manager approval permission denied');
    if (action === 'finance-manager-approve' && !processingPerms.canApproveFinanceManager) return jsonErr(403, 'Finance Manager approval permission denied');
    if (action === 'cfo-approve' && !processingPerms.canApproveCfo) return jsonErr(403, 'CFO approval permission denied');
    if (action === 'md-ceo-approve' && !processingPerms.canApproveMdCeo) return jsonErr(403, 'MD / CEO approval permission denied');
    if (action === 'approve-run' && !perms.canApprove) return jsonErr(403, 'Permission denied');
    if (['reject-run', 'request-revision'].includes(action) && !processingPerms.canReject) {
      return jsonErr(403, 'Reject/revision permission denied');
    }
    if (['validate-payroll', 'create-run', 'submit-run', 'release-run', 'generate-payslips', 'create-period', 'open-period'].includes(action) && !perms.canManageRun) return jsonErr(403, 'Permission denied');
    if (['generate-bank-schedule', 'post-run', 'reverse-journal-posting'].includes(action) && !perms.canPost) return jsonErr(403, 'Permission denied');
    if (['close-period'].includes(action) && !perms.canManageRun && !perms.canApprove) return jsonErr(403, 'Permission denied');
    if (action === 'reopen-period' && !perms.canReopen) return jsonErr(403, 'Only CFO, Executive Director, or Super Admin can reopen closed payroll periods.');

    try {
      const origin = resolveWorkflowLinkOriginFromRequest(request);
      const result = await executePayrollWorkflowAction({
        action,
        period,
        pack: compact(body.pack) || null,
        company: compact(body.company) || null,
        scheduleId: compact(body.scheduleId) || null,
        runId: compact(body.runId) || null,
        actor,
        role,
        reason: reason || undefined,
        comment: comment || undefined,
        ip,
        paymentDate: body.paymentDate || null,
        isGlobalAdmin,
        baseUrl: origin,
      });
      return jsonOk({
        run: result.run,
        runs: (result as { runs?: typeof result.run[] }).runs,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to complete payroll action.';
      const clientError = /permission|cannot|blocked|requires|not found|unsupported|before closing|already closed|journal posting/i.test(message);
      return jsonErr(clientError ? 409 : 500, message);
    }
  }

  return jsonErr(400, 'Unsupported payroll action');
}
