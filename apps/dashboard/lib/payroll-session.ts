import { hasAnyPermission } from '@/lib/access/payroll-access';
import { effectivePermissionsForUser } from '@/lib/auth/access-control-store';
import { isSuperActor } from '@/lib/auth/role-delegation';
import { resolveAccessPermissions } from '@/lib/auth/resolve-access-session';
import { AUTH_COOKIE, verifySessionToken } from '@/lib/auth/session';
import {
  isPayrollActingFinanceManager,
  isPayrollNamedCfo,
  isPayrollNamedHrManager,
  isPayrollNamedMdCeo,
} from '@/lib/payroll-acting-approvers';
import { payrollApprovalPermissions } from '@/lib/payroll-approval-workflow';

export type PayrollSessionRole =
  | 'Super Admin'
  | 'System Administrator'
  | 'HR Director'
  | 'HR Manager'
  | 'HR Officer'
  | 'Payroll Officer'
  | 'Payroll Supervisor'
  | 'Finance Controller'
  | 'Finance Manager'
  | 'CFO'
  | 'Executive Director'
  | 'Executive Management'
  | 'Auditor'
  | 'Employee';

const cookieValue = (request: Request, name: string) => {
  const raw = request.headers.get('cookie') || '';
  for (const pair of raw.split(';')) {
    const [key, ...rest] = pair.split('=');
    if (String(key || '').trim() === name) return decodeURIComponent(rest.join('='));
  }
  return '';
};

export const roleFromSession = (session: Awaited<ReturnType<typeof verifySessionToken>>, fallback?: string): PayrollSessionRole => {
  const text = `${session?.roles?.join(' ') || ''} ${session?.permissions?.join(' ') || ''} ${fallback || ''}`;
  const unrestricted = session?.isGlobalAdmin || (session?.permissions || []).some((item) => String(item || '').trim() === '*');
  if (unrestricted || /super administrator|global super|super admin/i.test(text)) return 'Super Admin';
  if (/system administrator/i.test(text)) return 'System Administrator';
  if (isPayrollNamedHrManager(session?.employeeCode, session?.username)) return 'HR Manager';
  if (/payroll supervisor/i.test(text)) return 'Payroll Supervisor';
  if (/payroll officer|payroll administrator/i.test(text)) return 'Payroll Officer';
  // Named stage owners (job-title incumbents) before generic role title matches.
  if (isPayrollActingFinanceManager(session?.employeeCode, session?.username)) return 'Finance Manager';
  if (isPayrollNamedCfo(session?.employeeCode, session?.username)) return 'CFO';
  if (isPayrollNamedMdCeo(session?.employeeCode, session?.username)) return 'Executive Director';
  if (/finance manager/i.test(text)) return 'Finance Manager';
  if (/\bcfo\b/i.test(text)) return 'CFO';
  if (/executive director/i.test(text)) return 'Executive Director';
  if (/executive management|managing director|\bmd\b|\bceo\b/i.test(text)) return 'Executive Management';
  if (/executive/i.test(text)) return 'Executive Management';
  if (/finance controller/i.test(text)) return 'Finance Controller';
  if (/finance payroll reviewer/i.test(text)) return 'Finance Manager';
  if (/hr director/i.test(text)) return 'HR Director';
  if (/hr manager/i.test(text)) return 'HR Manager';
  if (/hr administrator/i.test(text)) return 'HR Manager';
  if (/hr officer/i.test(text)) return 'HR Officer';
  if (/auditor/i.test(text)) return 'Auditor';
  const roles: PayrollSessionRole[] = ['Super Admin', 'System Administrator', 'HR Director', 'HR Manager', 'HR Officer', 'Payroll Officer', 'Payroll Supervisor', 'Finance Controller', 'Finance Manager', 'CFO', 'Executive Director', 'Executive Management', 'Auditor', 'Employee'];
  return roles.includes(fallback as PayrollSessionRole) ? (fallback as PayrollSessionRole) : 'Employee';
};

/** Role baselines such as Accountant already carry these; they must export without becoming an approver. */
const PAYROLL_EXCEL_EXPORT_GRANTS = [
  'reports.payroll.bank-schedule.export',
  'payroll.export',
  'finance.export',
  'page.payroll.management.bank-finance.export',
];

/** Bank & Finance workspace. Holders see the bank schedule and run its actions without stage approval. */
const BANK_FINANCE_WORKSPACE_GRANTS = [
  'page.payroll.management.bank-finance.view',
  'reports.payroll.bank-schedule.view',
  'button.payroll.post.view',
  'button.payroll.post.post',
];

export const hasBankFinanceWorkspaceGrant = (permissions: string[] = []) =>
  hasAnyPermission(permissions, BANK_FINANCE_WORKSPACE_GRANTS);

export const canExportPayrollWorkbook = (
  role: PayrollSessionRole,
  options?: { isGlobalAdmin?: boolean; permissions?: string[] },
) => Boolean(options?.isGlobalAdmin)
  || role !== 'Employee'
  || hasAnyPermission(options?.permissions || [], PAYROLL_EXCEL_EXPORT_GRANTS);

export const payrollSessionContext = async (request: Request) => {
  const session = await verifySessionToken(cookieValue(request, AUTH_COOKIE));
  // Prefer authenticated session roles. Do not let clients spoof authority via x-hris-role.
  const fallbackRole = session ? '' : (request.headers.get('x-hris-role') || '');
  const role = roleFromSession(session, fallbackRole);
  const actor = String(session?.fullName || session?.username || role).trim();
  const unrestricted = Boolean(session && isSuperActor(session));
  const permissions = unrestricted
    ? ['*']
    : session
      ? await effectivePermissionsForUser(session.sub, session.roles).catch(() => resolveAccessPermissions(session))
      : [];
  const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || request.headers.get('x-real-ip') || null;
  const isGlobalAdmin = unrestricted;
  const processingPerms = processingPermissions(role, { isGlobalAdmin, permissions });
  return { session, role, actor, permissions, ip, isGlobalAdmin, processingPerms };
};

export const processingPermissions = (role: PayrollSessionRole, options?: { isGlobalAdmin?: boolean; permissions?: string[] }) => {
  const stagePerms = payrollApprovalPermissions(role, options);
  const canCalculate = stagePerms.canSubmit || ['HR Director', 'Finance Controller'].includes(role);
  const canLock = ['Super Admin', 'System Administrator', 'Finance Controller', 'Finance Manager', 'CFO', 'HR Director'].includes(role) || Boolean(options?.isGlobalAdmin);
  return {
    canViewMoney: ['Super Admin', 'System Administrator', 'HR Director', 'HR Manager', 'Payroll Officer', 'Payroll Supervisor', 'Finance Controller', 'Finance Manager', 'CFO', 'Executive Director', 'Executive Management', 'Auditor'].includes(role) || Boolean(options?.isGlobalAdmin) || hasBankFinanceWorkspaceGrant(options?.permissions),
    canCalculate,
    canSubmit: stagePerms.canSubmit,
    canApproveHrManager: stagePerms.canApproveHrManager,
    canApproveFinanceManager: stagePerms.canApproveFinanceManager,
    canApproveCfo: stagePerms.canApproveCfo,
    canApproveMdCeo: stagePerms.canApproveMdCeo,
    canApproveAnyStage: stagePerms.canApproveAnyStage,
    canReject: stagePerms.canReject,
    canApproveFinance: stagePerms.canApproveFinanceManager || stagePerms.canApproveCfo,
    canApproveHr: stagePerms.canApproveHrManager,
    canLock,
    canRelease: canCalculate || canLock,
    canExport: canExportPayrollWorkbook(role, options),
    canReopen: ['Super Admin', 'System Administrator', 'CFO', 'Executive Director'].includes(role) || Boolean(options?.isGlobalAdmin),
  };
};

export const managementPermissions = (role: PayrollSessionRole, options?: { isGlobalAdmin?: boolean; permissions?: string[] }) => {
  const bankFinanceWorkspace = hasBankFinanceWorkspaceGrant(options?.permissions);
  const canViewMoney = ['Super Admin', 'System Administrator', 'HR Director', 'HR Manager', 'Payroll Officer', 'Payroll Supervisor', 'Finance Controller', 'Finance Manager', 'CFO', 'Executive Director', 'Executive Management', 'Auditor'].includes(role) || Boolean(options?.isGlobalAdmin) || bankFinanceWorkspace;
  const canManageRun = ['Super Admin', 'Payroll Officer', 'Payroll Supervisor', 'Finance Controller', 'Finance Manager'].includes(role);
  const canApprove = ['Super Admin', 'HR Director', 'HR Manager', 'Finance Controller', 'Finance Manager', 'CFO', 'Executive Director', 'Executive Management'].includes(role);
  const canPost = ['Super Admin', 'Payroll Officer', 'Payroll Supervisor', 'Finance Controller', 'Finance Manager'].includes(role) || bankFinanceWorkspace;
  const canConfigure = ['Super Admin', 'System Administrator'].includes(role);
  const canReopen = ['Super Admin', 'CFO', 'Executive Director'].includes(role);
  const canExport = canExportPayrollWorkbook(role, options);
  return { canViewMoney, canManageRun, canApprove, canPost, canConfigure, canReopen, canExport };
};
