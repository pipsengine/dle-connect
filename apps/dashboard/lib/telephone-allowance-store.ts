/**
 * Telephone Allowance / Call Credit persistence + workflow store.
 * Prefers SQL Server (hris.TelephoneAllowance*); falls back to local JSON.
 */
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import sql from 'mssql';
import { readUsers, type UserAccount } from '@/lib/auth/auth-store';
import type { SessionPayload } from '@/lib/auth/session';
import { getDleEnterpriseDbPool } from '@/lib/dle-enterprise-db';
import { createEnterpriseNotification } from '@/lib/enterprise-notifications-store';
import { resolveEmployeeMailbox, sendTelephoneAllowanceWorkflowEmail } from '@/lib/mail-service';
import { toAbsoluteWorkflowHref } from '@/lib/public-app-url';
import {
  accountCanReceiveTelephoneNotice,
  accountMatchesTelephoneIdentity,
  accountMatchesTelephoneRoles,
} from '@/lib/telephone-allowance-recipients';
import { readDirectoryEmployees, readPayrollEmployees } from '@/lib/payroll-employee-source';
import { payslipIdentityMap } from '@/lib/payroll-payslip-identity-store';
import { normalizePayrollMatchKey } from '@/lib/sage-people-payroll-store';
import type { TelephoneAllowanceCapabilities } from '@/lib/telephone-allowance-access';
import {
  assertTransition,
  buildCycleCode,
  buildLineFromEntitlements,
  canEditSchedule,
  canHrReviewEdit,
  currentOpenPair,
  maskAccount,
  nextPairAfter,
  pairForCode,
  recalcCycleTotals,
  roundMoney,
  type BimonthlyPair,
  type ChangeBadge,
  type CycleApproval,
  type CycleChange,
  type CycleEmployeeLine,
  type CycleVersion,
  isInactiveDirectoryStatus,
  TELEPHONE_EXPENSE_APPROVAL_STAGES,
  type TelephoneAllowanceStatus,
  type TelephoneAudit,
  type TelephoneCycle,
  type TelephoneEntitlement,
  type TelephoneException,
  type TelephonePayment,
  type PaymentItem,
  type EntitlementStatus,
} from '@/lib/telephone-allowance-cycle';
import { ensureTelephoneAllowanceSchemaSql } from '@/lib/telephone-allowance-sql-schema';
import { buildTelephoneAllowanceSchedulePdf } from '@/lib/telephone-allowance-schedule-pdf';
import {
  buildTelephoneAllowanceScheduleWorkbook,
  telephoneAllowanceScheduleWorkbookMime,
  telephoneAllowanceScheduleWorkbookName,
} from '@/lib/telephone-allowance-schedule-workbook';

export type {
  ChangeBadge,
  CycleApproval,
  CycleChange,
  CycleEmployeeLine,
  CycleVersion,
  TelephoneAllowanceStatus,
  TelephoneAudit,
  TelephoneCycle,
  TelephoneEntitlement,
  TelephoneException,
  TelephonePayment,
  PaymentItem,
  EntitlementStatus,
};

export type TelephoneActor = string;

export type EntitlementUpsertInput = {
  id?: string;
  employeeCode: string;
  employeeName?: string;
  department?: string;
  jobTitle?: string;
  monthlyAmount: number;
  effectiveFrom: string;
  effectiveTo?: string | null;
  status?: EntitlementStatus;
  bankName?: string | null;
  accountNo?: string | null;
  sortCode?: string | null;
};

export type CycleDraftPatch = {
  employees?: CycleEmployeeLine[];
  preparedBy?: string;
  currentOwnerRole?: string;
};

export type HrAddEmployeeInput = {
  employeeCode: string;
  employeeName?: string;
  department?: string;
  jobTitle?: string;
  monthlyRate: number;
  month1Eligible?: boolean;
  month2Eligible?: boolean;
  month1Amount?: number;
  month2Amount?: number;
  bankName?: string | null;
  accountNo?: string | null;
  sortCode?: string | null;
  reason: string;
  comment?: string | null;
};

export type HrAdjustAmountInput = {
  employeeCode: string;
  monthlyRate?: number;
  month1Eligible?: boolean;
  month2Eligible?: boolean;
  month1Amount?: number;
  month2Amount?: number;
  bankName?: string | null;
  accountNo?: string | null;
  sortCode?: string | null;
  reason: string;
  comment?: string | null;
  effectiveMonth?: 1 | 2 | 'BOTH';
};

export type RecordPaymentInput = {
  paymentDate?: string | null;
  paymentReference?: string | null;
  bankReference?: string | null;
  batchReference?: string | null;
  remarks?: string | null;
  paidEmployeeCodes?: string[];
  failedItems?: Array<{ employeeCode: string; failureReason: string }>;
  markCompleted?: boolean;
};

export type HistoricalImportRow = {
  employeeCode: string;
  employeeName?: string;
  department?: string;
  jobTitle?: string;
  amount?: number;
  monthlyAmount?: number;
  bimonthlyAmount?: number;
  month1Amount?: number;
  month2Amount?: number;
  month1Eligible?: boolean;
  month2Eligible?: boolean;
  bankName?: string | null;
  accountNo?: string | null;
  sortCode?: string | null;
};

export type HistoricalImportMeta = {
  year: number;
  pairCode: string;
  cycleCode?: string;
  preparedBy?: string;
  status?: TelephoneAllowanceStatus;
};

export type ValidationIssue = { code: string; message: string; employeeCode?: string };

export type CycleValidationResult = {
  ok: boolean;
  critical: ValidationIssue[];
  warnings: ValidationIssue[];
};

type CyclePayload = {
  employees: CycleEmployeeLine[];
  versions: CycleVersion[];
  changes: CycleChange[];
  approvals: CycleApproval[];
  expensePaymentRequestId?: string | null;
  expensePaymentRequestNumber?: string | null;
};

type JsonStoreFile = {
  entitlements: TelephoneEntitlement[];
  cycles: TelephoneCycle[];
  payments: TelephonePayment[];
  exceptions: TelephoneException[];
  audits: TelephoneAudit[];
};

type SqlMode = { kind: 'sql'; pool: sql.ConnectionPool } | { kind: 'json' };

const ROW_CHANGED_MSG = 'This schedule has changed. Refresh and try again.';
const MODULE_HREF = '/it-support/telephone-allowance';
const cycleHref = (section: 'manage' | 'approvals' | 'payment-reporting', cycleId: string) =>
  `${MODULE_HREF}/${section}?cycleId=${encodeURIComponent(cycleId)}`;
const approvalHref = (cycleId: string) => cycleHref('approvals', cycleId);
const manageHref = (cycleId: string) => cycleHref('manage', cycleId);
const paymentHref = (cycleId: string) => cycleHref('payment-reporting', cycleId);
const schemaReady = { value: false };

const nowIso = () => new Date().toISOString();
const compact = (value: unknown) => String(value ?? '').trim();
const upperCode = (value: unknown) => compact(value).toUpperCase();
const newId = () => randomUUID();

const resolveDashboardRoot = () => {
  const cwd = process.cwd();
  const dashboardSuffix = path.join('apps', 'dashboard');
  return cwd.endsWith(dashboardSuffix) ? cwd : path.join(cwd, dashboardSuffix);
};

const jsonStorePath = () => {
  const override = compact(process.env.DLE_TELEPHONE_ALLOWANCE_STORE_PATH);
  if (override) return path.resolve(override);
  return path.join(resolveDashboardRoot(), 'data', 'hris', 'telephone-allowance-store.json');
};

const emptyJsonStore = (): JsonStoreFile => ({
  entitlements: [],
  cycles: [],
  payments: [],
  exceptions: [],
  audits: [],
});

const systemSession = (actor: string): SessionPayload => ({
  sub: 'telephone-allowance',
  username: 'telephone-allowance',
  fullName: actor || 'Telephone Allowance',
  roles: ['System'],
  permissions: ['*'],
  status: 'Active',
  firstLoginRequired: false,
  passwordResetRequired: false,
  iat: Math.floor(Date.now() / 1000),
  exp: Math.floor(Date.now() / 1000) + 3600,
});

const ownerRoleForStatus = (status: TelephoneAllowanceStatus): string => {
  switch (status) {
    case 'DRAFT':
    case 'RETURNED_TO_IT':
    case 'RETURNED_FOR_CORRECTION':
    case 'IT_VALIDATION':
      return 'IT';
    case 'PENDING_HR_REVIEW':
      return 'HR Review';
    case 'PENDING_HR_APPROVAL':
      return 'HR Approver';
    case 'EXPENSE_PAYMENT':
      return 'Finance';
    case 'PENDING_MD_APPROVAL':
      return 'MD';
    case 'PENDING_CFO_AUTHORIZATION':
      return 'CFO';
    case 'AUTHORIZED_FOR_PAYMENT':
    case 'PAYMENT_PROCESSING':
    case 'PARTIALLY_PAID':
    case 'PAID':
    case 'COMPLETED':
      return 'Treasury';
    default:
      return 'IT';
  }
};

const parsePayload = (raw: unknown): CyclePayload => {
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw || '{}');
    } catch {
      parsed = {};
    }
  }
  const obj = (parsed && typeof parsed === 'object' ? parsed : {}) as Partial<CyclePayload>;
  return {
    employees: Array.isArray(obj.employees) ? obj.employees : [],
    versions: Array.isArray(obj.versions) ? obj.versions : [],
    changes: Array.isArray(obj.changes) ? obj.changes : [],
    approvals: Array.isArray(obj.approvals) ? obj.approvals : [],
    expensePaymentRequestId: compact(obj.expensePaymentRequestId) || null,
    expensePaymentRequestNumber: compact(obj.expensePaymentRequestNumber) || null,
  };
};

const serializePayload = (cycle: Pick<TelephoneCycle, 'employees' | 'versions' | 'changes' | 'approvals' | 'expensePaymentRequestId' | 'expensePaymentRequestNumber'>) =>
  JSON.stringify({
    employees: cycle.employees || [],
    versions: cycle.versions || [],
    changes: cycle.changes || [],
    approvals: cycle.approvals || [],
    expensePaymentRequestId: cycle.expensePaymentRequestId || null,
    expensePaymentRequestNumber: cycle.expensePaymentRequestNumber || null,
  } satisfies CyclePayload);

const lineTotalsConsistent = (line: CycleEmployeeLine) => {
  const expected = roundMoney((line.month1Eligible ? line.month1Amount : 0) + (line.month2Eligible ? line.month2Amount : 0));
  return roundMoney(line.bimonthlyTotal) === expected;
};

const refreshLineBadge = (line: CycleEmployeeLine, prefer?: ChangeBadge): CycleEmployeeLine => {
  const month1Amount = line.month1Eligible ? roundMoney(line.month1Amount) : 0;
  const month2Amount = line.month2Eligible ? roundMoney(line.month2Amount) : 0;
  let changeBadge: ChangeBadge = prefer || line.changeBadge || 'UNCHANGED';
  if (prefer === 'ADDED' || prefer === 'REMOVED' || prefer === 'AMOUNT_CHANGED') {
    changeBadge = prefer;
  } else if (changeBadge !== 'ADDED' && changeBadge !== 'REMOVED') {
    if (line.month1Eligible && !line.month2Eligible) changeBadge = 'MONTH1_ONLY';
    else if (!line.month1Eligible && line.month2Eligible) changeBadge = 'MONTH2_ONLY';
    else if (line.month1Eligible && line.month2Eligible && month1Amount !== month2Amount) changeBadge = 'AMOUNT_CHANGED';
    else if (!prefer) changeBadge = line.changeBadge || 'UNCHANGED';
  }
  const exceptionFlags = [...(line.exceptionFlags || [])].filter(
    (flag) => flag !== 'Missing bank information' && flag !== 'Missing department',
  );
  if (!compact(line.accountNo)) {
    exceptionFlags.push('Missing bank information');
  }
  if (!compact(line.department)) {
    exceptionFlags.push('Missing department');
  }
  return {
    ...line,
    month1Amount,
    month2Amount,
    bimonthlyTotal: roundMoney(month1Amount + month2Amount),
    changeBadge,
    status: changeBadge === 'REMOVED'
      ? 'Removed'
      : exceptionFlags.length
        ? 'Exception'
        : changeBadge === 'ADDED' || changeBadge === 'AMOUNT_CHANGED'
          ? 'Changed'
          : 'Eligible',
    exceptionFlags,
  };
};

const applyTotals = (cycle: TelephoneCycle): TelephoneCycle => {
  const employees = (cycle.employees || []).map((line) => refreshLineBadge(line, line.changeBadge));
  const totals = recalcCycleTotals(employees.filter((e) => e.changeBadge !== 'REMOVED'));
  return {
    ...cycle,
    employees,
    month1Total: totals.month1Total,
    month2Total: totals.month2Total,
    bimonthlyTotal: totals.bimonthlyTotal,
    beneficiaryCount: totals.beneficiaryCount,
    updatedAt: nowIso(),
  };
};

const snapshotVersion = (
  cycle: TelephoneCycle,
  label: string,
  actor: string,
  versionNo?: number,
): CycleVersion => {
  const nextNo = versionNo || (cycle.versions?.reduce((max, v) => Math.max(max, v.versionNo), 0) || 0) + 1;
  const totals = recalcCycleTotals(cycle.employees.filter((e) => e.changeBadge !== 'REMOVED'));
  return {
    id: newId(),
    versionNo: nextNo,
    label,
    createdAt: nowIso(),
    createdBy: actor,
    snapshotJson: JSON.stringify(cycle.employees),
    month1Total: totals.month1Total,
    month2Total: totals.month2Total,
    bimonthlyTotal: totals.bimonthlyTotal,
    beneficiaryCount: totals.beneficiaryCount,
  };
};

const assertRowVersion = (cycle: TelephoneCycle, rowVersion: number) => {
  if (Number(cycle.rowVersion) !== Number(rowVersion)) {
    throw new Error(ROW_CHANGED_MSG);
  }
};

const bumpRowVersion = (cycle: TelephoneCycle): TelephoneCycle => ({
  ...cycle,
  rowVersion: Number(cycle.rowVersion || 1) + 1,
  updatedAt: nowIso(),
});

export type TelephoneNoticeDelivery = {
  employeeCode: string;
  fullName: string;
  email: string;
  sent: boolean;
  reason?: string;
};

const noticeRecipientFromUser = async (user: UserAccount) => {
  const employeeCode = compact(user.employeeCode || user.username).toUpperCase();
  const email = compact(user.email) || await resolveEmployeeMailbox({
    employeeCode,
    employeeId: user.employeeId || employeeCode,
    fullName: user.fullName,
    officialEmail: user.email,
  } as never);
  return {
    employeeCode,
    fullName: compact(user.fullName) || employeeCode,
    email,
  };
};

const resolveNoticeRecipients = async (opts: {
  roles?: string[];
  recipientEmployeeCode?: string;
  preparedBy?: string;
}) => {
  const users = await readUsers().catch(() => [] as UserAccount[]);
  const active = users.filter((user) => accountCanReceiveTelephoneNotice(user));
  const namedCode = compact(opts.recipientEmployeeCode);
  if (namedCode && !compact(opts.preparedBy)) {
    let pinned = active.filter((user) => accountMatchesTelephoneIdentity(user, namedCode));
    if (!pinned.length && /^P?0*468$/i.test(namedCode.replace(/[^A-Z0-9]/g, ''))) {
      pinned = active.filter((user) => /omololu/i.test(compact(user.fullName)) && /bankole/i.test(compact(user.fullName)));
    }
    return Promise.all(pinned.map((user) => noticeRecipientFromUser(user)));
  }
  const pinned = namedCode ? active.filter((user) => accountMatchesTelephoneIdentity(user, namedCode)) : [];
  const prepared = compact(opts.preparedBy)
    ? active.filter((user) => accountMatchesTelephoneIdentity(user, opts.preparedBy || ''))
    : [];
  const fromRoles = active.filter((user) => accountMatchesTelephoneRoles(user, opts.roles || []));
  const seen = new Set<string>();
  const chosen: UserAccount[] = [];
  for (const user of [...pinned, ...prepared, ...fromRoles]) {
    const key = compact(user.employeeCode || user.username).toUpperCase() || compact(user.email).toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    chosen.push(user);
  }
  return Promise.all(chosen.map((user) => noticeRecipientFromUser(user)));
};

/** In-app notice plus email. A pinned employee code is the only recipient when that account exists. Otherwise the preparer and the active holders of the next-step role are notified. */
export const deliverTelephoneAllowanceNotice = async (opts: {
  actor: string;
  title: string;
  body: string;
  href?: string;
  roles?: string[];
  recipientEmployeeCode?: string;
  preparedBy?: string;
  severity?: 'info' | 'success' | 'warning' | 'critical';
  sendEmail?: boolean;
}): Promise<TelephoneNoticeDelivery[]> => {
  const roles = opts.roles || [];
  const href = opts.href || MODULE_HREF;
  const recipients = await resolveNoticeRecipients(opts);
  const workspaceLink = toAbsoluteWorkflowHref(href);
  const deliveries: TelephoneNoticeDelivery[] = [];

  if (!recipients.length) {
    if (opts.recipientEmployeeCode) {
      return [{
        employeeCode: compact(opts.recipientEmployeeCode),
        fullName: 'HR Manager',
        email: '',
        sent: false,
        reason: 'The HR Manager account for Omololu (P0468) was not found.',
      }];
    }
    try {
      await createEnterpriseNotification(systemSession(opts.actor), {
        title: opts.title,
        body: opts.body,
        module: 'Telephone Allowance',
        kind: 'Approval',
        severity: opts.severity || 'info',
        href,
        recipientRoles: roles,
        actor: opts.actor,
        channels: ['In-App', 'Email'],
      });
    } catch (error) {
      console.warn('[telephone-allowance] notification skipped', error instanceof Error ? error.message : error);
    }
    return [{ employeeCode: '', fullName: '', email: '', sent: false, reason: 'No active recipient for the next role.' }];
  }

  for (const recipient of recipients) {
    try {
      await createEnterpriseNotification(systemSession(opts.actor), {
        title: opts.title,
        body: opts.body,
        module: 'Telephone Allowance',
        kind: 'Approval',
        severity: opts.severity || 'warning',
        href,
        recipientEmployeeCode: recipient.employeeCode,
        recipientRoles: [],
        actor: opts.actor,
        channels: ['In-App', 'Email'],
        metadata: { recipientCode: recipient.employeeCode },
      });
    } catch (error) {
      console.warn('[telephone-allowance] in-app notification failed', error instanceof Error ? error.message : error);
    }

    if (!recipient.email) {
      deliveries.push({
        employeeCode: recipient.employeeCode,
        fullName: recipient.fullName,
        email: '',
        sent: false,
        reason: 'No mailbox on the employee record.',
      });
      continue;
    }
    if (opts.sendEmail === false) {
      deliveries.push({
        employeeCode: recipient.employeeCode,
        fullName: recipient.fullName,
        email: recipient.email,
        sent: false,
        reason: 'Email already issued for this handoff.',
      });
      continue;
    }

    const actionLabel = href.includes('/approvals')
      ? 'Open approval'
      : href.includes('/payment-reporting')
        ? 'Open payment'
        : 'Open cycle';
    try {
      const result = await sendTelephoneAllowanceWorkflowEmail({
        recipientName: recipient.fullName,
        recipientEmail: recipient.email,
        title: opts.title,
        body: opts.body,
        actorName: opts.actor,
        workspaceLink,
        actionLabel,
      });
      deliveries.push({
        employeeCode: recipient.employeeCode,
        fullName: recipient.fullName,
        email: recipient.email,
        sent: result.sent,
        reason: result.sent ? undefined : result.reason,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Email send failed.';
      console.warn('[telephone-allowance] email failed', reason);
      deliveries.push({
        employeeCode: recipient.employeeCode,
        fullName: recipient.fullName,
        email: recipient.email,
        sent: false,
        reason,
      });
    }
  }
  return deliveries;
};

const notifyHandoff = async (opts: {
  actor: string;
  title: string;
  body: string;
  href?: string;
  roles?: string[];
  recipientEmployeeCode?: string;
  preparedBy?: string;
  severity?: 'info' | 'success' | 'warning' | 'critical';
}) => {
  const deliveries = await deliverTelephoneAllowanceNotice(opts);
  const failed = deliveries.filter((item) => !item.sent);
  if (failed.length) {
    console.warn('[telephone-allowance] notice delivery incomplete', failed.map((item) => `${item.employeeCode || item.fullName}: ${item.reason || 'not sent'}`).join('; '));
  }
};

const appendAudit = async (
  mode: SqlMode,
  entry: Omit<TelephoneAudit, 'id' | 'createdAt'> & { id?: string; createdAt?: string },
) => {
  const audit: TelephoneAudit = {
    id: entry.id || newId(),
    cycleId: entry.cycleId ?? null,
    employeeCode: entry.employeeCode ?? null,
    user: entry.user,
    role: entry.role,
    action: entry.action,
    previousValue: entry.previousValue ?? null,
    newValue: entry.newValue ?? null,
    reason: entry.reason ?? null,
    workflowStage: entry.workflowStage ?? null,
    ip: entry.ip ?? null,
    createdAt: entry.createdAt || nowIso(),
  };
  if (mode.kind === 'json') {
    const store = await readJsonStore();
    store.audits.unshift(audit);
    store.audits = store.audits.slice(0, 5000);
    await writeJsonStore(store);
    return audit;
  }
  await mode.pool.request()
    .input('Id', sql.NVarChar(120), audit.id)
    .input('CycleId', sql.NVarChar(120), audit.cycleId)
    .input('EmployeeCode', sql.NVarChar(80), audit.employeeCode)
    .input('UserName', sql.NVarChar(220), audit.user)
    .input('UserRole', sql.NVarChar(120), audit.role)
    .input('ActionName', sql.NVarChar(160), audit.action)
    .input('PreviousValue', sql.NVarChar(sql.MAX), audit.previousValue)
    .input('NewValue', sql.NVarChar(sql.MAX), audit.newValue)
    .input('Reason', sql.NVarChar(700), audit.reason)
    .input('WorkflowStage', sql.NVarChar(60), audit.workflowStage)
    .input('IpAddress', sql.NVarChar(80), audit.ip)
    .input('CreatedAt', sql.DateTime2, new Date(audit.createdAt))
    .query(`
INSERT INTO [hris].[TelephoneAllowanceAudit]
  ([Id],[CycleId],[EmployeeCode],[UserName],[UserRole],[ActionName],[PreviousValue],[NewValue],[Reason],[WorkflowStage],[IpAddress],[CreatedAt])
VALUES
  (@Id,@CycleId,@EmployeeCode,@UserName,@UserRole,@ActionName,@PreviousValue,@NewValue,@Reason,@WorkflowStage,@IpAddress,@CreatedAt)
`);
  return audit;
};

/* ───────────────────────── JSON fallback ───────────────────────── */

const readJsonStore = async (): Promise<JsonStoreFile> => {
  const file = jsonStorePath();
  try {
    const raw = await fs.readFile(file, 'utf8');
    const parsed = JSON.parse(raw) as Partial<JsonStoreFile>;
    return {
      entitlements: Array.isArray(parsed.entitlements) ? parsed.entitlements : [],
      cycles: Array.isArray(parsed.cycles) ? parsed.cycles : [],
      payments: Array.isArray(parsed.payments) ? parsed.payments : [],
      exceptions: Array.isArray(parsed.exceptions) ? parsed.exceptions : [],
      audits: Array.isArray(parsed.audits) ? parsed.audits : [],
    };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return emptyJsonStore();
    throw error;
  }
};

const writeJsonStore = async (store: JsonStoreFile) => {
  const file = jsonStorePath();
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(store, null, 2), 'utf8');
};

/* ───────────────────────── SQL helpers ───────────────────────── */

const resolveMode = async (): Promise<SqlMode> => {
  const pool = await getDleEnterpriseDbPool();
  if (!pool) return { kind: 'json' };
  if (!schemaReady.value) {
    await pool.request().query(ensureTelephoneAllowanceSchemaSql);
    schemaReady.value = true;
  }
  return { kind: 'sql', pool };
};

const mapEntitlementRow = (row: Record<string, unknown>): TelephoneEntitlement => ({
  id: compact(row.Id),
  employeeCode: compact(row.EmployeeCode),
  employeeName: compact(row.EmployeeName),
  department: compact(row.Department),
  jobTitle: compact(row.JobTitle),
  monthlyAmount: roundMoney(Number(row.MonthlyAmount || 0)),
  effectiveFrom: compact(row.EffectiveFrom).slice(0, 10),
  effectiveTo: row.EffectiveTo ? compact(row.EffectiveTo).slice(0, 10) : null,
  status: (compact(row.Status) || 'Active') as EntitlementStatus,
  bankName: row.BankName == null ? null : compact(row.BankName),
  accountNo: row.AccountNo == null ? null : compact(row.AccountNo),
  sortCode: row.SortCode == null ? null : compact(row.SortCode),
  createdAt: row.CreatedAt instanceof Date ? row.CreatedAt.toISOString() : compact(row.CreatedAt) || nowIso(),
  updatedAt: row.UpdatedAt instanceof Date ? row.UpdatedAt.toISOString() : compact(row.UpdatedAt) || nowIso(),
  createdBy: compact(row.CreatedBy) || 'System',
});

const mapCycleRow = (row: Record<string, unknown>): TelephoneCycle => {
  const payload = parsePayload(row.PayloadJson);
  return {
    id: compact(row.Id),
    cycleCode: compact(row.CycleCode),
    year: Number(row.Year || 0),
    month1: Number(row.Month1 || 0),
    month2: Number(row.Month2 || 0),
    pairLabel: compact(row.PairLabel),
    pairCode: compact(row.PairCode),
    status: compact(row.Status) as TelephoneAllowanceStatus,
    currentOwnerRole: compact(row.CurrentOwnerRole),
    preparedBy: compact(row.PreparedBy),
    hrReviewedBy: row.HrReviewedBy == null ? null : compact(row.HrReviewedBy),
    locked: Boolean(row.Locked),
    rowVersion: Number(row.RowVersion || 1),
    month1Total: roundMoney(Number(row.Month1Total || 0)),
    month2Total: roundMoney(Number(row.Month2Total || 0)),
    bimonthlyTotal: roundMoney(Number(row.BimonthlyTotal || 0)),
    beneficiaryCount: Number(row.BeneficiaryCount || 0),
    originalBeneficiaryCount: row.OriginalBeneficiaryCount == null ? null : Number(row.OriginalBeneficiaryCount),
    originalBimonthlyTotal: row.OriginalBimonthlyTotal == null ? null : roundMoney(Number(row.OriginalBimonthlyTotal)),
    employees: payload.employees,
    versions: payload.versions,
    changes: payload.changes,
    approvals: payload.approvals,
    expensePaymentRequestId: payload.expensePaymentRequestId || null,
    expensePaymentRequestNumber: payload.expensePaymentRequestNumber || null,
    createdAt: row.CreatedAt instanceof Date ? row.CreatedAt.toISOString() : compact(row.CreatedAt) || nowIso(),
    updatedAt: row.UpdatedAt instanceof Date ? row.UpdatedAt.toISOString() : compact(row.UpdatedAt) || nowIso(),
    createdBy: compact(row.CreatedBy) || 'System',
  };
};

const mapPaymentRow = (row: Record<string, unknown>): TelephonePayment => {
  let items: PaymentItem[] = [];
  try {
    const parsed = typeof row.PayloadJson === 'string' ? JSON.parse(row.PayloadJson || '{}') : row.PayloadJson;
    items = Array.isArray((parsed as { items?: PaymentItem[] })?.items)
      ? (parsed as { items: PaymentItem[] }).items
      : Array.isArray(parsed)
        ? parsed as PaymentItem[]
        : [];
  } catch {
    items = [];
  }
  return {
    id: compact(row.Id),
    cycleId: compact(row.CycleId),
    cycleCode: compact(row.CycleCode),
    status: compact(row.Status) as TelephonePayment['status'],
    authorizedAmount: roundMoney(Number(row.AuthorizedAmount || 0)),
    paidAmount: roundMoney(Number(row.PaidAmount || 0)),
    beneficiaryCount: Number(row.BeneficiaryCount || 0),
    paymentDate: row.PaymentDate ? compact(row.PaymentDate).slice(0, 10) : null,
    paymentReference: row.PaymentReference == null ? null : compact(row.PaymentReference),
    bankReference: row.BankReference == null ? null : compact(row.BankReference),
    batchReference: row.BatchReference == null ? null : compact(row.BatchReference),
    remarks: row.Remarks == null ? null : compact(row.Remarks),
    items,
    createdAt: row.CreatedAt instanceof Date ? row.CreatedAt.toISOString() : compact(row.CreatedAt) || nowIso(),
    updatedAt: row.UpdatedAt instanceof Date ? row.UpdatedAt.toISOString() : compact(row.UpdatedAt) || nowIso(),
  };
};

const mapExceptionRow = (row: Record<string, unknown>): TelephoneException => ({
  id: compact(row.Id),
  cycleId: compact(row.CycleId),
  cycleCode: compact(row.CycleCode),
  employeeCode: row.EmployeeCode == null ? null : compact(row.EmployeeCode),
  employeeName: row.EmployeeName == null ? null : compact(row.EmployeeName),
  type: compact(row.Type),
  severity: (compact(row.Severity) || 'Medium') as TelephoneException['severity'],
  owner: compact(row.Owner),
  status: (compact(row.Status) || 'Open') as TelephoneException['status'],
  resolution: row.Resolution == null ? null : compact(row.Resolution),
  createdAt: row.CreatedAt instanceof Date ? row.CreatedAt.toISOString() : compact(row.CreatedAt) || nowIso(),
  resolvedAt: row.ResolvedAt ? (row.ResolvedAt instanceof Date ? row.ResolvedAt.toISOString() : compact(row.ResolvedAt)) : null,
});

const mapAuditRow = (row: Record<string, unknown>): TelephoneAudit => ({
  id: compact(row.Id),
  cycleId: row.CycleId == null ? null : compact(row.CycleId),
  employeeCode: row.EmployeeCode == null ? null : compact(row.EmployeeCode),
  user: compact(row.UserName),
  role: compact(row.UserRole),
  action: compact(row.ActionName),
  previousValue: row.PreviousValue == null ? null : String(row.PreviousValue),
  newValue: row.NewValue == null ? null : String(row.NewValue),
  reason: row.Reason == null ? null : compact(row.Reason),
  workflowStage: row.WorkflowStage == null ? null : compact(row.WorkflowStage),
  ip: row.IpAddress == null ? null : compact(row.IpAddress),
  createdAt: row.CreatedAt instanceof Date ? row.CreatedAt.toISOString() : compact(row.CreatedAt) || nowIso(),
});

const persistCycleSql = async (pool: sql.ConnectionPool, cycle: TelephoneCycle) => {
  await pool.request()
    .input('Id', sql.NVarChar(120), cycle.id)
    .input('CycleCode', sql.NVarChar(80), cycle.cycleCode)
    .input('Year', sql.Int, cycle.year)
    .input('Month1', sql.Int, cycle.month1)
    .input('Month2', sql.Int, cycle.month2)
    .input('PairLabel', sql.NVarChar(40), cycle.pairLabel)
    .input('PairCode', sql.NVarChar(20), cycle.pairCode)
    .input('Status', sql.NVarChar(60), cycle.status)
    .input('CurrentOwnerRole', sql.NVarChar(80), cycle.currentOwnerRole)
    .input('PreparedBy', sql.NVarChar(220), cycle.preparedBy)
    .input('HrReviewedBy', sql.NVarChar(220), cycle.hrReviewedBy ?? null)
    .input('Locked', sql.Bit, cycle.locked ? 1 : 0)
    .input('RowVersion', sql.Int, cycle.rowVersion)
    .input('Month1Total', sql.Decimal(18, 2), cycle.month1Total)
    .input('Month2Total', sql.Decimal(18, 2), cycle.month2Total)
    .input('BimonthlyTotal', sql.Decimal(18, 2), cycle.bimonthlyTotal)
    .input('BeneficiaryCount', sql.Int, cycle.beneficiaryCount)
    .input('OriginalBeneficiaryCount', sql.Int, cycle.originalBeneficiaryCount ?? null)
    .input('OriginalBimonthlyTotal', sql.Decimal(18, 2), cycle.originalBimonthlyTotal ?? null)
    .input('PayloadJson', sql.NVarChar(sql.MAX), serializePayload(cycle))
    .input('CreatedBy', sql.NVarChar(220), cycle.createdBy)
    .input('CreatedAt', sql.DateTime2, new Date(cycle.createdAt))
    .input('UpdatedAt', sql.DateTime2, new Date(cycle.updatedAt || nowIso()))
    .query(`
MERGE [hris].[TelephoneAllowanceCycle] AS t
USING (SELECT @Id AS [Id]) AS s ON t.[Id] = s.[Id]
WHEN MATCHED THEN UPDATE SET
  [CycleCode]=@CycleCode,[Year]=@Year,[Month1]=@Month1,[Month2]=@Month2,[PairLabel]=@PairLabel,[PairCode]=@PairCode,
  [Status]=@Status,[CurrentOwnerRole]=@CurrentOwnerRole,[PreparedBy]=@PreparedBy,[HrReviewedBy]=@HrReviewedBy,
  [Locked]=@Locked,[RowVersion]=@RowVersion,[Month1Total]=@Month1Total,[Month2Total]=@Month2Total,
  [BimonthlyTotal]=@BimonthlyTotal,[BeneficiaryCount]=@BeneficiaryCount,
  [OriginalBeneficiaryCount]=@OriginalBeneficiaryCount,[OriginalBimonthlyTotal]=@OriginalBimonthlyTotal,
  [PayloadJson]=@PayloadJson,[UpdatedAt]=@UpdatedAt
WHEN NOT MATCHED THEN INSERT
  ([Id],[CycleCode],[Year],[Month1],[Month2],[PairLabel],[PairCode],[Status],[CurrentOwnerRole],[PreparedBy],[HrReviewedBy],
   [Locked],[RowVersion],[Month1Total],[Month2Total],[BimonthlyTotal],[BeneficiaryCount],[OriginalBeneficiaryCount],
   [OriginalBimonthlyTotal],[PayloadJson],[CreatedBy],[CreatedAt],[UpdatedAt])
VALUES
  (@Id,@CycleCode,@Year,@Month1,@Month2,@PairLabel,@PairCode,@Status,@CurrentOwnerRole,@PreparedBy,@HrReviewedBy,
   @Locked,@RowVersion,@Month1Total,@Month2Total,@BimonthlyTotal,@BeneficiaryCount,@OriginalBeneficiaryCount,
   @OriginalBimonthlyTotal,@PayloadJson,@CreatedBy,@CreatedAt,@UpdatedAt);
`);
};

const persistPaymentSql = async (pool: sql.ConnectionPool, payment: TelephonePayment) => {
  await pool.request()
    .input('Id', sql.NVarChar(120), payment.id)
    .input('CycleId', sql.NVarChar(120), payment.cycleId)
    .input('CycleCode', sql.NVarChar(80), payment.cycleCode)
    .input('Status', sql.NVarChar(60), payment.status)
    .input('AuthorizedAmount', sql.Decimal(18, 2), payment.authorizedAmount)
    .input('PaidAmount', sql.Decimal(18, 2), payment.paidAmount)
    .input('BeneficiaryCount', sql.Int, payment.beneficiaryCount)
    .input('PaymentDate', sql.Date, payment.paymentDate || null)
    .input('PaymentReference', sql.NVarChar(120), payment.paymentReference ?? null)
    .input('BankReference', sql.NVarChar(120), payment.bankReference ?? null)
    .input('BatchReference', sql.NVarChar(120), payment.batchReference ?? null)
    .input('Remarks', sql.NVarChar(700), payment.remarks ?? null)
    .input('PayloadJson', sql.NVarChar(sql.MAX), JSON.stringify({ items: payment.items }))
    .input('CreatedAt', sql.DateTime2, new Date(payment.createdAt))
    .input('UpdatedAt', sql.DateTime2, new Date(payment.updatedAt || nowIso()))
    .query(`
MERGE [hris].[TelephoneAllowancePayment] AS t
USING (SELECT @Id AS [Id]) AS s ON t.[Id] = s.[Id]
WHEN MATCHED THEN UPDATE SET
  [CycleId]=@CycleId,[CycleCode]=@CycleCode,[Status]=@Status,[AuthorizedAmount]=@AuthorizedAmount,[PaidAmount]=@PaidAmount,
  [BeneficiaryCount]=@BeneficiaryCount,[PaymentDate]=@PaymentDate,[PaymentReference]=@PaymentReference,
  [BankReference]=@BankReference,[BatchReference]=@BatchReference,[Remarks]=@Remarks,[PayloadJson]=@PayloadJson,[UpdatedAt]=@UpdatedAt
WHEN NOT MATCHED THEN INSERT
  ([Id],[CycleId],[CycleCode],[Status],[AuthorizedAmount],[PaidAmount],[BeneficiaryCount],[PaymentDate],[PaymentReference],
   [BankReference],[BatchReference],[Remarks],[PayloadJson],[CreatedAt],[UpdatedAt])
VALUES
  (@Id,@CycleId,@CycleCode,@Status,@AuthorizedAmount,@PaidAmount,@BeneficiaryCount,@PaymentDate,@PaymentReference,
   @BankReference,@BatchReference,@Remarks,@PayloadJson,@CreatedAt,@UpdatedAt);
`);
};

const persistExceptionSql = async (pool: sql.ConnectionPool, ex: TelephoneException) => {
  await pool.request()
    .input('Id', sql.NVarChar(120), ex.id)
    .input('CycleId', sql.NVarChar(120), ex.cycleId)
    .input('CycleCode', sql.NVarChar(80), ex.cycleCode)
    .input('EmployeeCode', sql.NVarChar(80), ex.employeeCode ?? null)
    .input('EmployeeName', sql.NVarChar(220), ex.employeeName ?? null)
    .input('Type', sql.NVarChar(120), ex.type)
    .input('Severity', sql.NVarChar(20), ex.severity)
    .input('Owner', sql.NVarChar(220), ex.owner)
    .input('Status', sql.NVarChar(40), ex.status)
    .input('Resolution', sql.NVarChar(700), ex.resolution ?? null)
    .input('CreatedAt', sql.DateTime2, new Date(ex.createdAt))
    .input('ResolvedAt', sql.DateTime2, ex.resolvedAt ? new Date(ex.resolvedAt) : null)
    .query(`
MERGE [hris].[TelephoneAllowanceException] AS t
USING (SELECT @Id AS [Id]) AS s ON t.[Id] = s.[Id]
WHEN MATCHED THEN UPDATE SET
  [CycleId]=@CycleId,[CycleCode]=@CycleCode,[EmployeeCode]=@EmployeeCode,[EmployeeName]=@EmployeeName,
  [Type]=@Type,[Severity]=@Severity,[Owner]=@Owner,[Status]=@Status,[Resolution]=@Resolution,[ResolvedAt]=@ResolvedAt
WHEN NOT MATCHED THEN INSERT
  ([Id],[CycleId],[CycleCode],[EmployeeCode],[EmployeeName],[Type],[Severity],[Owner],[Status],[Resolution],[CreatedAt],[ResolvedAt])
VALUES
  (@Id,@CycleId,@CycleCode,@EmployeeCode,@EmployeeName,@Type,@Severity,@Owner,@Status,@Resolution,@CreatedAt,@ResolvedAt);
`);
};

const persistEntitlementSql = async (pool: sql.ConnectionPool, row: TelephoneEntitlement) => {
  await pool.request()
    .input('Id', sql.NVarChar(120), row.id)
    .input('EmployeeCode', sql.NVarChar(80), row.employeeCode)
    .input('EmployeeName', sql.NVarChar(220), row.employeeName)
    .input('Department', sql.NVarChar(180), row.department || null)
    .input('JobTitle', sql.NVarChar(180), row.jobTitle || null)
    .input('MonthlyAmount', sql.Decimal(18, 2), row.monthlyAmount)
    .input('EffectiveFrom', sql.Date, row.effectiveFrom)
    .input('EffectiveTo', sql.Date, row.effectiveTo)
    .input('Status', sql.NVarChar(40), row.status)
    .input('BankName', sql.NVarChar(180), row.bankName ?? null)
    .input('AccountNo', sql.NVarChar(80), row.accountNo ?? null)
    .input('SortCode', sql.NVarChar(40), row.sortCode ?? null)
    .input('CreatedBy', sql.NVarChar(220), row.createdBy)
    .input('CreatedAt', sql.DateTime2, new Date(row.createdAt))
    .input('UpdatedAt', sql.DateTime2, new Date(row.updatedAt))
    .query(`
MERGE [hris].[TelephoneAllowanceEntitlement] AS t
USING (SELECT @Id AS [Id]) AS s ON t.[Id] = s.[Id]
WHEN MATCHED THEN UPDATE SET
  [EmployeeCode]=@EmployeeCode,[EmployeeName]=@EmployeeName,[Department]=@Department,[JobTitle]=@JobTitle,
  [MonthlyAmount]=@MonthlyAmount,[EffectiveFrom]=@EffectiveFrom,[EffectiveTo]=@EffectiveTo,[Status]=@Status,
  [BankName]=@BankName,[AccountNo]=@AccountNo,[SortCode]=@SortCode,[UpdatedAt]=@UpdatedAt
WHEN NOT MATCHED THEN INSERT
  ([Id],[EmployeeCode],[EmployeeName],[Department],[JobTitle],[MonthlyAmount],[EffectiveFrom],[EffectiveTo],[Status],
   [BankName],[AccountNo],[SortCode],[CreatedBy],[CreatedAt],[UpdatedAt])
VALUES
  (@Id,@EmployeeCode,@EmployeeName,@Department,@JobTitle,@MonthlyAmount,@EffectiveFrom,@EffectiveTo,@Status,
   @BankName,@AccountNo,@SortCode,@CreatedBy,@CreatedAt,@UpdatedAt);
`);
};

const loadCycle = async (mode: SqlMode, idOrCode: string): Promise<TelephoneCycle | null> => {
  const key = compact(idOrCode);
  if (!key) return null;
  if (mode.kind === 'json') {
    const store = await readJsonStore();
    return store.cycles.find((c) => c.id === key || upperCode(c.cycleCode) === upperCode(key)) || null;
  }
  const rs = await mode.pool.request()
    .input('Key', sql.NVarChar(120), key)
    .query(`
SELECT TOP 1 * FROM [hris].[TelephoneAllowanceCycle]
WHERE [Id] = @Key OR [CycleCode] = @Key
`);
  const row = rs.recordset?.[0];
  return row ? mapCycleRow(row) : null;
};

const saveCycle = async (mode: SqlMode, cycle: TelephoneCycle) => {
  const next = applyTotals(cycle);
  if (mode.kind === 'json') {
    const store = await readJsonStore();
    const idx = store.cycles.findIndex((c) => c.id === next.id);
    if (idx >= 0) store.cycles[idx] = next;
    else store.cycles.unshift(next);
    await writeJsonStore(store);
    return next;
  }
  await persistCycleSql(mode.pool, next);
  return next;
};

const loadPaymentsForCycle = async (mode: SqlMode, cycleId: string): Promise<TelephonePayment[]> => {
  if (mode.kind === 'json') {
    const store = await readJsonStore();
    return store.payments.filter((p) => p.cycleId === cycleId);
  }
  const rs = await mode.pool.request()
    .input('CycleId', sql.NVarChar(120), cycleId)
    .query(`SELECT * FROM [hris].[TelephoneAllowancePayment] WHERE [CycleId] = @CycleId ORDER BY [CreatedAt] DESC`);
  return (rs.recordset || []).map(mapPaymentRow);
};

const usefulLabel = (value: unknown) => {
  const text = compact(value);
  if (!text || /^unassigned\b/i.test(text)) return '';
  return text;
};

const directoryIndex = async () => {
  const source = await readDirectoryEmployees();
  const identities = await payslipIdentityMap().catch(() => new Map());
  const byCode = new Map<string, {
    employeeCode: string;
    employeeName: string;
    department: string;
    jobTitle: string;
    bankName: string | null;
    accountNo: string | null;
    sortCode: string | null;
    status: string;
  }>();
  for (const emp of source.employees) {
    const code = upperCode(emp.employeeCode || emp.employeeId);
    if (!code) continue;
    const identity = identities.get(normalizePayrollMatchKey(code))
      || identities.get(normalizePayrollMatchKey(emp.employeeId))
      || identities.get(code);
    const hit = {
      employeeCode: compact(emp.employeeCode) || code,
      employeeName: compact(emp.fullName),
      department: usefulLabel(emp.department) || usefulLabel(identity?.department) || usefulLabel(emp.division) || usefulLabel(emp.businessUnit),
      jobTitle: usefulLabel(emp.jobTitle) || usefulLabel(identity?.jobTitle),
      bankName: compact(emp.bankName) || compact(identity?.bankName) || null,
      accountNo: compact(emp.accountNo) || compact(identity?.accountNo) || null,
      sortCode: compact(emp.branchCode) || compact(identity?.branchCode) || null,
      status: compact(emp.status),
    };
    const aliases = new Set([
      code,
      upperCode(emp.employeeId),
      upperCode(normalizePayrollMatchKey(code)),
      upperCode(normalizePayrollMatchKey(emp.employeeId)),
    ]);
    for (const alias of aliases) {
      if (alias) byCode.set(alias, hit);
    }
  }
  return byCode;
};

const lookupDirectory = (
  directory: Awaited<ReturnType<typeof directoryIndex>>,
  employeeCode: string,
) => directory.get(upperCode(employeeCode)) || directory.get(upperCode(normalizePayrollMatchKey(employeeCode)));

const syncExceptionsForCycle = async (mode: SqlMode, cycle: TelephoneCycle, actor: string) => {
  const openTypes = new Set<string>();
  const created: TelephoneException[] = [];
  for (const line of cycle.employees) {
    if (line.changeBadge === 'REMOVED') continue;
    for (const flag of line.exceptionFlags || []) {
      const key = `${line.employeeCode}|${flag}`;
      openTypes.add(key);
      created.push({
        id: newId(),
        cycleId: cycle.id,
        cycleCode: cycle.cycleCode,
        employeeCode: line.employeeCode,
        employeeName: line.employeeName,
        type: flag,
        severity: /bank/i.test(flag) ? 'Critical' : 'Medium',
        owner: actor,
        status: 'Open',
        resolution: null,
        createdAt: nowIso(),
        resolvedAt: null,
      });
    }
  }

  if (mode.kind === 'json') {
    const store = await readJsonStore();
    const others = store.exceptions.filter((e) => e.cycleId !== cycle.id || e.status === 'Resolved');
    const existingOpen = store.exceptions.filter((e) => e.cycleId === cycle.id && e.status !== 'Resolved');
    const keep = existingOpen.filter((e) => openTypes.has(`${e.employeeCode || ''}|${e.type}`));
    const keepKeys = new Set(keep.map((e) => `${e.employeeCode || ''}|${e.type}`));
    const add = created.filter((e) => !keepKeys.has(`${e.employeeCode || ''}|${e.type}`));
    store.exceptions = [...add, ...keep, ...others];
    await writeJsonStore(store);
    return;
  }

  const existing = await mode.pool.request()
    .input('CycleId', sql.NVarChar(120), cycle.id)
    .query(`SELECT * FROM [hris].[TelephoneAllowanceException] WHERE [CycleId] = @CycleId AND [Status] <> N'Resolved'`);
  const existingRows = (existing.recordset || []).map(mapExceptionRow);
  const keepKeys = new Set(existingRows.map((e) => `${e.employeeCode || ''}|${e.type}`));
  for (const ex of created) {
    const key = `${ex.employeeCode || ''}|${ex.type}`;
    if (keepKeys.has(key)) continue;
    await persistExceptionSql(mode.pool, ex);
  }
};

/* ───────────────────────── Validation ───────────────────────── */

export const validateCycleForApproval = (cycle: TelephoneCycle): CycleValidationResult => {
  const critical: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const active = (cycle.employees || []).filter((e) => e.changeBadge !== 'REMOVED');

  if (!active.length) {
    critical.push({ code: 'NO_EMPLOYEES', message: 'Schedule has no employees.' });
  }
  if (roundMoney(cycle.bimonthlyTotal) <= 0) {
    critical.push({ code: 'ZERO_TOTAL', message: 'Bimonthly total must be greater than zero.' });
  }

  const totals = recalcCycleTotals(active);
  if (roundMoney(totals.bimonthlyTotal) !== roundMoney(cycle.bimonthlyTotal)) {
    critical.push({ code: 'TOTAL_MISMATCH', message: 'Header totals do not match employee lines.' });
  }
  if (roundMoney(totals.month1Total + totals.month2Total) !== roundMoney(totals.bimonthlyTotal)) {
    critical.push({ code: 'MONTH_SUM', message: 'Bimonthly total must equal month1 + month2.' });
  }

  for (const line of active) {
    if (!lineTotalsConsistent(line)) {
      critical.push({
        code: 'LINE_TOTAL',
        message: `Line total mismatch for ${line.employeeCode}.`,
        employeeCode: line.employeeCode,
      });
    }
    if (line.bimonthlyTotal > 0 && !compact(line.accountNo)) {
      critical.push({
        code: 'MISSING_BANK',
        message: `Missing bank account for ${line.employeeCode}.`,
        employeeCode: line.employeeCode,
      });
    }
    if (!line.month1Eligible && !line.month2Eligible && line.bimonthlyTotal > 0) {
      critical.push({
        code: 'INELIGIBLE_PAID',
        message: `${line.employeeCode} has amount but no eligible month.`,
        employeeCode: line.employeeCode,
      });
    }
    if ((line.exceptionFlags || []).length) {
      warnings.push({
        code: 'LINE_EXCEPTION',
        message: `${line.employeeCode}: ${line.exceptionFlags.join('; ')}`,
        employeeCode: line.employeeCode,
      });
    }
    if (line.changeBadge === 'AMOUNT_CHANGED' || line.changeBadge === 'ADDED' || line.changeBadge === 'REMOVED') {
      warnings.push({
        code: 'CHANGE_BADGE',
        message: `${line.employeeCode} marked ${line.changeBadge}.`,
        employeeCode: line.employeeCode,
      });
    }
  }

  return { ok: critical.length === 0, critical, warnings };
};

/* ───────────────────────── Entitlements ───────────────────────── */

export const listEntitlements = async (): Promise<TelephoneEntitlement[]> => {
  const mode = await resolveMode();
  if (mode.kind === 'json') {
    const store = await readJsonStore();
    return [...store.entitlements].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  const rs = await mode.pool.request().query(`
SELECT * FROM [hris].[TelephoneAllowanceEntitlement]
ORDER BY [UpdatedAt] DESC
`);
  return (rs.recordset || []).map(mapEntitlementRow);
};

export const upsertEntitlement = async (input: EntitlementUpsertInput, actor: TelephoneActor): Promise<TelephoneEntitlement> => {
  const mode = await resolveMode();
  const code = upperCode(input.employeeCode);
  if (!code) throw new Error('Employee code is required.');
  const amount = roundMoney(Number(input.monthlyAmount));
  if (!(amount > 0)) throw new Error('Monthly amount must be greater than zero.');
  const effectiveFrom = compact(input.effectiveFrom).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveFrom)) throw new Error('effectiveFrom must be YYYY-MM-DD.');

  const directory = await directoryIndex();
  const dir = directory.get(code);
  const existingId = compact(input.id);
  let previous: TelephoneEntitlement | null = null;

  if (mode.kind === 'json') {
    const store = await readJsonStore();
    previous = existingId
      ? store.entitlements.find((e) => e.id === existingId) || null
      : store.entitlements.find((e) => upperCode(e.employeeCode) === code && e.status === 'Active') || null;
  } else if (existingId) {
    const rs = await mode.pool.request()
      .input('Id', sql.NVarChar(120), existingId)
      .query(`SELECT TOP 1 * FROM [hris].[TelephoneAllowanceEntitlement] WHERE [Id] = @Id`);
    previous = rs.recordset?.[0] ? mapEntitlementRow(rs.recordset[0]) : null;
  }

  const row: TelephoneEntitlement = {
    id: previous?.id || existingId || newId(),
    employeeCode: dir?.employeeCode || code,
    employeeName: compact(input.employeeName) || dir?.employeeName || previous?.employeeName || code,
    department: compact(input.department) || dir?.department || previous?.department || '',
    jobTitle: compact(input.jobTitle) || dir?.jobTitle || previous?.jobTitle || '',
    monthlyAmount: amount,
    effectiveFrom,
    effectiveTo: input.effectiveTo ? compact(input.effectiveTo).slice(0, 10) : null,
    status: (input.status || previous?.status || 'Active') as EntitlementStatus,
    bankName: input.bankName !== undefined ? input.bankName : (dir?.bankName ?? previous?.bankName ?? null),
    accountNo: input.accountNo !== undefined ? input.accountNo : (dir?.accountNo ?? previous?.accountNo ?? null),
    sortCode: input.sortCode !== undefined ? input.sortCode : (dir?.sortCode ?? previous?.sortCode ?? null),
    createdAt: previous?.createdAt || nowIso(),
    updatedAt: nowIso(),
    createdBy: previous?.createdBy || actor,
  };

  if (mode.kind === 'json') {
    const store = await readJsonStore();
    const idx = store.entitlements.findIndex((e) => e.id === row.id);
    if (idx >= 0) store.entitlements[idx] = row;
    else store.entitlements.unshift(row);
    await writeJsonStore(store);
  } else {
    await persistEntitlementSql(mode.pool, row);
  }

  await appendAudit(mode, {
    employeeCode: row.employeeCode,
    user: actor,
    role: 'IT',
    action: previous ? 'ENTITLEMENT_UPDATE' : 'ENTITLEMENT_CREATE',
    previousValue: previous ? JSON.stringify(previous) : null,
    newValue: JSON.stringify(row),
  });
  return row;
};

/* ───────────────────────── Cycles ───────────────────────── */

export const listCycles = async (): Promise<TelephoneCycle[]> => {
  const mode = await resolveMode();
  if (mode.kind === 'json') {
    const store = await readJsonStore();
    return [...store.cycles].sort((a, b) => `${b.year}-${b.month1}`.localeCompare(`${a.year}-${a.month1}`) || b.updatedAt.localeCompare(a.updatedAt));
  }
  const rs = await mode.pool.request().query(`
SELECT * FROM [hris].[TelephoneAllowanceCycle]
ORDER BY [Year] DESC, [Month1] DESC, [UpdatedAt] DESC
`);
  return (rs.recordset || []).map(mapCycleRow);
};

const previousCycleBefore = (cycles: TelephoneCycle[], year: number, month1: number) => {
  const earlier = cycles
    .filter((c) => c.year < year || (c.year === year && c.month1 < month1))
    .sort((a, b) => a.year - b.year || a.month1 - b.month1);
  return earlier.at(-1) || null;
};

const isCarryForwardLine = (line: CycleEmployeeLine) => {
  if (line.changeBadge === 'REMOVED' || line.status === 'Removed') return false;
  if (line.monthlyRate > 0) return true;
  if (line.month1Eligible || line.month2Eligible) return true;
  return roundMoney(line.bimonthlyTotal) > 0;
};

type DirectoryHit = {
  employeeCode: string;
  employeeName: string;
  department: string;
  jobTitle: string;
  bankName: string | null;
  accountNo: string | null;
  sortCode: string | null;
  status?: string;
};

const buildEmployeesForNewCycle = (
  year: number,
  pair: BimonthlyPair,
  entitlements: TelephoneEntitlement[],
  directory: Map<string, DirectoryHit>,
  previous: TelephoneCycle | null,
): CycleEmployeeLine[] => {
  const previousByCode = new Map(
    (previous?.employees || [])
      .filter(isCarryForwardLine)
      .map((line) => [upperCode(line.employeeCode), line] as const),
  );
  const codes = new Set<string>();
  for (const code of previousByCode.keys()) codes.add(code);
  for (const ent of entitlements) {
    if (ent.status === 'Suspended') continue;
    codes.add(upperCode(ent.employeeCode));
  }

  const employees: CycleEmployeeLine[] = [];
  for (const code of codes) {
    const dir = directory.get(code);
    if (dir && isInactiveDirectoryStatus(dir.status)) continue;
    const prev = previousByCode.get(code);
    const fromEntitlement = buildLineFromEntitlements(entitlements, dir?.employeeCode || prev?.employeeCode || code, year, pair, {
      employeeName: dir?.employeeName || prev?.employeeName,
      department: dir?.department || prev?.department,
      jobTitle: dir?.jobTitle || prev?.jobTitle,
      bankName: dir?.bankName ?? prev?.bankName ?? null,
      accountNo: dir?.accountNo ?? prev?.accountNo ?? null,
      sortCode: dir?.sortCode ?? prev?.sortCode ?? null,
    });
    if (fromEntitlement) {
      employees.push(refreshLineBadge({ ...fromEntitlement, id: newId() }, 'UNCHANGED'));
      continue;
    }
    if (!prev) continue;
    const monthlyRate = roundMoney(prev.monthlyRate || prev.month2Amount || prev.month1Amount || 0);
    if (!(monthlyRate > 0)) continue;
    employees.push(refreshLineBadge({
      id: newId(),
      employeeCode: dir?.employeeCode || prev.employeeCode,
      employeeName: dir?.employeeName || prev.employeeName,
      department: dir?.department || prev.department || '',
      jobTitle: dir?.jobTitle || prev.jobTitle || '',
      monthlyRate,
      month1Eligible: true,
      month1Amount: monthlyRate,
      month2Eligible: true,
      month2Amount: monthlyRate,
      bimonthlyTotal: roundMoney(monthlyRate * 2),
      changeBadge: 'UNCHANGED',
      changeReason: previous ? `Carried forward from ${previous.cycleCode}` : null,
      status: 'Eligible',
      bankName: dir?.bankName ?? prev.bankName ?? null,
      accountNo: dir?.accountNo ?? prev.accountNo ?? null,
      sortCode: dir?.sortCode ?? prev.sortCode ?? null,
      exceptionFlags: [],
    }, 'UNCHANGED'));
  }

  return employees.sort((a, b) => a.employeeName.localeCompare(b.employeeName) || a.employeeCode.localeCompare(b.employeeCode));
};

const suspendInactiveDirectoryEntitlements = async (
  directory: Awaited<ReturnType<typeof directoryIndex>>,
) => {
  const mode = await resolveMode();
  const entitlements = await listEntitlements();
  const suspended: string[] = [];
  for (const entitlement of entitlements) {
    if (entitlement.status !== 'Active') continue;
    const dir = lookupDirectory(directory, entitlement.employeeCode);
    if (!dir || !isInactiveDirectoryStatus(dir.status)) continue;
    const row: TelephoneEntitlement = {
      ...entitlement,
      status: 'Suspended',
      effectiveTo: entitlement.effectiveTo || nowIso().slice(0, 10),
      updatedAt: nowIso(),
    };
    if (mode.kind === 'json') {
      const store = await readJsonStore();
      const idx = store.entitlements.findIndex((item) => item.id === row.id);
      if (idx >= 0) store.entitlements[idx] = row;
      await writeJsonStore(store);
    } else {
      await persistEntitlementSql(mode.pool, row);
    }
    suspended.push(`${entitlement.employeeCode} ${entitlement.employeeName}`.trim());
  }
  if (suspended.length) {
    await appendAudit(mode, {
      user: 'Employee Directory',
      role: 'System',
      action: 'SUSPEND_INACTIVE_ENTITLEMENT',
      newValue: suspended.join(', '),
      reason: 'Inactive in Employee Directory',
    });
  }
  return suspended;
};

export const getCycle = async (idOrCode: string): Promise<TelephoneCycle | null> => {
  const mode = await resolveMode();
  const cycle = await loadCycle(mode, idOrCode);
  if (!cycle) return null;
  const directory = await directoryIndex();
  await suspendInactiveDirectoryEntitlements(directory);
  return removeInactiveDirectoryEmployees(cycle, directory);
};

const removeInactiveDirectoryEmployees = async (
  cycle: TelephoneCycle,
  directory?: Awaited<ReturnType<typeof directoryIndex>>,
): Promise<TelephoneCycle> => {
  if (cycle.locked || (!canEditSchedule(cycle.status, cycle.locked) && !canHrReviewEdit(cycle.status))) return cycle;
  directory = directory || await directoryIndex();
  const inactive = cycle.employees.filter((line) => {
    if (line.changeBadge === 'REMOVED') return false;
    const dir = lookupDirectory(directory, line.employeeCode);
    return Boolean(dir && isInactiveDirectoryStatus(dir.status));
  });
  const inactiveCodes = new Set(inactive.map((line) => upperCode(line.employeeCode)));
  let profileChanged = false;
  const employees = cycle.employees
    .filter((line) => !inactiveCodes.has(upperCode(line.employeeCode)))
    .map((line) => {
      const dir = lookupDirectory(directory, line.employeeCode);
      if (!dir) return line;
      const department = usefulLabel(line.department) || dir.department;
      const jobTitle = usefulLabel(line.jobTitle) || dir.jobTitle;
      const bankName = compact(line.bankName) || dir.bankName;
      const accountNo = compact(line.accountNo) || dir.accountNo;
      const sortCode = compact(line.sortCode) || dir.sortCode;
      if (
        department === line.department
        && jobTitle === (line.jobTitle || '')
        && (bankName || null) === (line.bankName || null)
        && (accountNo || null) === (line.accountNo || null)
        && (sortCode || null) === (line.sortCode || null)
      ) return line;
      profileChanged = true;
      return refreshLineBadge({
        ...line,
        department,
        jobTitle,
        bankName,
        accountNo,
        sortCode,
      }, line.changeBadge);
    });
  const totaled = applyTotals({ ...cycle, employees });
  const totalsChanged = totaled.beneficiaryCount !== cycle.beneficiaryCount
    || roundMoney(totaled.month1Total) !== roundMoney(cycle.month1Total)
    || roundMoney(totaled.month2Total) !== roundMoney(cycle.month2Total)
    || roundMoney(totaled.bimonthlyTotal) !== roundMoney(cycle.bimonthlyTotal);
  if (!inactive.length && !profileChanged && !totalsChanged) return cycle;

  const now = nowIso();
  const removals: CycleChange[] = inactive.map((line) => ({
    id: newId(),
    employeeCode: line.employeeCode,
    employeeName: line.employeeName,
    changeType: 'REMOVE',
    effectiveMonth: 'BOTH',
    previousMonthlyRate: line.monthlyRate,
    newMonthlyRate: 0,
    month1Eligible: false,
    month2Eligible: false,
    reason: 'Inactive in Employee Directory',
    comment: null,
    actor: 'Employee Directory',
    createdAt: now,
  }));
  const mode = await resolveMode();
  let next = bumpRowVersion({
    ...totaled,
    changes: inactive.length ? [...removals, ...cycle.changes] : cycle.changes,
  });
  next = await saveCycle(mode, next);
  await appendAudit(mode, {
    cycleId: next.id,
    user: 'Employee Directory',
    role: 'System',
    action: inactive.length ? 'REMOVE_INACTIVE_DIRECTORY' : 'SYNC_DIRECTORY_PROFILE',
    newValue: inactive.length
      ? inactive.map((line) => line.employeeCode).join(', ')
      : `beneficiaries ${next.beneficiaryCount}; total ${next.bimonthlyTotal}`,
    reason: inactive.length ? 'Inactive in Employee Directory' : 'Department and totals refreshed from Employee Directory',
    workflowStage: next.status,
  });
  return next;
};

const cycleCanDropInactiveEmployees = (cycle: TelephoneCycle) =>
  !cycle.locked && (canEditSchedule(cycle.status, cycle.locked) || canHrReviewEdit(cycle.status));

/** Drop directory-inactive employees from every schedule that is still being prepared. */
export const syncEditableTelephoneCyclesWithDirectory = async () => {
  const cycles = await listCycles();
  const directory = await directoryIndex();
  const suspendedEntitlements = await suspendInactiveDirectoryEntitlements(directory);
  const updated = [];
  for (const cycle of cycles) {
    if (!cycleCanDropInactiveEmployees(cycle)) continue;
    const beforeCodes = new Set(cycle.employees.filter((line) => line.changeBadge !== 'REMOVED').map((line) => upperCode(line.employeeCode)));
    const next = await removeInactiveDirectoryEmployees(cycle, directory);
    const afterCodes = new Set(next.employees.filter((line) => line.changeBadge !== 'REMOVED').map((line) => upperCode(line.employeeCode)));
    const removed = [...beforeCodes].filter((code) => !afterCodes.has(code));
    if (!removed.length && next.rowVersion === cycle.rowVersion) continue;
    updated.push({
      cycleCode: next.cycleCode,
      status: next.status,
      previousBeneficiaries: cycle.beneficiaryCount,
      beneficiaries: next.beneficiaryCount,
      bimonthlyTotal: next.bimonthlyTotal,
      removed,
    });
  }
  return { cycles: updated, suspendedEntitlements };
};

export const getCurrentCycle = async (): Promise<TelephoneCycle | null> => {
  const cycles = await listCycles();
  if (!cycles.length) return null;
  const editable = cycles.filter(cycleCanDropInactiveEmployees);
  const synced = new Map<string, TelephoneCycle>();
  if (editable.length) {
    const directory = await directoryIndex();
    await suspendInactiveDirectoryEntitlements(directory);
    for (const cycle of editable) {
      synced.set(cycle.id, await removeInactiveDirectoryEmployees(cycle, directory));
    }
  }
  const open = cycles.find((c) => !['PAID', 'COMPLETED'].includes(c.status));
  if (open) return synced.get(open.id) || open;
  const { year, pair } = currentOpenPair();
  const match = cycles.find((c) => c.year === year && c.pairCode === pair.code) || cycles[0] || null;
  return match ? synced.get(match.id) || match : null;
};

export const createNextCycle = async (
  actor: TelephoneActor,
  opts?: { year?: number; pairCode?: string },
): Promise<TelephoneCycle> => {
  const mode = await resolveMode();
  const cycles = await listCycles();
  let year: number;
  let pair = opts?.pairCode ? pairForCode(opts.pairCode) : null;

  if (opts?.year && pair) {
    year = opts.year;
  } else if (cycles.length) {
    const latest = [...cycles].sort((a, b) => a.year - b.year || a.month1 - b.month1).at(-1)!;
    const next = nextPairAfter(latest.year, latest.month1);
    year = opts?.year || next.year;
    pair = pair || next.pair;
  } else {
    // No cycles yet: during month 2 of the calendar pair, prepare the *next* pair
    // (current pair is assumed already paid outside the system unless imported).
    const asOf = new Date();
    const open = currentOpenPair(asOf);
    const calendarMonth = asOf.getUTCMonth() + 1;
    if (!opts?.pairCode && calendarMonth === open.pair.month2) {
      const next = nextPairAfter(open.year, open.pair.month1);
      year = opts?.year || next.year;
      pair = next.pair;
    } else {
      year = opts?.year || open.year;
      pair = pair || open.pair;
    }
  }

  const duplicate = cycles.find((c) => c.year === year && c.pairCode === pair!.code);
  if (duplicate) {
    throw new Error(`A cycle already exists for ${year} ${pair!.label} (${duplicate.cycleCode}).`);
  }

  const samePairCount = cycles.filter((c) => c.year === year && c.pairCode === pair!.code).length;
  const entitlements = await listEntitlements();
  const directory = await directoryIndex();
  const previous = previousCycleBefore(cycles, year, pair!.month1);
  const employees = buildEmployeesForNewCycle(year, pair!, entitlements, directory, previous);

  const now = nowIso();
  let cycle: TelephoneCycle = {
    id: newId(),
    cycleCode: buildCycleCode(year, pair!.code, samePairCount + 1),
    year,
    month1: pair!.month1,
    month2: pair!.month2,
    pairLabel: pair!.label,
    pairCode: pair!.code,
    status: 'DRAFT',
    currentOwnerRole: 'IT',
    preparedBy: actor,
    hrReviewedBy: null,
    locked: false,
    rowVersion: 1,
    month1Total: 0,
    month2Total: 0,
    bimonthlyTotal: 0,
    beneficiaryCount: 0,
    originalBeneficiaryCount: null,
    originalBimonthlyTotal: null,
    employees,
    versions: [],
    changes: [],
    approvals: [],
    createdAt: now,
    updatedAt: now,
    createdBy: actor,
  };
  cycle = applyTotals(cycle);
  cycle.originalBeneficiaryCount = cycle.beneficiaryCount;
  cycle.originalBimonthlyTotal = cycle.bimonthlyTotal;
  cycle.versions = [snapshotVersion(cycle, previous ? `IT Original (from ${previous.pairLabel} ${previous.year})` : 'IT Original', actor, 1)];

  cycle = await saveCycle(mode, cycle);
  await syncExceptionsForCycle(mode, cycle, actor);
  await appendAudit(mode, {
    cycleId: cycle.id,
    user: actor,
    role: 'IT',
    action: 'CREATE_CYCLE',
    newValue: JSON.stringify({
      cycleCode: cycle.cycleCode,
      beneficiaries: cycle.beneficiaryCount,
      previousCycleCode: previous?.cycleCode || null,
    }),
    workflowStage: cycle.status,
  });
  return cycle;
};

/** Fill / refresh an editable draft from previous cycle + active entitlements. */
export const populateDraftFromPrevious = async (
  cycleId: string,
  rowVersion: number,
  actor: TelephoneActor,
  opts?: { replaceExisting?: boolean },
): Promise<TelephoneCycle> => {
  const mode = await resolveMode();
  const existing = await loadCycle(mode, cycleId);
  if (!existing) throw new Error('Cycle not found.');
  assertRowVersion(existing, rowVersion);
  if (!canEditSchedule(existing.status, existing.locked)) {
    throw new Error(`Schedule cannot be repopulated in status ${existing.status}.`);
  }

  const cycles = await listCycles();
  const previous = previousCycleBefore(cycles, existing.year, existing.month1);
  if (!previous && !(await listEntitlements()).length) {
    throw new Error('No previous cycle or entitlements found to load beneficiaries from.');
  }

  const entitlements = await listEntitlements();
  const directory = await directoryIndex();
  const pair = pairForCode(existing.pairCode);
  const built = buildEmployeesForNewCycle(existing.year, pair, entitlements, directory, previous);
  if (!built.length) {
    throw new Error('No carry-forward beneficiaries found on the previous cycle or entitlements.');
  }

  const replace = opts?.replaceExisting !== false || existing.beneficiaryCount === 0;
  let employees = built;
  if (!replace && existing.employees.length) {
    const existingCodes = new Set(existing.employees.map((e) => upperCode(e.employeeCode)));
    const additions = built.filter((line) => !existingCodes.has(upperCode(line.employeeCode)));
    employees = [...existing.employees, ...additions];
  }

  let cycle = bumpRowVersion(applyTotals({
    ...existing,
    employees,
    versions: [
      ...existing.versions,
      snapshotVersion(
        { ...existing, employees },
        previous ? `Loaded from ${previous.pairLabel} ${previous.year}` : 'Loaded from entitlements',
        actor,
      ),
    ],
  }));
  cycle.originalBeneficiaryCount = cycle.beneficiaryCount;
  cycle.originalBimonthlyTotal = cycle.bimonthlyTotal;
  cycle = await saveCycle(mode, cycle);
  cycle = await removeInactiveDirectoryEmployees(cycle);
  await syncExceptionsForCycle(mode, cycle, actor);
  await appendAudit(mode, {
    cycleId: cycle.id,
    user: actor,
    role: 'IT',
    action: 'POPULATE_FROM_PREVIOUS',
    newValue: JSON.stringify({
      beneficiaries: cycle.beneficiaryCount,
      previousCycleCode: previous?.cycleCode || null,
      replace,
    }),
    workflowStage: cycle.status,
  });
  return cycle;
};

export const saveCycleDraft = async (
  cycleId: string,
  rowVersion: number,
  patch: CycleDraftPatch,
  actor: TelephoneActor,
): Promise<TelephoneCycle> => {
  const mode = await resolveMode();
  const existing = await loadCycle(mode, cycleId);
  if (!existing) throw new Error('Cycle not found.');
  assertRowVersion(existing, rowVersion);
  const editableWhileWithHr = existing.status === 'PENDING_HR_REVIEW' && !existing.locked;
  if (!canEditSchedule(existing.status, existing.locked) && !editableWhileWithHr) {
    throw new Error(`Schedule cannot be edited in status ${existing.status}.`);
  }

  const looksLikeMaskedAccount = (value: string | null | undefined) => {
    const raw = String(value || '').replace(/\s+/g, '');
    return Boolean(raw) && /^\*+\d{0,4}$/.test(raw);
  };

  let next: TelephoneCycle = {
    ...existing,
    preparedBy: patch.preparedBy || existing.preparedBy,
    currentOwnerRole: patch.currentOwnerRole || existing.currentOwnerRole,
    employees: patch.employees
      ? patch.employees.map((line) => {
          const previous = existing.employees.find((row) =>
            row.id === line.id
            || upperCode(row.employeeCode) === upperCode(line.employeeCode),
          );
          const accountNo = looksLikeMaskedAccount(line.accountNo) && previous?.accountNo
            ? previous.accountNo
            : line.accountNo;
          return refreshLineBadge({ ...line, accountNo }, line.changeBadge);
        })
      : existing.employees,
  };
  next = bumpRowVersion(applyTotals(next));
  next = await saveCycle(mode, next);
  next = await removeInactiveDirectoryEmployees(next);
  await syncExceptionsForCycle(mode, next, actor);
  await appendAudit(mode, {
    cycleId: next.id,
    user: actor,
    role: 'IT',
    action: 'SAVE_DRAFT',
    previousValue: String(existing.rowVersion),
    newValue: String(next.rowVersion),
    workflowStage: next.status,
  });
  return next;
};

export const sendToHrReview = async (
  cycleId: string,
  rowVersion: number,
  actor: TelephoneActor,
): Promise<TelephoneCycle> => {
  const mode = await resolveMode();
  let cycle = await loadCycle(mode, cycleId);
  if (!cycle) throw new Error('Cycle not found.');
  if (cycle.status === 'PENDING_HR_REVIEW') return cycle;
  assertRowVersion(cycle, rowVersion);
  assertTransition(cycle.status, 'PENDING_HR_REVIEW');
  cycle = await removeInactiveDirectoryEmployees(cycle);

  const hasItOriginal = cycle.versions.some((v) => v.label === 'IT Original');
  if (!hasItOriginal) {
    cycle = {
      ...cycle,
      versions: [...cycle.versions, snapshotVersion(cycle, 'IT Original', actor)],
    };
  }

  cycle = bumpRowVersion({
    ...applyTotals(cycle),
    status: 'PENDING_HR_REVIEW',
    currentOwnerRole: ownerRoleForStatus('PENDING_HR_REVIEW'),
    locked: false,
  });
  cycle = await saveCycle(mode, cycle);
  await appendAudit(mode, {
    cycleId: cycle.id,
    user: actor,
    role: 'IT',
    action: 'SEND_TO_HR_REVIEW',
    newValue: cycle.status,
    workflowStage: cycle.status,
  });
  await notifyHandoff({
    actor,
    title: `Telephone allowance ready for HR review`,
    body: `${cycle.cycleCode} (${cycle.pairLabel} ${cycle.year}) was sent for HR review by ${actor}.`,
    href: manageHref(cycle.id),
    roles: ['HR Manager'],
    recipientEmployeeCode: 'P0468',
    severity: 'warning',
  });
  return cycle;
};

const requireHrReviewCycle = async (mode: SqlMode, cycleId: string, rowVersion: number) => {
  let cycle = await loadCycle(mode, cycleId);
  if (!cycle) throw new Error('Cycle not found.');
  assertRowVersion(cycle, rowVersion);
  if (!canHrReviewEdit(cycle.status)) {
    throw new Error('HR edits are only allowed while the cycle is in PENDING_HR_REVIEW.');
  }
  cycle = await removeInactiveDirectoryEmployees(cycle);
  return cycle;
};

export const hrAddEmployee = async (
  cycleId: string,
  rowVersion: number,
  input: HrAddEmployeeInput,
  actor: TelephoneActor,
): Promise<TelephoneCycle> => {
  const mode = await resolveMode();
  let cycle = await requireHrReviewCycle(mode, cycleId, rowVersion);
  const code = upperCode(input.employeeCode);
  if (!code) throw new Error('Employee code is required.');
  if (cycle.employees.some((e) => upperCode(e.employeeCode) === code && e.changeBadge !== 'REMOVED')) {
    throw new Error(`Employee ${code} is already on this schedule.`);
  }

  const directory = await directoryIndex();
  const dir = lookupDirectory(directory, code);
  if (dir && isInactiveDirectoryStatus(dir.status)) {
    throw new Error(`${dir.employeeName || code} is ${dir.status} in the Employee Directory and cannot be added to telephone allowance.`);
  }
  const month1Eligible = input.month1Eligible !== false;
  const month2Eligible = input.month2Eligible !== false;
  const rate = roundMoney(Number(input.monthlyRate));
  const month1Amount = roundMoney(input.month1Amount ?? (month1Eligible ? rate : 0));
  const month2Amount = roundMoney(input.month2Amount ?? (month2Eligible ? rate : 0));

  const line = refreshLineBadge({
    id: newId(),
    employeeCode: dir?.employeeCode || code,
    employeeName: compact(input.employeeName) || dir?.employeeName || code,
    department: compact(input.department) || dir?.department || '',
    jobTitle: compact(input.jobTitle) || dir?.jobTitle || '',
    monthlyRate: rate,
    month1Eligible,
    month1Amount: month1Eligible ? month1Amount : 0,
    month2Eligible,
    month2Amount: month2Eligible ? month2Amount : 0,
    bimonthlyTotal: 0,
    changeBadge: 'ADDED',
    changeReason: input.reason,
    status: 'Changed',
    bankName: input.bankName ?? dir?.bankName ?? null,
    accountNo: input.accountNo ?? dir?.accountNo ?? null,
    sortCode: input.sortCode ?? dir?.sortCode ?? null,
    exceptionFlags: [],
  }, 'ADDED');

  const change: CycleChange = {
    id: newId(),
    employeeCode: line.employeeCode,
    employeeName: line.employeeName,
    changeType: 'ADD',
    effectiveMonth: month1Eligible && month2Eligible ? 'BOTH' : month1Eligible ? 1 : 2,
    previousMonthlyRate: null,
    newMonthlyRate: rate,
    month1Eligible,
    month2Eligible,
    reason: input.reason,
    comment: input.comment ?? null,
    actor,
    createdAt: nowIso(),
  };

  cycle = bumpRowVersion(applyTotals({
    ...cycle,
    employees: [...cycle.employees.filter((e) => !(upperCode(e.employeeCode) === code && e.changeBadge === 'REMOVED')), line],
    changes: [change, ...cycle.changes],
  }));
  cycle = await saveCycle(mode, cycle);
  await syncExceptionsForCycle(mode, cycle, actor);
  await appendAudit(mode, {
    cycleId: cycle.id,
    employeeCode: line.employeeCode,
    user: actor,
    role: 'HR Review',
    action: 'HR_ADD_EMPLOYEE',
    newValue: JSON.stringify(line),
    reason: input.reason,
    workflowStage: cycle.status,
  });
  return cycle;
};

export const hrRemoveEmployee = async (
  cycleId: string,
  rowVersion: number,
  employeeCode: string,
  reason: string,
  actor: TelephoneActor,
  comment?: string | null,
  effectiveMonth: 1 | 2 | 'BOTH' = 'BOTH',
): Promise<TelephoneCycle> => {
  const mode = await resolveMode();
  let cycle = await requireHrReviewCycle(mode, cycleId, rowVersion);
  const code = upperCode(employeeCode);
  const idx = cycle.employees.findIndex((e) => upperCode(e.employeeCode) === code);
  if (idx < 0) throw new Error(`Employee ${code} not found on schedule.`);
  const previous = cycle.employees[idx];
  const clearMonth1 = effectiveMonth === 1 || effectiveMonth === 'BOTH';
  const clearMonth2 = effectiveMonth === 2 || effectiveMonth === 'BOTH';
  const next = {
    ...previous,
    month1Eligible: clearMonth1 ? false : previous.month1Eligible,
    month2Eligible: clearMonth2 ? false : previous.month2Eligible,
    month1Amount: clearMonth1 ? 0 : previous.month1Amount,
    month2Amount: clearMonth2 ? 0 : previous.month2Amount,
    bimonthlyTotal: 0,
    changeBadge: 'REMOVED' as const,
    changeReason: reason,
    status: 'Removed' as const,
  };
  const removed = refreshLineBadge({
    ...next,
    changeBadge: (!next.month1Eligible && !next.month2Eligible)
      ? 'REMOVED'
      : (!next.month1Eligible ? 'MONTH2_ONLY' : !next.month2Eligible ? 'MONTH1_ONLY' : 'REMOVED'),
    status: (!next.month1Eligible && !next.month2Eligible) ? 'Removed' : 'Changed',
  }, (!next.month1Eligible && !next.month2Eligible) ? 'REMOVED' : (!next.month1Eligible ? 'MONTH2_ONLY' : 'MONTH1_ONLY'));

  const change: CycleChange = {
    id: newId(),
    employeeCode: previous.employeeCode,
    employeeName: previous.employeeName,
    changeType: 'REMOVE',
    effectiveMonth,
    previousMonthlyRate: previous.monthlyRate,
    newMonthlyRate: 0,
    month1Eligible: removed.month1Eligible,
    month2Eligible: removed.month2Eligible,
    reason,
    comment: comment ?? null,
    actor,
    createdAt: nowIso(),
  };

  const employees = [...cycle.employees];
  employees[idx] = removed;
  cycle = bumpRowVersion(applyTotals({
    ...cycle,
    employees,
    changes: [change, ...cycle.changes],
  }));
  cycle = await saveCycle(mode, cycle);
  await appendAudit(mode, {
    cycleId: cycle.id,
    employeeCode: previous.employeeCode,
    user: actor,
    role: 'HR Review',
    action: 'HR_REMOVE_EMPLOYEE',
    previousValue: JSON.stringify(previous),
    reason,
    workflowStage: cycle.status,
  });
  return cycle;
};

export const hrAdjustAmount = async (
  cycleId: string,
  rowVersion: number,
  input: HrAdjustAmountInput,
  actor: TelephoneActor,
): Promise<TelephoneCycle> => {
  const mode = await resolveMode();
  let cycle = await requireHrReviewCycle(mode, cycleId, rowVersion);
  const code = upperCode(input.employeeCode);
  const idx = cycle.employees.findIndex((e) => upperCode(e.employeeCode) === code && e.changeBadge !== 'REMOVED');
  if (idx < 0) throw new Error(`Employee ${code} not found on schedule.`);
  const previous = cycle.employees[idx];

  const month1Eligible = input.month1Eligible ?? previous.month1Eligible;
  const month2Eligible = input.month2Eligible ?? previous.month2Eligible;
  const rate = roundMoney(input.monthlyRate ?? previous.monthlyRate);
  let month1Amount = roundMoney(input.month1Amount ?? (month1Eligible ? rate : 0));
  let month2Amount = roundMoney(input.month2Amount ?? (month2Eligible ? rate : 0));
  if (input.effectiveMonth === 1) {
    month2Amount = previous.month2Amount;
  } else if (input.effectiveMonth === 2) {
    month1Amount = previous.month1Amount;
  }

  const looksLikeMaskedAccount = (value: string | null | undefined) => {
    const raw = String(value || '').replace(/\s+/g, '');
    return Boolean(raw) && /^\*+\d{0,4}$/.test(raw);
  };
  const bankName = input.bankName !== undefined
    ? (compact(input.bankName) || null)
    : previous.bankName ?? null;
  const accountNo = input.accountNo !== undefined
    ? (looksLikeMaskedAccount(input.accountNo)
      ? previous.accountNo ?? null
      : (compact(input.accountNo) || null))
    : previous.accountNo ?? null;
  const sortCode = input.sortCode !== undefined
    ? (compact(input.sortCode) || null)
    : previous.sortCode ?? null;
  const bankChanged = bankName !== (previous.bankName || null)
    || accountNo !== (previous.accountNo || null)
    || sortCode !== (previous.sortCode || null);
  const amountChanged = rate !== previous.monthlyRate
    || month1Eligible !== previous.month1Eligible
    || month2Eligible !== previous.month2Eligible;
  const changeType: CycleChange['changeType'] = amountChanged
    ? (input.month1Eligible !== undefined || input.month2Eligible !== undefined ? 'ELIGIBILITY' : 'AMOUNT')
    : bankChanged
      ? 'BANK'
      : 'AMOUNT';

  const nextLine = refreshLineBadge({
    ...previous,
    monthlyRate: rate,
    month1Eligible,
    month2Eligible,
    month1Amount: month1Eligible ? month1Amount : 0,
    month2Amount: month2Eligible ? month2Amount : 0,
    bankName,
    accountNo,
    sortCode,
    changeBadge: amountChanged || previous.changeBadge === 'ADDED' ? (previous.changeBadge === 'ADDED' ? 'ADDED' : 'AMOUNT_CHANGED') : previous.changeBadge,
    changeReason: input.reason,
    status: 'Changed',
  }, amountChanged ? (previous.changeBadge === 'ADDED' ? 'ADDED' : 'AMOUNT_CHANGED') : previous.changeBadge);

  const change: CycleChange = {
    id: newId(),
    employeeCode: previous.employeeCode,
    employeeName: previous.employeeName,
    changeType,
    effectiveMonth: input.effectiveMonth || (month1Eligible && month2Eligible ? 'BOTH' : month1Eligible ? 1 : 2),
    previousMonthlyRate: previous.monthlyRate,
    newMonthlyRate: rate,
    month1Eligible,
    month2Eligible,
    reason: input.reason,
    comment: input.comment ?? null,
    actor,
    createdAt: nowIso(),
  };

  const employees = [...cycle.employees];
  employees[idx] = nextLine;
  cycle = bumpRowVersion(applyTotals({
    ...cycle,
    employees,
    changes: [change, ...cycle.changes],
  }));
  cycle = await saveCycle(mode, cycle);
  await syncExceptionsForCycle(mode, cycle, actor);
  await appendAudit(mode, {
    cycleId: cycle.id,
    employeeCode: previous.employeeCode,
    user: actor,
    role: 'HR Review',
    action: 'HR_ADJUST_AMOUNT',
    previousValue: JSON.stringify(previous),
    newValue: JSON.stringify(nextLine),
    reason: input.reason,
    workflowStage: cycle.status,
  });
  return cycle;
};

export const completeHrReview = async (
  cycleId: string,
  rowVersion: number,
  actor: TelephoneActor,
  comment?: string | null,
): Promise<TelephoneCycle> => {
  const mode = await resolveMode();
  let cycle = await loadCycle(mode, cycleId);
  if (!cycle) throw new Error('Cycle not found.');
  assertRowVersion(cycle, rowVersion);
  assertTransition(cycle.status, 'RETURNED_TO_IT');
  cycle = await removeInactiveDirectoryEmployees(cycle);

  cycle = applyTotals({
    ...cycle,
    status: 'RETURNED_TO_IT',
    currentOwnerRole: ownerRoleForStatus('RETURNED_TO_IT'),
    hrReviewedBy: actor,
    versions: [...cycle.versions, snapshotVersion(cycle, 'HR Reviewed', actor, 2)],
  });
  cycle = bumpRowVersion(cycle);
  cycle = await saveCycle(mode, cycle);
  await appendAudit(mode, {
    cycleId: cycle.id,
    user: actor,
    role: 'HR Review',
    action: 'COMPLETE_HR_REVIEW',
    newValue: cycle.status,
    reason: comment || null,
    workflowStage: cycle.status,
  });
  await notifyHandoff({
    actor,
    title: `HR review completed — ${cycle.cycleCode}`,
    body: `${actor} completed HR review${comment ? `: ${comment}` : ''}. IT validation can proceed.`,
    href: manageHref(cycle.id),
    roles: ['Super Administrator'],
    preparedBy: cycle.preparedBy,
    severity: 'success',
  });
  return cycle;
};

export const initiateApproval = async (
  cycleId: string,
  rowVersion: number,
  actor: TelephoneActor,
): Promise<TelephoneCycle> => {
  const mode = await resolveMode();
  let cycle = await loadCycle(mode, cycleId);
  if (!cycle) throw new Error('Cycle not found.');
  if (cycle.status === 'PENDING_HR_APPROVAL' && cycle.locked) return cycle;
  assertRowVersion(cycle, rowVersion);
  assertTransition(cycle.status, 'PENDING_HR_APPROVAL');
  cycle = await removeInactiveDirectoryEmployees(cycle);

  const validation = validateCycleForApproval(cycle);
  if (!validation.ok) {
    throw new Error(`Cannot initiate approval: ${validation.critical.map((c) => c.message).join(' ')}`);
  }

  cycle = applyTotals({
    ...cycle,
    status: 'PENDING_HR_APPROVAL',
    currentOwnerRole: ownerRoleForStatus('PENDING_HR_APPROVAL'),
    locked: true,
    versions: [...cycle.versions, snapshotVersion(cycle, 'Final Approval Snapshot', actor)],
  });
  cycle = bumpRowVersion(cycle);
  cycle = await saveCycle(mode, cycle);
  await appendAudit(mode, {
    cycleId: cycle.id,
    user: actor,
    role: 'IT',
    action: 'INITIATE_APPROVAL',
    newValue: cycle.status,
    workflowStage: cycle.status,
  });
  await notifyHandoff({
    actor,
    title: `Approval initiated — ${cycle.cycleCode}`,
    body: `${cycle.cycleCode} is locked and pending HR formal approval.`,
    href: approvalHref(cycle.id),
    roles: ['HR Manager'],
    recipientEmployeeCode: 'P0468',
  });
  return cycle;
};

const assertCanApproveOwn = (cycle: TelephoneCycle, actor: string, canApproveOwn: boolean) => {
  if (canApproveOwn) return;
  const prep = compact(cycle.preparedBy).toLowerCase();
  const act = compact(actor).toLowerCase();
  if (prep && act && prep === act) {
    throw new Error('Segregation of duties: the preparer cannot formally approve their own schedule.');
  }
};

const pushApproval = (
  cycle: TelephoneCycle,
  stage: CycleApproval['stage'],
  action: CycleApproval['action'],
  actor: string,
  actorRole: string,
  comment?: string | null,
  reason?: string | null,
): TelephoneCycle => ({
  ...cycle,
  approvals: [
    {
      id: newId(),
      stage,
      action,
      actor,
      actorRole,
      comment: comment ?? null,
      reason: reason ?? null,
      createdAt: nowIso(),
    },
    ...cycle.approvals,
  ],
});

type TelephoneExpenseOrigin = {
  requesterCode: string;
  requesterName: string;
  requesterJobTitle: string;
  submittedAt: string;
  hrActorName: string;
  hrActorCode?: string | null;
  hrComment?: string | null;
  hrApprovedAt: string;
};

const personNameKey = (value: string) =>
  compact(value)
    .toLowerCase()
    .replace(/^(mr|mrs|ms|miss|dr)\.?\s+/, '')
    .replace(/[^a-z\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

const findEmployeeByHint = async (hint: string) => {
  const key = compact(hint).toUpperCase();
  if (!key) return null;
  const { readDirectoryEmployees } = await import('@/lib/payroll-employee-source');
  const { employees } = await readDirectoryEmployees().catch(() => ({ employees: [] as Array<{ employeeCode?: string; employeeId?: string; fullName?: string; jobTitle?: string }> }));
  const nameKey = personNameKey(hint);
  const fromDirectory = (employees || []).find((employee) => {
    const code = compact(employee.employeeCode).toUpperCase();
    const id = compact(employee.employeeId).toUpperCase();
    const name = personNameKey(compact(employee.fullName));
    return code === key || id === key || (nameKey && name === nameKey);
  });
  if (fromDirectory) {
    return {
      code: compact(fromDirectory.employeeCode || fromDirectory.employeeId).toUpperCase(),
      name: compact(fromDirectory.fullName),
      jobTitle: compact(fromDirectory.jobTitle),
    };
  }
  const users = await readUsers().catch(() => [] as UserAccount[]);
  const user = users.find((item) => {
    const code = compact(item.employeeCode).toUpperCase();
    const username = compact(item.username).toUpperCase();
    return code === key || username === key || personNameKey(item.fullName) === nameKey;
  });
  if (!user) return null;
  return {
    code: compact(user.employeeCode || user.username).toUpperCase(),
    name: compact(user.fullName),
    jobTitle: compact(user.jobTitle),
  };
};

const resolveTelephoneExpenseOrigin = async (
  cycle: TelephoneCycle,
  hr: { actorName?: string | null; actorCode?: string | null; comment?: string | null; approvedAt?: string | null },
  requesterCodeOverride?: string | null,
): Promise<TelephoneExpenseOrigin> => {
  const recordedHr = cycle.approvals.find((item) => item.stage === 'HR' && item.action === 'APPROVE');
  const hrHint = compact(hr.actorCode) || compact(hr.actorName) || compact(recordedHr?.actor) || compact(cycle.hrReviewedBy);
  const hrEmployee = await findEmployeeByHint(hrHint);
  const requesterHint = compact(requesterCodeOverride) || compact(cycle.preparedBy) || compact(cycle.createdBy);
  const requester = await findEmployeeByHint(requesterHint);
  const requesterCode = compact(requester?.code || requesterCodeOverride).toUpperCase();
  const requesterName = compact(requester?.name) || compact(cycle.preparedBy) || requesterCode;
  if (!requesterName) throw new Error('The telephone allowance requester could not be identified.');
  const hrName = compact(hrEmployee?.name) || compact(hr.actorName) || compact(recordedHr?.actor) || compact(cycle.hrReviewedBy) || 'HR Manager';
  const submittedAt = cycle.createdAt || nowIso();
  const hrApprovedAt = compact(hr.approvedAt) || compact(recordedHr?.createdAt) || nowIso();
  return {
    requesterCode,
    requesterName: requesterCode && !requesterName.includes(requesterCode) ? `${requesterName} (${requesterCode})` : requesterName,
    requesterJobTitle: compact(requester?.jobTitle) || 'Requester',
    submittedAt,
    hrActorName: hrEmployee?.code && !hrName.includes(hrEmployee.code) ? `${hrName} (${hrEmployee.code})` : hrName,
    hrActorCode: hrEmployee?.code || compact(hr.actorCode) || null,
    hrComment: hr.comment ?? recordedHr?.comment ?? null,
    hrApprovedAt: hrApprovedAt > submittedAt ? hrApprovedAt : new Date(new Date(submittedAt).getTime() + 1000).toISOString(),
  };
};

const telephoneExpenseNarrative = (cycle: TelephoneCycle, origin: TelephoneExpenseOrigin, payableCount: number) =>
  `${origin.requesterName} submitted telephone allowance ${cycle.cycleCode} for ${payableCount} employees. The HR Manager approved it. The attached PDF and Excel file are the employee payment list. It is awaiting the Finance Manager, then the CFO, then the MD.`;

const raiseTelephoneExpensePayment = async (
  cycle: TelephoneCycle,
  origin: TelephoneExpenseOrigin,
) => {
  const payable = cycle.employees.filter((line) => line.changeBadge !== 'REMOVED' && line.bimonthlyTotal > 0);
  if (!(Number(cycle.bimonthlyTotal) > 0) || !payable.length) {
    throw new Error('Cannot convert a schedule with no payable employees to an expense payment.');
  }

  const { createPaymentRequest, findTelephoneAllowancePaymentRequest } = await import('@/lib/finance-intelligence/payment-requests-service');
  let linked = cycle.expensePaymentRequestId
    ? { requestId: cycle.expensePaymentRequestId, requestNumber: cycle.expensePaymentRequestNumber || '' }
    : await findTelephoneAllowancePaymentRequest(cycle.id);
  if (linked?.requestId) return linked;

  const narrative = telephoneExpenseNarrative(cycle, origin, payable.length);
  const pdf = buildTelephoneAllowanceSchedulePdf(cycle, origin.hrActorName);
  const fileName = `${cycle.cycleCode}-employee-payment-list.pdf`;
  const created = await createPaymentRequest({
    paymentType: 'Expense Payment',
    title: `Telephone Allowance ${cycle.pairLabel} ${cycle.year}`,
    purpose: `Staff telephone allowance for ${cycle.pairLabel} ${cycle.year} (${cycle.cycleCode}).`,
    businessJustification: narrative,
    beneficiaryName: 'Staff Telephone Allowance',
    beneficiaryBankSummary: 'Employee bank details are on the attached payment schedule.',
    description: `Bimonthly telephone allowance ${cycle.cycleCode}. ${payable.length} employees. Total NGN ${roundMoney(cycle.bimonthlyTotal).toFixed(2)}.`,
    amount: roundMoney(cycle.bimonthlyTotal),
    currencyCode: 'NGN',
    companyCode: 'DLE',
    paymentSiteCode: 'DLE',
    department: 'HUMAN RESOURCES',
    location: 'Head Office',
    costCentre: 'HUMAN RESOURCES',
    priority: 'Normal',
    requesterCode: origin.requesterCode,
    requesterName: origin.requesterName,
    requesterJobTitle: origin.requesterJobTitle,
    requestCategory: 'Expense (No PO)',
    expenseNature: 'Telecom / Internet',
    invoiceNumber: cycle.cycleCode,
    invoiceDate: nowIso().slice(0, 10),
    submit: true,
    actor: origin.requesterName,
    fixedApprovalStages: [...TELEPHONE_EXPENSE_APPROVAL_STAGES],
    lockApprovalChain: true,
    sourceModule: 'telephone-allowance',
    telephoneCycleId: cycle.id,
    telephoneCycleCode: cycle.cycleCode,
    openingHistory: [
      {
        actionType: 'Submitted',
        stage: 'Requester',
        actorCode: origin.requesterCode,
        actorName: origin.requesterName,
        comment: 'Submitted the telephone allowance schedule for HR Manager approval.',
        createdAt: origin.submittedAt,
      },
      {
        actionType: 'Approved',
        stage: 'HR Manager',
        actorCode: origin.hrActorCode || undefined,
        actorName: origin.hrActorName,
        comment: compact(origin.hrComment) || 'HR Manager approved the schedule. Awaiting the Finance Manager.',
        createdAt: origin.hrApprovedAt,
      },
    ],
    attachmentUploads: [
      {
        fileName,
        mimeType: 'application/pdf',
        contentBase64: pdf.toString('base64'),
      },
      {
        fileName: telephoneAllowanceScheduleWorkbookName(cycle.cycleCode),
        mimeType: telephoneAllowanceScheduleWorkbookMime,
        contentBase64: buildTelephoneAllowanceScheduleWorkbook(cycle, origin.hrActorName).toString('base64'),
      },
    ],
  });
  const requestId = created.request?.requestId || '';
  const requestNumber = created.request?.requestNumber || '';
  linked = requestId
    ? { requestId, requestNumber }
    : await findTelephoneAllowancePaymentRequest(cycle.id);
  if (!linked?.requestId) {
    throw new Error('The expense payment was not created.');
  }
  return linked;
};

export const approveHr = async (
  cycleId: string,
  rowVersion: number,
  actor: TelephoneActor,
  comment: string | null | undefined,
  canApproveOwn: boolean,
  requesterCode?: string | null,
): Promise<TelephoneCycle> => {
  const mode = await resolveMode();
  let cycle = await loadCycle(mode, cycleId);
  if (!cycle) throw new Error('Cycle not found.');
  assertRowVersion(cycle, rowVersion);
  assertCanApproveOwn(cycle, actor, canApproveOwn);
  assertTransition(cycle.status, 'EXPENSE_PAYMENT');
  const origin = await resolveTelephoneExpenseOrigin(cycle, {
    actorName: actor,
    actorCode: requesterCode,
    comment,
    approvedAt: nowIso(),
  });
  const linked = await raiseTelephoneExpensePayment(cycle, origin);

  cycle = bumpRowVersion(pushApproval({
    ...cycle,
    status: 'EXPENSE_PAYMENT',
    currentOwnerRole: ownerRoleForStatus('EXPENSE_PAYMENT'),
    locked: true,
    expensePaymentRequestId: linked.requestId,
    expensePaymentRequestNumber: linked.requestNumber || null,
  }, 'HR', 'APPROVE', actor, 'HR Manager', comment));
  cycle = await saveCycle(mode, cycle);
  await appendAudit(mode, {
    cycleId: cycle.id,
    user: actor,
    role: 'HR Manager',
    action: 'APPROVE_HR',
    newValue: `${cycle.status}:${linked.requestNumber || linked.requestId}`,
    reason: comment || null,
    workflowStage: cycle.status,
  });
  await notifyHandoff({
    actor,
    title: `HR approved — ${cycle.cycleCode} is an expense payment`,
    body: `${cycle.cycleCode} is expense payment ${linked.requestNumber || linked.requestId}. Finance Manager, CFO, and MD approve it in Finance. After the MD approves, it follows the normal expense payment process.`,
    href: `/finance/approvals/request/${encodeURIComponent(linked.requestId)}`,
    roles: ['Finance Manager', 'Finance Controller'],
    severity: 'success',
  });
  return cycle;
};

/** Point an existing telephone expense payment at the real requester and write requester → HR Manager history. */
export const correctTelephoneExpensePaymentOrigin = async (
  cycleId: string,
  requesterCode: string,
) => {
  const mode = await resolveMode();
  const cycle = await loadCycle(mode, cycleId);
  if (!cycle) throw new Error('Cycle not found.');
  if (!cycle.expensePaymentRequestId) throw new Error('This cycle is not linked to an expense payment.');

  const origin = await resolveTelephoneExpenseOrigin(cycle, {}, requesterCode);
  const payableCount = cycle.employees.filter((line) => line.changeBadge !== 'REMOVED' && line.bimonthlyTotal > 0).length;
  const narrative = telephoneExpenseNarrative(cycle, origin, payableCount);
  const pdf = buildTelephoneAllowanceSchedulePdf(cycle, origin.hrActorName);
  const {
    getPaymentRequestById,
    savePaymentAttachmentFile,
  } = await import('@/lib/finance-intelligence/payment-requests-service');
  const request = await getPaymentRequestById(cycle.expensePaymentRequestId);
  if (!request) throw new Error('Expense payment not found.');

  const attachments = await Promise.all((request.attachments || []).map(async (attachment) => {
    const isSchedule = /\.pdf$/i.test(attachment.fileName) || /\.pdf$/i.test(attachment.originalName);
    if (!isSchedule) return attachment;
    await savePaymentAttachmentFile(request.requestId, attachment.fileName, pdf);
    return {
      ...attachment,
      size: pdf.length,
      uploadedBy: origin.requesterName,
    };
  }));

  const pool = await getDleEnterpriseDbPool();
  if (!pool) throw new Error('Finance database is unavailable.');
  await pool.request()
    .input('RequestId', sql.NVarChar(60), request.requestId)
    .input('RequesterCode', sql.NVarChar(60), origin.requesterCode)
    .input('RequesterName', sql.NVarChar(200), origin.requesterName)
    .input('RequesterJobTitle', sql.NVarChar(150), origin.requesterJobTitle)
    .input('BusinessJustification', sql.NVarChar(sql.MAX), narrative)
    .input('Description', sql.NVarChar(sql.MAX), `Bimonthly telephone allowance ${cycle.cycleCode}. ${payableCount} employees. Total NGN ${roundMoney(cycle.bimonthlyTotal).toFixed(2)}. Submitted by ${origin.requesterName} and approved by ${origin.hrActorName}. Awaiting the Finance Manager.`)
    .input('AttachmentsJson', sql.NVarChar(sql.MAX), JSON.stringify(attachments))
    .query(`
UPDATE [finance].[PaymentRequests]
SET [RequesterCode] = @RequesterCode,
    [RequesterName] = @RequesterName,
    [RequesterJobTitle] = @RequesterJobTitle,
    [BusinessJustification] = @BusinessJustification,
    [Description] = @Description,
    [AttachmentsJson] = @AttachmentsJson,
    [UpdatedAt] = SYSUTCDATETIME()
WHERE [RequestId] = @RequestId
`);

  const submitActionId = `PRA-${request.requestId}-submit`.slice(0, 60);
  const hrActionId = `PRA-${request.requestId}-hr`.slice(0, 60);
  await pool.request()
    .input('RequestId', sql.NVarChar(60), request.requestId)
    .input('SubmitActionId', sql.NVarChar(60), submitActionId)
    .input('HrActionId', sql.NVarChar(60), hrActionId)
    .query(`
DELETE FROM [finance].[PaymentRequestActions]
WHERE [RequestId] = @RequestId
  AND (
    [ActionId] IN (@SubmitActionId, @HrActionId)
    OR (
      [ActionType] = N'Submitted'
      AND [Stage] = N'Finance Manager'
      AND ([ActorName] = N'System' OR [ActorCode] = N'HR' OR [ActorCode] IS NULL OR [ActorName] = N'')
    )
  )
`);

  await pool.request()
    .input('ActionId', sql.NVarChar(60), submitActionId)
    .input('RequestId', sql.NVarChar(60), request.requestId)
    .input('ActorCode', sql.NVarChar(60), origin.requesterCode)
    .input('ActorName', sql.NVarChar(200), origin.requesterName)
    .input('CreatedAt', sql.DateTime2, new Date(origin.submittedAt))
    .query(`
INSERT INTO [finance].[PaymentRequestActions]
  ([ActionId], [RequestId], [ActionType], [Stage], [ActorCode], [ActorName], [Comment], [CreatedAt])
VALUES
  (@ActionId, @RequestId, N'Submitted', N'Requester', @ActorCode, @ActorName,
   N'Submitted the telephone allowance schedule for HR Manager approval.', @CreatedAt)
`);
  await pool.request()
    .input('ActionId', sql.NVarChar(60), hrActionId)
    .input('RequestId', sql.NVarChar(60), request.requestId)
    .input('ActorCode', sql.NVarChar(60), origin.hrActorCode)
    .input('ActorName', sql.NVarChar(200), origin.hrActorName)
    .input('Comment', sql.NVarChar(sql.MAX), compact(origin.hrComment) || 'HR Manager approved the schedule. Awaiting the Finance Manager.')
    .input('CreatedAt', sql.DateTime2, new Date(origin.hrApprovedAt))
    .query(`
INSERT INTO [finance].[PaymentRequestActions]
  ([ActionId], [RequestId], [ActionType], [Stage], [ActorCode], [ActorName], [Comment], [CreatedAt])
VALUES
  (@ActionId, @RequestId, N'Approved', N'HR Manager', @ActorCode, @ActorName, @Comment, @CreatedAt)
`);

  return {
    cycleCode: cycle.cycleCode,
    requestId: request.requestId,
    requestNumber: request.requestNumber,
    requesterCode: origin.requesterCode,
    requesterName: origin.requesterName,
    hrActorName: origin.hrActorName,
    hrActorCode: origin.hrActorCode,
    currentStage: request.currentStage,
  };
};

/** Add the Excel employee payment list to an expense payment that already has the PDF. */
export const attachTelephoneExpensePaymentWorkbook = async (cycleId: string) => {
  const mode = await resolveMode();
  const cycle = await loadCycle(mode, cycleId);
  if (!cycle) throw new Error('Cycle not found.');
  if (!cycle.expensePaymentRequestId) throw new Error('This cycle is not linked to an expense payment.');

  const origin = await resolveTelephoneExpenseOrigin(cycle, {});
  const workbook = buildTelephoneAllowanceScheduleWorkbook(cycle, origin.hrActorName);
  const originalName = telephoneAllowanceScheduleWorkbookName(cycle.cycleCode);
  const {
    getPaymentRequestById,
    savePaymentAttachmentFile,
    appendPaymentRequestAttachments,
  } = await import('@/lib/finance-intelligence/payment-requests-service');
  const request = await getPaymentRequestById(cycle.expensePaymentRequestId);
  if (!request) throw new Error('Expense payment not found.');

  const existing = (request.attachments || []).find((attachment) =>
    /employee-payment-list\.xls/i.test(attachment.originalName || '')
    || /employee-payment-list\.xls/i.test(attachment.fileName || ''));
  let attachments = request.attachments || [];
  if (existing) {
    await savePaymentAttachmentFile(request.requestId, existing.fileName, workbook);
    attachments = attachments.map((attachment) => attachment.id === existing.id
      ? {
        ...attachment,
        originalName,
        mimeType: telephoneAllowanceScheduleWorkbookMime,
        size: workbook.length,
        uploadedBy: origin.requesterName,
      }
      : attachment);
  } else {
    const id = `att-${cycle.cycleCode}-xls`.replace(/[^a-zA-Z0-9-]/g, '').slice(0, 40);
    const fileName = `${id}-${originalName}`.slice(0, 120);
    await savePaymentAttachmentFile(request.requestId, fileName, workbook);
    const added = {
      id,
      fileName,
      originalName,
      mimeType: telephoneAllowanceScheduleWorkbookMime,
      size: workbook.length,
      uploadedAt: nowIso(),
      uploadedBy: origin.requesterName,
      kind: 'supporting' as const,
    };
    attachments = await appendPaymentRequestAttachments(request.requestId, [added]);
  }

  const pool = await getDleEnterpriseDbPool();
  if (!pool) throw new Error('Finance database is unavailable.');
  await pool.request()
    .input('RequestId', sql.NVarChar(60), request.requestId)
    .input('AttachmentsJson', sql.NVarChar(sql.MAX), JSON.stringify(attachments))
    .query(`
UPDATE [finance].[PaymentRequests]
SET [AttachmentsJson] = @AttachmentsJson,
    [BusinessJustification] = REPLACE(
      [BusinessJustification],
      N'The attached PDF is the employee payment list.',
      N'The attached PDF and Excel file are the employee payment list.'
    ),
    [UpdatedAt] = SYSUTCDATETIME()
WHERE [RequestId] = @RequestId
`);

  return {
    cycleCode: cycle.cycleCode,
    requestId: request.requestId,
    requestNumber: request.requestNumber,
    fileName: originalName,
    size: workbook.length,
    attachmentCount: attachments.length,
  };
};

/** Move a schedule that already passed HR on the old path into Finance at the Finance Manager. */
export const handoffInFlightCycleToExpensePayment = async (
  cycleId: string,
  actor: TelephoneActor,
  requesterCode?: string | null,
  comment?: string | null,
): Promise<TelephoneCycle> => {
  const mode = await resolveMode();
  let cycle = await loadCycle(mode, cycleId);
  if (!cycle) throw new Error('Cycle not found.');
  if (cycle.status === 'EXPENSE_PAYMENT' && cycle.expensePaymentRequestId) return cycle;
  if (cycle.status !== 'PENDING_MD_APPROVAL' && cycle.status !== 'PENDING_CFO_AUTHORIZATION') {
    throw new Error(`Only a schedule already past HR can be moved this way (current: ${cycle.status}).`);
  }
  assertTransition(cycle.status, 'EXPENSE_PAYMENT');

  const note = comment
    || 'Moved from the telephone approval path. Finance approval continues with the Finance Manager, then the CFO, then the MD.';
  const origin = await resolveTelephoneExpenseOrigin(cycle, {
    actorName: actor === 'System' ? null : actor,
    actorCode: requesterCode && !/^hr$/i.test(requesterCode) ? requesterCode : null,
    comment: note,
  }, null);
  const linked = await raiseTelephoneExpensePayment(cycle, origin);
  const previous = cycle.status;
  cycle = bumpRowVersion({
    ...cycle,
    status: 'EXPENSE_PAYMENT',
    currentOwnerRole: ownerRoleForStatus('EXPENSE_PAYMENT'),
    locked: true,
    expensePaymentRequestId: linked.requestId,
    expensePaymentRequestNumber: linked.requestNumber || null,
  });
  cycle = await saveCycle(mode, cycle);
  await appendAudit(mode, {
    cycleId: cycle.id,
    user: actor,
    role: 'Finance',
    action: 'HANDOFF_EXPENSE_PAYMENT',
    previousValue: previous,
    newValue: `${cycle.status}:${linked.requestNumber || linked.requestId}`,
    reason: note,
    workflowStage: cycle.status,
  });
  await notifyHandoff({
    actor,
    title: `${cycle.cycleCode} is now an expense payment`,
    body: `${cycle.cycleCode} is expense payment ${linked.requestNumber || linked.requestId}, waiting for the Finance Manager. After that it goes to the CFO and the MD, then follows the normal expense payment process.`,
    href: `/finance/approvals/request/${encodeURIComponent(linked.requestId)}`,
    roles: ['Finance Manager', 'Finance Controller'],
    severity: 'success',
  });
  return cycle;
};

export const approveMd = async (
  cycleId: string,
  rowVersion: number,
  actor: TelephoneActor,
  comment: string | null | undefined,
  canApproveOwn: boolean,
): Promise<TelephoneCycle> => {
  const mode = await resolveMode();
  let cycle = await loadCycle(mode, cycleId);
  if (!cycle) throw new Error('Cycle not found.');
  assertRowVersion(cycle, rowVersion);
  assertCanApproveOwn(cycle, actor, canApproveOwn);
  assertTransition(cycle.status, 'PENDING_CFO_AUTHORIZATION');

  cycle = bumpRowVersion(pushApproval({
    ...cycle,
    status: 'PENDING_CFO_AUTHORIZATION',
    currentOwnerRole: ownerRoleForStatus('PENDING_CFO_AUTHORIZATION'),
  }, 'MD', 'APPROVE', actor, 'MD', comment));
  cycle = await saveCycle(mode, cycle);
  await appendAudit(mode, {
    cycleId: cycle.id,
    user: actor,
    role: 'MD',
    action: 'APPROVE_MD',
    newValue: cycle.status,
    reason: comment || null,
    workflowStage: cycle.status,
  });
  await notifyHandoff({
    actor,
    title: `MD approved — ${cycle.cycleCode}`,
    body: `Awaiting CFO authorization for payment.`,
    href: approvalHref(cycle.id),
    roles: ['CFO'],
    severity: 'success',
  });
  return cycle;
};

export const authorizeCfo = async (
  cycleId: string,
  rowVersion: number,
  actor: TelephoneActor,
  comment: string | null | undefined,
  canApproveOwn: boolean,
): Promise<TelephoneCycle> => {
  const mode = await resolveMode();
  let cycle = await loadCycle(mode, cycleId);
  if (!cycle) throw new Error('Cycle not found.');
  assertRowVersion(cycle, rowVersion);
  assertCanApproveOwn(cycle, actor, canApproveOwn);
  assertTransition(cycle.status, 'AUTHORIZED_FOR_PAYMENT');

  cycle = bumpRowVersion(pushApproval({
    ...cycle,
    status: 'AUTHORIZED_FOR_PAYMENT',
    currentOwnerRole: ownerRoleForStatus('AUTHORIZED_FOR_PAYMENT'),
  }, 'CFO', 'AUTHORIZE', actor, 'CFO', comment));
  cycle = await saveCycle(mode, cycle);
  await appendAudit(mode, {
    cycleId: cycle.id,
    user: actor,
    role: 'CFO',
    action: 'AUTHORIZE_CFO',
    newValue: cycle.status,
    reason: comment || null,
    workflowStage: cycle.status,
  });
  await notifyHandoff({
    actor,
    title: `Authorized for payment — ${cycle.cycleCode}`,
    body: `CFO authorized ${cycle.cycleCode}. Treasury can generate the payment schedule.`,
    href: paymentHref(cycle.id),
    roles: ['Treasury', 'Treasury Officer', 'Finance'],
    severity: 'success',
  });
  return cycle;
};

export const returnForCorrection = async (
  cycleId: string,
  rowVersion: number,
  actor: TelephoneActor,
  reason: string,
  canApproveOwn = true,
): Promise<TelephoneCycle> => {
  const mode = await resolveMode();
  let cycle = await loadCycle(mode, cycleId);
  if (!cycle) throw new Error('Cycle not found.');
  assertRowVersion(cycle, rowVersion);
  assertCanApproveOwn(cycle, actor, canApproveOwn);
  if (!compact(reason)) throw new Error('A return reason is required.');
  assertTransition(cycle.status, 'RETURNED_FOR_CORRECTION');

  const stage: CycleApproval['stage'] =
    cycle.status === 'PENDING_HR_APPROVAL' ? 'HR' : cycle.status === 'PENDING_MD_APPROVAL' ? 'MD' : 'CFO';

  cycle = bumpRowVersion(pushApproval({
    ...cycle,
    status: 'RETURNED_FOR_CORRECTION',
    currentOwnerRole: ownerRoleForStatus('RETURNED_FOR_CORRECTION'),
    locked: false,
  }, stage, 'RETURN', actor, stage, null, reason));
  cycle = await saveCycle(mode, cycle);
  await appendAudit(mode, {
    cycleId: cycle.id,
    user: actor,
    role: stage,
    action: 'RETURN_FOR_CORRECTION',
    newValue: cycle.status,
    reason,
    workflowStage: cycle.status,
  });
  await notifyHandoff({
    actor,
    title: `Returned for correction — ${cycle.cycleCode}`,
    body: reason,
    href: manageHref(cycle.id),
    roles: ['Super Administrator'],
    preparedBy: cycle.preparedBy,
    severity: 'warning',
  });
  return cycle;
};

/* ───────────────────────── Payments / exceptions / audits ───────────────────────── */

export const generatePaymentSchedule = async (
  cycleId: string,
  actor: TelephoneActor,
): Promise<TelephonePayment> => {
  const mode = await resolveMode();
  let cycle = await loadCycle(mode, cycleId);
  if (!cycle) throw new Error('Cycle not found.');
  if (cycle.status === 'EXPENSE_PAYMENT') {
    throw new Error('This schedule is an expense payment. Finance pays it after the MD approves, the same way as other expense payments.');
  }
  if (!['AUTHORIZED_FOR_PAYMENT', 'PAYMENT_PROCESSING', 'PARTIALLY_PAID'].includes(cycle.status)) {
    throw new Error(`Payment schedule can only be generated after CFO authorization (current: ${cycle.status}).`);
  }

  const existing = await loadPaymentsForCycle(mode, cycle.id);
  if (existing[0] && existing[0].status !== 'Failed') return existing[0];

  const items: PaymentItem[] = cycle.employees
    .filter((e) => e.changeBadge !== 'REMOVED' && e.bimonthlyTotal > 0)
    .map((e) => ({
      id: newId(),
      employeeCode: e.employeeCode,
      employeeName: e.employeeName,
      amount: roundMoney(e.bimonthlyTotal),
      accountNoMasked: maskAccount(e.accountNo),
      accountNoFull: e.accountNo || null,
      bankName: compact(e.bankName) || '',
      sortCode: compact(e.sortCode) || '',
      status: 'Authorized' as const,
      failureReason: null,
    }));

  const payment: TelephonePayment = {
    id: newId(),
    cycleId: cycle.id,
    cycleCode: cycle.cycleCode,
    status: 'Authorized',
    authorizedAmount: roundMoney(items.reduce((s, i) => s + i.amount, 0)),
    paidAmount: 0,
    beneficiaryCount: items.length,
    paymentDate: null,
    paymentReference: null,
    bankReference: null,
    batchReference: null,
    remarks: null,
    items,
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };

  if (cycle.status === 'AUTHORIZED_FOR_PAYMENT') {
    assertTransition(cycle.status, 'PAYMENT_PROCESSING');
    cycle = bumpRowVersion({
      ...cycle,
      status: 'PAYMENT_PROCESSING',
      currentOwnerRole: ownerRoleForStatus('PAYMENT_PROCESSING'),
    });
    cycle = await saveCycle(mode, cycle);
  }

  if (mode.kind === 'json') {
    const store = await readJsonStore();
    store.payments.unshift(payment);
    await writeJsonStore(store);
  } else {
    await persistPaymentSql(mode.pool, payment);
  }

  await appendAudit(mode, {
    cycleId: cycle.id,
    user: actor,
    role: 'Treasury',
    action: 'GENERATE_PAYMENT_SCHEDULE',
    newValue: payment.id,
    workflowStage: cycle.status,
  });
  return payment;
};

export const recordPayment = async (
  cycleId: string,
  input: RecordPaymentInput,
  actor: TelephoneActor,
): Promise<{ cycle: TelephoneCycle; payment: TelephonePayment }> => {
  const mode = await resolveMode();
  let cycle = await loadCycle(mode, cycleId);
  if (!cycle) throw new Error('Cycle not found.');

  let payment = (await loadPaymentsForCycle(mode, cycle.id))[0];
  if (!payment) {
    payment = await generatePaymentSchedule(cycleId, actor);
    cycle = (await loadCycle(mode, cycleId))!;
  }

  const failedMap = new Map((input.failedItems || []).map((f) => [upperCode(f.employeeCode), compact(f.failureReason)]));
  const paidSet = input.paidEmployeeCodes?.length
    ? new Set(input.paidEmployeeCodes.map(upperCode))
    : new Set(payment.items.filter((i) => !failedMap.has(upperCode(i.employeeCode))).map((i) => upperCode(i.employeeCode)));

  const items = payment.items.map((item) => {
    const code = upperCode(item.employeeCode);
    if (failedMap.has(code)) {
      return { ...item, status: 'Failed' as const, failureReason: failedMap.get(code) || 'Payment failed' };
    }
    if (paidSet.has(code)) {
      return { ...item, status: 'Paid' as const, failureReason: null };
    }
    return item.status === 'Paid' ? item : { ...item, status: 'Processing' as const };
  });

  const paidAmount = roundMoney(items.filter((i) => i.status === 'Paid').reduce((s, i) => s + i.amount, 0));
  const anyFailed = items.some((i) => i.status === 'Failed');
  const allPaid = items.length > 0 && items.every((i) => i.status === 'Paid');
  const somePaid = items.some((i) => i.status === 'Paid');

  let paymentStatus: TelephonePayment['status'] = 'Processing';
  if (allPaid) paymentStatus = input.markCompleted ? 'Completed' : 'Paid';
  else if (somePaid) paymentStatus = 'Partially Paid';
  else if (anyFailed) paymentStatus = 'Failed';

  payment = {
    ...payment,
    status: paymentStatus,
    paidAmount,
    paymentDate: input.paymentDate ? compact(input.paymentDate).slice(0, 10) : payment.paymentDate || nowIso().slice(0, 10),
    paymentReference: input.paymentReference !== undefined ? input.paymentReference : payment.paymentReference,
    bankReference: input.bankReference !== undefined ? input.bankReference : payment.bankReference,
    batchReference: input.batchReference !== undefined ? input.batchReference : payment.batchReference,
    remarks: input.remarks !== undefined ? input.remarks : payment.remarks,
    items,
    updatedAt: nowIso(),
  };

  if (mode.kind === 'json') {
    const store = await readJsonStore();
    const idx = store.payments.findIndex((p) => p.id === payment.id);
    if (idx >= 0) store.payments[idx] = payment;
    else store.payments.unshift(payment);
    await writeJsonStore(store);
  } else {
    await persistPaymentSql(mode.pool, payment);
  }

  let nextStatus = cycle.status;
  if (allPaid) {
    if (cycle.status === 'AUTHORIZED_FOR_PAYMENT') {
      assertTransition(cycle.status, 'PAYMENT_PROCESSING');
      nextStatus = 'PAYMENT_PROCESSING';
    }
    if (nextStatus === 'PAYMENT_PROCESSING' || nextStatus === 'PARTIALLY_PAID') {
      assertTransition(nextStatus, 'PAID');
      nextStatus = 'PAID';
    }
    if (input.markCompleted && nextStatus === 'PAID') {
      assertTransition('PAID', 'COMPLETED');
      nextStatus = 'COMPLETED';
    }
  } else if (somePaid) {
    if (cycle.status === 'AUTHORIZED_FOR_PAYMENT') {
      assertTransition(cycle.status, 'PAYMENT_PROCESSING');
      nextStatus = 'PAYMENT_PROCESSING';
    }
    if (nextStatus === 'PAYMENT_PROCESSING') {
      assertTransition(nextStatus, 'PARTIALLY_PAID');
      nextStatus = 'PARTIALLY_PAID';
    }
  } else if (cycle.status === 'AUTHORIZED_FOR_PAYMENT') {
    assertTransition(cycle.status, 'PAYMENT_PROCESSING');
    nextStatus = 'PAYMENT_PROCESSING';
  }

  if (nextStatus !== cycle.status) {
    cycle = bumpRowVersion({
      ...cycle,
      status: nextStatus,
      currentOwnerRole: ownerRoleForStatus(nextStatus),
    });
    cycle = await saveCycle(mode, cycle);
  }

  await appendAudit(mode, {
    cycleId: cycle.id,
    user: actor,
    role: 'Treasury',
    action: 'RECORD_PAYMENT',
    newValue: JSON.stringify({ paymentStatus, paidAmount }),
    workflowStage: cycle.status,
  });
  return { cycle, payment };
};

export const listExceptions = async (cycleId?: string): Promise<TelephoneException[]> => {
  const mode = await resolveMode();
  if (mode.kind === 'json') {
    const store = await readJsonStore();
    const rows = cycleId ? store.exceptions.filter((e) => e.cycleId === cycleId) : store.exceptions;
    return [...rows].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  if (cycleId) {
    const rs = await mode.pool.request()
      .input('CycleId', sql.NVarChar(120), cycleId)
      .query(`SELECT * FROM [hris].[TelephoneAllowanceException] WHERE [CycleId] = @CycleId ORDER BY [CreatedAt] DESC`);
    return (rs.recordset || []).map(mapExceptionRow);
  }
  const rs = await mode.pool.request().query(`SELECT TOP 500 * FROM [hris].[TelephoneAllowanceException] ORDER BY [CreatedAt] DESC`);
  return (rs.recordset || []).map(mapExceptionRow);
};

export const resolveException = async (
  exceptionId: string,
  resolution: string,
  actor: TelephoneActor,
): Promise<TelephoneException> => {
  const mode = await resolveMode();
  if (!compact(resolution)) throw new Error('Resolution is required.');

  let existing: TelephoneException | null = null;
  if (mode.kind === 'json') {
    const store = await readJsonStore();
    existing = store.exceptions.find((e) => e.id === exceptionId) || null;
    if (!existing) throw new Error('Exception not found.');
    existing = {
      ...existing,
      status: 'Resolved',
      resolution,
      resolvedAt: nowIso(),
    };
    const idx = store.exceptions.findIndex((e) => e.id === exceptionId);
    store.exceptions[idx] = existing;
    await writeJsonStore(store);
  } else {
    const rs = await mode.pool.request()
      .input('Id', sql.NVarChar(120), exceptionId)
      .query(`SELECT TOP 1 * FROM [hris].[TelephoneAllowanceException] WHERE [Id] = @Id`);
    if (!rs.recordset?.[0]) throw new Error('Exception not found.');
    existing = {
      ...mapExceptionRow(rs.recordset[0]),
      status: 'Resolved',
      resolution,
      resolvedAt: nowIso(),
    };
    await persistExceptionSql(mode.pool, existing);
  }

  await appendAudit(mode, {
    cycleId: existing.cycleId,
    employeeCode: existing.employeeCode,
    user: actor,
    role: 'Operations',
    action: 'RESOLVE_EXCEPTION',
    newValue: resolution,
    workflowStage: existing.type,
  });
  return existing;
};

const APPROVAL_REMINDER_STATUSES = new Set<TelephoneAllowanceStatus>([
  'PENDING_HR_APPROVAL',
  'PENDING_MD_APPROVAL',
  'PENDING_CFO_AUTHORIZATION',
]);
const APPROVAL_REMINDER_COOLDOWN_MS = 15 * 60 * 1000;

const reminderRolesForStatus = (status: TelephoneAllowanceStatus) => {
  if (status === 'PENDING_HR_APPROVAL') return ['HR Manager', 'HR Approver'];
  if (status === 'PENDING_MD_APPROVAL') return ['MD', 'CEO', 'Executive'];
  if (status === 'PENDING_CFO_AUTHORIZATION') return ['CFO'];
  return [];
};

/** Notify the current approval owner again. The schedule status does not change. */
export const remindTelephoneAllowanceApproval = async (cycleId: string, actor: TelephoneActor) => {
  const mode = await resolveMode();
  const cycle = await loadCycle(mode, cycleId);
  if (!cycle) throw new Error('Cycle not found.');
  if (!APPROVAL_REMINDER_STATUSES.has(cycle.status)) {
    throw new Error('Reminders can only be sent while the schedule is awaiting HR, MD, or CFO approval.');
  }
  const audits = await listAudits(cycle.id);
  const last = audits.find((item) => item.action === 'REMIND_APPROVAL');
  if (last?.createdAt) {
    const elapsed = Date.now() - Date.parse(last.createdAt);
    if (Number.isFinite(elapsed) && elapsed >= 0 && elapsed < APPROVAL_REMINDER_COOLDOWN_MS) {
      const mins = Math.max(1, Math.ceil((APPROVAL_REMINDER_COOLDOWN_MS - elapsed) / 60_000));
      throw new Error(`A reminder was sent recently. Please wait about ${mins} minute${mins === 1 ? '' : 's'} before sending again.`);
    }
  }
  const stage = ownerRoleForStatus(cycle.status);
  await notifyHandoff({
    actor,
    title: `Reminder: ${cycle.cycleCode} is awaiting ${stage}`,
    body: `${actor} sent a reminder. ${cycle.pairLabel} ${cycle.year} telephone allowance (${cycle.cycleCode}) is still waiting for ${stage}.`,
    href: approvalHref(cycle.id),
    roles: reminderRolesForStatus(cycle.status),
    recipientEmployeeCode: cycle.status === 'PENDING_HR_APPROVAL' ? 'P0468' : undefined,
    severity: 'warning',
  });
  await appendAudit(mode, {
    cycleId: cycle.id,
    user: actor,
    role: 'Reminder',
    action: 'REMIND_APPROVAL',
    newValue: cycle.status,
    workflowStage: cycle.status,
    reason: `Reminder sent to ${stage}.`,
  });
  return { cycle, stage };
};

export const listAudits = async (cycleId?: string): Promise<TelephoneAudit[]> => {
  const mode = await resolveMode();
  if (mode.kind === 'json') {
    const store = await readJsonStore();
    const rows = cycleId ? store.audits.filter((a) => a.cycleId === cycleId) : store.audits;
    return [...rows].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  if (cycleId) {
    const rs = await mode.pool.request()
      .input('CycleId', sql.NVarChar(120), cycleId)
      .query(`SELECT * FROM [hris].[TelephoneAllowanceAudit] WHERE [CycleId] = @CycleId ORDER BY [CreatedAt] DESC`);
    return (rs.recordset || []).map(mapAuditRow);
  }
  const rs = await mode.pool.request().query(`SELECT TOP 1000 * FROM [hris].[TelephoneAllowanceAudit] ORDER BY [CreatedAt] DESC`);
  return (rs.recordset || []).map(mapAuditRow);
};

export const buildDashboardPayload = async (
  actor: TelephoneActor,
  capabilities: TelephoneAllowanceCapabilities,
) => {
  const cycles = await listCycles();
  const current = await getCurrentCycle();
  const exceptions = await listExceptions(current?.id);
  const openExceptions = exceptions.filter((e) => e.status !== 'Resolved');
  const pendingMine: Array<{ cycleId: string; cycleCode: string; status: TelephoneAllowanceStatus; href: string }> = [];

  for (const cycle of cycles) {
    if (capabilities.canPrepare && ['DRAFT', 'RETURNED_TO_IT', 'RETURNED_FOR_CORRECTION', 'IT_VALIDATION'].includes(cycle.status)) {
      pendingMine.push({ cycleId: cycle.id, cycleCode: cycle.cycleCode, status: cycle.status, href: manageHref(cycle.id) });
    }
    if (capabilities.canHrReview && cycle.status === 'PENDING_HR_REVIEW') {
      pendingMine.push({ cycleId: cycle.id, cycleCode: cycle.cycleCode, status: cycle.status, href: manageHref(cycle.id) });
    }
    if (capabilities.canHrApprove && cycle.status === 'PENDING_HR_APPROVAL') {
      pendingMine.push({ cycleId: cycle.id, cycleCode: cycle.cycleCode, status: cycle.status, href: approvalHref(cycle.id) });
    }
    if (capabilities.canMdApprove && cycle.status === 'PENDING_MD_APPROVAL') {
      pendingMine.push({ cycleId: cycle.id, cycleCode: cycle.cycleCode, status: cycle.status, href: approvalHref(cycle.id) });
    }
    if (capabilities.canCfoAuthorize && cycle.status === 'PENDING_CFO_AUTHORIZATION') {
      pendingMine.push({ cycleId: cycle.id, cycleCode: cycle.cycleCode, status: cycle.status, href: approvalHref(cycle.id) });
    }
    if (capabilities.canTreasury && ['AUTHORIZED_FOR_PAYMENT', 'PAYMENT_PROCESSING', 'PARTIALLY_PAID'].includes(cycle.status)) {
      pendingMine.push({ cycleId: cycle.id, cycleCode: cycle.cycleCode, status: cycle.status, href: paymentHref(cycle.id) });
    }
  }

  return {
    generatedAt: nowIso(),
    actor,
    capabilities,
    currentCycle: current,
    kpis: {
      activeCycles: cycles.filter((c) => !['PAID', 'COMPLETED'].includes(c.status)).length,
      currentBeneficiaries: current?.beneficiaryCount || 0,
      currentBimonthlyTotal: current?.bimonthlyTotal || 0,
      openExceptions: openExceptions.length,
      awaitingApproval: cycles.filter((c) =>
        ['PENDING_HR_APPROVAL', 'PENDING_MD_APPROVAL', 'PENDING_CFO_AUTHORIZATION'].includes(c.status)).length,
      authorizedForPayment: cycles.filter((c) => c.status === 'AUTHORIZED_FOR_PAYMENT').length,
    },
    pendingActions: pendingMine,
    recentCycles: cycles.slice(0, 8),
    openExceptions: openExceptions.slice(0, 20),
  };
};

export const buildApprovalsPayload = async (
  actor: TelephoneActor,
  capabilities: TelephoneAllowanceCapabilities,
) => {
  const cycles = await listCycles();
  const isPendingMine = (status: TelephoneAllowanceStatus) =>
    (capabilities.canHrApprove && status === 'PENDING_HR_APPROVAL')
    || (capabilities.canMdApprove && status === 'PENDING_MD_APPROVAL')
    || (capabilities.canCfoAuthorize && status === 'PENDING_CFO_AUTHORIZATION');

  const pendingMyAction = cycles.filter((c) => isPendingMine(c.status));
  const inProgress = cycles.filter((c) =>
    ['PENDING_HR_REVIEW', 'RETURNED_TO_IT', 'IT_VALIDATION', 'PENDING_HR_APPROVAL', 'EXPENSE_PAYMENT', 'PENDING_MD_APPROVAL', 'PENDING_CFO_AUTHORIZATION', 'RETURNED_FOR_CORRECTION'].includes(c.status)
    && !isPendingMine(c.status));
  const completed = cycles.filter((c) =>
    ['AUTHORIZED_FOR_PAYMENT', 'PAYMENT_PROCESSING', 'PARTIALLY_PAID', 'PAID', 'COMPLETED'].includes(c.status));

  return {
    generatedAt: nowIso(),
    actor,
    capabilities,
    pendingMyAction,
    inProgress,
    completed,
  };
};

const maskPayment = (payment: TelephonePayment, canSeeFullBank: boolean): TelephonePayment => ({
  ...payment,
  items: payment.items.map((item) => ({
    ...item,
    accountNoFull: canSeeFullBank ? item.accountNoFull : null,
    accountNoMasked: item.accountNoMasked || maskAccount(item.accountNoFull),
  })),
});

export const buildPaymentReportingPayload = async (capabilities: TelephoneAllowanceCapabilities) => {
  const cycles = await listCycles();
  const mode = await resolveMode();
  const paymentsRaw = mode.kind === 'json'
    ? (await readJsonStore()).payments
    : (await mode.pool.request().query(`SELECT TOP 200 * FROM [hris].[TelephoneAllowancePayment] ORDER BY [UpdatedAt] DESC`)).recordset.map(mapPaymentRow);

  const payments = paymentsRaw.map((p) => maskPayment(p, capabilities.canSeeFullBank));
  const exceptions = await listExceptions();
  const audits = await listAudits();
  const treasuryReady = cycles.filter((c) =>
    ['AUTHORIZED_FOR_PAYMENT', 'PAYMENT_PROCESSING', 'PARTIALLY_PAID'].includes(c.status));

  return {
    generatedAt: nowIso(),
    capabilities,
    treasuryReady,
    payments,
    exceptions,
    audits: audits.slice(0, 200),
    reports: {
      paidYtd: payments.filter((p) => p.status === 'Paid' || p.status === 'Completed')
        .reduce((s, p) => s + p.paidAmount, 0),
      authorizedOutstanding: treasuryReady.reduce((s, c) => s + c.bimonthlyTotal, 0),
      failedItems: payments.flatMap((p) => p.items.filter((i) => i.status === 'Failed')).length,
    },
  };
};

const amountsFromImportRow = (
  row: HistoricalImportRow,
  mode: 'monthly' | 'bimonthly' | 'explicit',
) => {
  const month1Eligible = row.month1Eligible !== false;
  const month2Eligible = row.month2Eligible !== false;
  if (mode === 'explicit') {
    const month1Amount = month1Eligible ? roundMoney(Number(row.month1Amount || 0)) : 0;
    const month2Amount = month2Eligible ? roundMoney(Number(row.month2Amount || 0)) : 0;
    return {
      month1Eligible,
      month2Eligible,
      month1Amount,
      month2Amount,
      monthlyRate: month2Amount || month1Amount,
    };
  }
  if (mode === 'monthly') {
    const monthly = roundMoney(Number(row.monthlyAmount ?? row.amount ?? 0));
    return {
      month1Eligible,
      month2Eligible,
      month1Amount: month1Eligible ? monthly : 0,
      month2Amount: month2Eligible ? monthly : 0,
      monthlyRate: monthly,
    };
  }
  // bimonthly amount is the combined total; allocate across eligible months (never monthly×2).
  const bimonthly = roundMoney(Number(row.bimonthlyAmount ?? row.amount ?? 0));
  const eligibleCount = (month1Eligible ? 1 : 0) + (month2Eligible ? 1 : 0) || 1;
  const share = roundMoney(bimonthly / eligibleCount);
  let month1Amount = month1Eligible ? share : 0;
  let month2Amount = month2Eligible ? share : 0;
  const drift = roundMoney(bimonthly - (month1Amount + month2Amount));
  if (drift !== 0 && month2Eligible) month2Amount = roundMoney(month2Amount + drift);
  else if (drift !== 0 && month1Eligible) month1Amount = roundMoney(month1Amount + drift);
  return {
    month1Eligible,
    month2Eligible,
    month1Amount,
    month2Amount,
    monthlyRate: share,
  };
};

export const discardEmptyDraftCycle = async (
  cycleId: string,
  actor: TelephoneActor,
): Promise<{ discarded: true; cycleCode: string }> => {
  const mode = await resolveMode();
  const cycle = await loadCycle(mode, cycleId);
  if (!cycle) throw new Error('Cycle not found.');
  if (cycle.status !== 'DRAFT') throw new Error('Only DRAFT cycles can be discarded.');
  if (cycle.beneficiaryCount > 0 || cycle.employees.some((e) => e.bimonthlyTotal > 0)) {
    throw new Error('Only empty DRAFT cycles can be discarded. Import over them or clear employees first.');
  }

  if (mode.kind === 'json') {
    const store = await readJsonStore();
    store.cycles = store.cycles.filter((c) => c.id !== cycle.id);
    store.payments = store.payments.filter((p) => p.cycleId !== cycle.id);
    store.exceptions = store.exceptions.filter((e) => e.cycleId !== cycle.id);
    await writeJsonStore(store);
  } else {
    await mode.pool.request().input('CycleId', sql.NVarChar(120), cycle.id).query(`
DELETE FROM [hris].[TelephoneAllowancePayment] WHERE [CycleId] = @CycleId;
DELETE FROM [hris].[TelephoneAllowanceException] WHERE [CycleId] = @CycleId;
DELETE FROM [hris].[TelephoneAllowanceCycle] WHERE [Id] = @CycleId;
`);
  }

  await appendAudit(mode, {
    cycleId: cycle.id,
    user: actor,
    role: 'IT',
    action: 'DISCARD_EMPTY_DRAFT',
    previousValue: cycle.cycleCode,
    workflowStage: cycle.status,
  });
  return { discarded: true, cycleCode: cycle.cycleCode };
};

export const importHistoricalSchedule = async (
  rows: HistoricalImportRow[],
  mode: 'monthly' | 'bimonthly' | 'explicit',
  cycleMeta: HistoricalImportMeta,
  actor: TelephoneActor,
  opts?: {
    replaceEmptyDraft?: boolean;
    seedEntitlements?: boolean;
    createNextCycle?: boolean;
    recordAsPaid?: boolean;
    paymentReference?: string | null;
  },
): Promise<{ cycle: TelephoneCycle; nextCycle: TelephoneCycle | null; seededEntitlements: number }> => {
  if (!rows?.length) throw new Error('No import rows provided.');
  const pair = pairForCode(cycleMeta.pairCode);
  const year = Number(cycleMeta.year);
  if (!year) throw new Error('cycleMeta.year is required.');

  const existingCycles = await listCycles();
  const duplicate = existingCycles.find((c) => c.year === year && c.pairCode === pair.code);
  if (duplicate) {
    const emptyDraft = duplicate.status === 'DRAFT'
      && duplicate.beneficiaryCount === 0
      && !duplicate.employees.some((e) => e.bimonthlyTotal > 0);
    if (opts?.replaceEmptyDraft && emptyDraft) {
      await discardEmptyDraftCycle(duplicate.id, actor);
    } else {
      throw new Error(`A cycle already exists for ${year} ${pair.label} (${duplicate.cycleCode}).`);
    }
  }

  const directory = await directoryIndex();
  const employees: CycleEmployeeLine[] = [];
  for (const row of rows) {
    const code = upperCode(row.employeeCode);
    if (!code) continue;
    const dir = directory.get(code);
    const amounts = amountsFromImportRow(row, mode);
    if (!amounts.month1Eligible && !amounts.month2Eligible) continue;
    if (amounts.month1Amount + amounts.month2Amount <= 0) continue;
    employees.push(refreshLineBadge({
      id: newId(),
      employeeCode: dir?.employeeCode || compact(row.employeeCode) || code,
      employeeName: compact(row.employeeName) || dir?.employeeName || code,
      department: compact(row.department) || dir?.department || '',
      jobTitle: compact(row.jobTitle) || dir?.jobTitle || '',
      monthlyRate: amounts.monthlyRate,
      month1Eligible: amounts.month1Eligible,
      month1Amount: amounts.month1Amount,
      month2Eligible: amounts.month2Eligible,
      month2Amount: amounts.month2Amount,
      bimonthlyTotal: 0,
      changeBadge: 'UNCHANGED',
      status: 'Eligible',
      bankName: row.bankName ?? dir?.bankName ?? null,
      accountNo: row.accountNo ?? dir?.accountNo ?? null,
      sortCode: row.sortCode ?? dir?.sortCode ?? null,
      exceptionFlags: [],
    }));
  }

  const refreshedCycles = await listCycles();
  const samePairCount = refreshedCycles.filter((c) => c.year === year && c.pairCode === pair.code).length;
  const status = (cycleMeta.status || 'COMPLETED') as TelephoneAllowanceStatus;
  const now = nowIso();
  let cycle: TelephoneCycle = {
    id: newId(),
    cycleCode: compact(cycleMeta.cycleCode) || buildCycleCode(year, pair.code, samePairCount + 1),
    year,
    month1: pair.month1,
    month2: pair.month2,
    pairLabel: pair.label,
    pairCode: pair.code,
    status,
    currentOwnerRole: ownerRoleForStatus(status),
    preparedBy: cycleMeta.preparedBy || actor,
    hrReviewedBy: null,
    locked: true,
    rowVersion: 1,
    month1Total: 0,
    month2Total: 0,
    bimonthlyTotal: 0,
    beneficiaryCount: 0,
    originalBeneficiaryCount: null,
    originalBimonthlyTotal: null,
    employees,
    versions: [],
    changes: [],
    approvals: [],
    createdAt: now,
    updatedAt: now,
    createdBy: actor,
  };
  cycle = applyTotals(cycle);
  cycle.originalBeneficiaryCount = cycle.beneficiaryCount;
  cycle.originalBimonthlyTotal = cycle.bimonthlyTotal;
  cycle.versions = [snapshotVersion(cycle, 'Historical Import', actor, 1)];

  const storeMode = await resolveMode();
  cycle = await saveCycle(storeMode, cycle);
  await syncExceptionsForCycle(storeMode, cycle, actor);

  if (opts?.recordAsPaid !== false && (status === 'PAID' || status === 'COMPLETED')) {
    const items: PaymentItem[] = cycle.employees
      .filter((e) => e.changeBadge !== 'REMOVED' && e.bimonthlyTotal > 0)
      .map((e) => ({
        id: newId(),
        employeeCode: e.employeeCode,
        employeeName: e.employeeName,
        amount: roundMoney(e.bimonthlyTotal),
        accountNoMasked: maskAccount(e.accountNo),
        accountNoFull: e.accountNo || null,
        bankName: compact(e.bankName) || '',
        sortCode: compact(e.sortCode) || '',
        status: 'Paid' as const,
        failureReason: null,
      }));
    const payment: TelephonePayment = {
      id: newId(),
      cycleId: cycle.id,
      cycleCode: cycle.cycleCode,
      status: 'Completed',
      authorizedAmount: cycle.bimonthlyTotal,
      paidAmount: cycle.bimonthlyTotal,
      beneficiaryCount: items.length,
      paymentDate: `${year}-${String(pair.month1).padStart(2, '0')}-15`,
      paymentReference: opts?.paymentReference || `CALL CREDIT ${pair.code} ${year}`,
      bankReference: null,
      batchReference: `HISTORICAL-${pair.code}-${year}`,
      remarks: 'Imported from concluded Call Credit schedule.',
      items,
      createdAt: now,
      updatedAt: now,
    };
    if (storeMode.kind === 'json') {
      const store = await readJsonStore();
      store.payments.unshift(payment);
      await writeJsonStore(store);
    } else {
      await persistPaymentSql(storeMode.pool, payment);
    }
  }

  let seededEntitlements = 0;
  if (opts?.seedEntitlements !== false) {
    const effectiveFrom = `${year}-${String(pair.month1).padStart(2, '0')}-01`;
    for (const line of cycle.employees) {
      if (!(line.monthlyRate > 0)) continue;
      await upsertEntitlement({
        employeeCode: line.employeeCode,
        employeeName: line.employeeName,
        department: line.department,
        jobTitle: line.jobTitle,
        monthlyAmount: line.monthlyRate,
        effectiveFrom,
        effectiveTo: null,
        status: 'Active',
        bankName: line.bankName,
        accountNo: line.accountNo,
        sortCode: line.sortCode,
      }, actor);
      seededEntitlements += 1;
    }
  }

  await appendAudit(storeMode, {
    cycleId: cycle.id,
    user: actor,
    role: 'IT',
    action: 'IMPORT_HISTORICAL_SCHEDULE',
    newValue: JSON.stringify({
      mode,
      rows: rows.length,
      cycleCode: cycle.cycleCode,
      seededEntitlements,
    }),
    workflowStage: cycle.status,
  });

  let nextCycle: TelephoneCycle | null = null;
  if (opts?.createNextCycle) {
    nextCycle = await createNextCycle(actor);
  }

  return { cycle, nextCycle, seededEntitlements };
};

export const importCallCreditWorkbook = async (
  workbook: Buffer,
  actor: TelephoneActor,
  opts?: {
    replaceEmptyDraft?: boolean;
    seedEntitlements?: boolean;
    createNextCycle?: boolean;
    status?: TelephoneAllowanceStatus;
  },
) => {
  const { parseCallCreditWorkbook } = await import('@/lib/telephone-allowance-call-credit-import');
  const parsed = parseCallCreditWorkbook(workbook);
  const result = await importHistoricalSchedule(
    parsed.rows,
    'bimonthly',
    {
      year: parsed.year,
      pairCode: parsed.pairCode,
      preparedBy: actor,
      status: opts?.status || 'PAID',
    },
    actor,
    {
      replaceEmptyDraft: opts?.replaceEmptyDraft !== false,
      seedEntitlements: opts?.seedEntitlements !== false,
      createNextCycle: opts?.createNextCycle !== false,
      recordAsPaid: true,
      paymentReference: parsed.title,
    },
  );
  return {
    ...result,
    parsed: {
      year: parsed.year,
      pairCode: parsed.pairCode,
      pairLabel: parsed.pairLabel,
      title: parsed.title,
      beneficiaryCount: parsed.beneficiaryCount,
      bimonthlyTotal: parsed.bimonthlyTotal,
    },
  };
};

export const compareCycles = async (currentId: string, previousId: string) => {
  const storeMode = await resolveMode();
  const current = await loadCycle(storeMode, currentId);
  const previous = await loadCycle(storeMode, previousId);
  if (!current) throw new Error('Current cycle not found.');
  if (!previous) throw new Error('Previous cycle not found.');

  const prevMap = new Map(previous.employees.map((e) => [upperCode(e.employeeCode), e]));
  const currMap = new Map(current.employees.map((e) => [upperCode(e.employeeCode), e]));
  const codes = new Set([...prevMap.keys(), ...currMap.keys()]);

  const added: CycleEmployeeLine[] = [];
  const removed: CycleEmployeeLine[] = [];
  const amountChanged: Array<{ employeeCode: string; employeeName: string; previous: number; current: number }> = [];
  let unchangedCount = 0;

  for (const code of codes) {
    const curr = currMap.get(code);
    const prev = prevMap.get(code);
    const currActive = Boolean(curr && curr.changeBadge !== 'REMOVED' && curr.bimonthlyTotal > 0);
    const prevActive = Boolean(prev && prev.changeBadge !== 'REMOVED' && prev.bimonthlyTotal > 0);
    if (currActive && !prevActive) added.push(curr!);
    else if (!currActive && prevActive) removed.push(prev!);
    else if (currActive && prevActive) {
      if (
        roundMoney(curr!.bimonthlyTotal) !== roundMoney(prev!.bimonthlyTotal)
        || roundMoney(curr!.month1Amount) !== roundMoney(prev!.month1Amount)
        || roundMoney(curr!.month2Amount) !== roundMoney(prev!.month2Amount)
      ) {
        amountChanged.push({
          employeeCode: curr!.employeeCode,
          employeeName: curr!.employeeName,
          previous: prev!.bimonthlyTotal,
          current: curr!.bimonthlyTotal,
        });
      } else {
        unchangedCount += 1;
      }
    }
  }

  return {
    current: {
      id: current.id,
      cycleCode: current.cycleCode,
      bimonthlyTotal: current.bimonthlyTotal,
      beneficiaryCount: current.beneficiaryCount,
    },
    previous: {
      id: previous.id,
      cycleCode: previous.cycleCode,
      bimonthlyTotal: previous.bimonthlyTotal,
      beneficiaryCount: previous.beneficiaryCount,
    },
    deltaBeneficiaries: current.beneficiaryCount - previous.beneficiaryCount,
    deltaAmount: roundMoney(current.bimonthlyTotal - previous.bimonthlyTotal),
    added,
    removed,
    amountChanged,
    unchangedCount,
  };
};

export const searchDirectoryEmployees = async (query: string) => {
  const q = compact(query).toLowerCase();
  const source = await readPayrollEmployees();
  const directory = await directoryIndex();
  const employees = source.employees
    .filter((emp) => !isInactiveDirectoryStatus(emp.status))
    .filter((emp) => {
      if (!q) return true;
      const hay = [emp.employeeCode, emp.employeeId, emp.fullName, emp.department, emp.jobTitle]
        .map((v) => compact(v).toLowerCase())
        .join(' ');
      return hay.includes(q);
    })
    .slice(0, 50)
    .map((emp) => {
      const code = compact(emp.employeeCode) || compact(emp.employeeId);
      const dir = lookupDirectory(directory, code);
      return {
        employeeCode: code,
        employeeName: compact(emp.fullName),
        department: usefulLabel(emp.department) || dir?.department || '',
        jobTitle: usefulLabel(emp.jobTitle) || dir?.jobTitle || '',
        status: compact(emp.status),
        bankName: compact(emp.bankName) || dir?.bankName || null,
        accountNoMasked: maskAccount(emp.accountNo || dir?.accountNo),
        hasBank: Boolean(compact(emp.accountNo) || compact(dir?.accountNo)),
      };
    });

  return {
    query: compact(query),
    source: source.source,
    count: employees.length,
    employees,
  };
};
