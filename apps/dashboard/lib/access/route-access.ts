import type { SessionPayload } from '@/lib/auth/session';
import { canAccessAdministrationCentre, hasAnyPermission, hasPermission } from '@/lib/auth/permission-match';
import { PLATFORM_ROLES_WITHOUT_HRIS } from '@/lib/auth/platform-access';
import { canAccessPayrollPath, isBankFinancePayrollPath, isPayrollSalaryReviewPath, payrollRoutePermissionOptions } from '@/lib/access/payroll-access';
import { canCreateProjects } from '@/lib/access/projects-engineering-access';
import {
  canAccessExitClearance,
  canAccessOffboardingManagement,
} from '@/lib/access/offboarding-access';
import { canAccessRecruitment } from '@/lib/access/recruitment-access';
import { canAccessTimesheetEntryAndApproval, isTimesheetEntryOrApprovalPath } from '@/lib/access/timesheet-access';
import { canAccessTenderPortal } from '@/lib/access/commercial-access';
import { canViewGalvanizing } from '@/lib/galvanizing/access';
import { portalVisitorPathAllowed } from '@/lib/auth/portal-users';
type SessionLike = Pick<SessionPayload, 'department' | 'unit' | 'roles' | 'permissions' | 'isGlobalAdmin' | 'accountKind'> & {
  employeeCode?: string;
  username?: string;
  sub?: string;
};

const normalizePath = (pathname: string) => pathname.replace(/\/+$/, '') || '/';
const routePathFromRequestPath = (pathname: string) => {
  const path = normalizePath(pathname);
  if (path.startsWith('/api/hris/')) return path.replace(/^\/api\/hris/, '/hris');
  if (path === '/api/hris') return '/hris';
  if (path.startsWith('/api/it-support/asset-management')) return '/it-support/asset-management';
  if (path.startsWith('/api/it-support/account-recovery')) return '/it-support/account-recovery';
  if (path.startsWith('/api/it-support/')) return path.replace(/^\/api\/it-support/, '/it-support');
  if (path === '/api/it-support') return '/it-support';
  if (path.startsWith('/api/finance/')) return path.replace(/^\/api\/finance/, '/finance');
  if (path === '/api/finance') return '/finance';
  if (path.startsWith('/api/procurement/')) return path.replace(/^\/api\/procurement/, '/procurement');
  if (path === '/api/procurement') return '/procurement';
  if (path.startsWith('/api/projects-engineering/')) return path.replace(/^\/api\/projects-engineering/, '/projects-engineering');
  if (path === '/api/projects-engineering') return '/projects-engineering';
  if (path.startsWith('/api/commercial/')) return path.replace(/^\/api\/commercial/, '/commercial');
  if (path === '/api/commercial') return '/commercial';
  if (path.startsWith('/api/corporate-office/')) return path.replace(/^\/api\/corporate-office/, '/corporate-office');
  if (path === '/api/corporate-office') return '/corporate-office';
  return path;
};

const administrationRoutePermissions = (pathname: string): string[] => {
  const path = normalizePath(pathname);
  if (path.startsWith('/administration/user-management')) return ['admin.users.view'];
  if (path.startsWith('/administration/access-control')) return ['admin.roles.view'];
  if (path.startsWith('/administration/user-sessions')) return ['page.admin.user-sessions.view'];
  if (path.startsWith('/administration/audit-trail') || path.startsWith('/administration/compliance-and-governance')) return ['audit.view'];
  if (path.startsWith('/administration/approval-workflow')) return ['workflow.configure'];
  if (path.startsWith('/administration/system-settings')) return ['security.configure'];
  if (path.startsWith('/administration/backup-disaster-recovery') || path.startsWith('/administration/backup-offsite-confirm')) {
    return ['backup.view', 'backup.configure'];
  }
  if (path.startsWith('/administration/integrations')) return ['integration.view'];
  if (path.startsWith('/administration/ai-and-automation')) return ['it.view'];
  return ['admin.roles.view', 'admin.users.view'];
};

export const CREW_MOBILIZATION_PERMISSIONS = [
  'page.hris.time-and-logs.crew-mobilization.view',
  'page.hris.time-and-logs.crew-mobilization',
] as const;

export const isCrewMobilizationPath = (pathname: string) => {
  const path = normalizePath(pathname);
  return path === '/hris/workforce-management/crew-mobilization' || path === '/hris/time-and-logs/crew-mobilization';
};

/** Previous workforce timesheet screens. Only the global super administrator may open them. */
const LEGACY_WORKFORCE_TIMESHEET_PREFIXES = [
  '/hris/workforce-management/timesheet-entry',
  '/hris/time-and-logs/timesheet-entry',
  '/hris/workforce-management/timesheet-period',
  '/hris/time-and-logs/timesheet-period',
  '/hris/workforce-management/timesheet-approval',
  '/hris/time-and-logs/timesheet-approval',
  '/hris/workforce-management/timesheet-reports',
  '/hris/time-and-logs/timesheet-reports',
  '/hris/workforce-management/timesheet-recapture',
  '/hris/time-and-logs/timesheet-recapture',
  '/hris/workforce-management/dayrate-schedule-reconcile',
  '/hris/workforce-management/dayrate-payment-schedule',
  '/hris/time-and-logs/dayrate-schedule-reconcile',
  '/hris/workforce-management/crew-mobilization',
  '/hris/time-and-logs/crew-mobilization',
  '/hris/workforce-management/shift-and-scheduling',
  '/hris/workforce-management/overtime-management',
  '/hris/workforce-management/reviews-and-approvals',
  '/hris/workforce-management/time-corrections',
  '/hris/workforce-management/reports-and-analytics',
];

export const isLegacyWorkforceTimesheetPage = (pathname: string) => {
  const path = normalizePath(pathname);
  if (path.includes('/authorize') || path.includes('/email-action')) return false;
  return LEGACY_WORKFORCE_TIMESHEET_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`) || path.startsWith(`${prefix}-`));
};

/** Security Audit Trail under Administration. Global Super Administrator only. */
export const isSecurityAuditTrailPath = (pathname: string) => {
  const path = normalizePath(pathname.split('?')[0] || '/');
  return path === '/administration/audit-trail'
    || path.startsWith('/administration/audit-trail/')
    || path === '/hris/administration/audit-trail'
    || path.startsWith('/hris/administration/audit-trail/');
};

export const isGlobalSuperAdministrator = (session: SessionLike) =>
  Boolean(session.isGlobalAdmin)
  || (session.roles || []).includes('Super Administrator')
  || (session.permissions || []).includes('*');

/** HR portal users, or anyone published the Crew Mobilization page grant. */
export const canAccessCrewMobilization = (session: SessionLike) => {
  if (session.isGlobalAdmin || (session.roles || []).includes('Super Administrator')) return true;
  if (isHrPortalUser(session)) return true;
  return hasAnyPermission(session.permissions || [], [...CREW_MOBILIZATION_PERMISSIONS]);
};

export const isHrPortalUser = (session: SessionLike) => {
  if (session.isGlobalAdmin || (session.roles || []).includes('Super Administrator')) return true;
  const roles = session.roles || [];
  if (roles.some((role) =>
    /^(HR |Human Resource|HRIS)/i.test(role)
    || /HR Administrator|HR Manager|HR Director|HR Officer|Recruitment Officer|Onboarding Officer|Offboarding Officer|Employee Records Officer/i.test(role),
  )) {
    return true;
  }
  const text = `${session.department || ''} ${session.unit || ''}`.toLowerCase();
  return /\bhr\b/.test(text) || text.includes('human resources') || text.includes('human resource') || text.includes('human capital');
};

const isPayrollSpecialistRole = (roles: string[]) =>
  roles.some((role) => /Payroll|Finance Payroll Reviewer/i.test(role));

const isFinanceSpecialistRole = (roles: string[]) =>
  roles.some((role) =>
    /^(Finance |CFO|Accountant|Accounts )/i.test(role)
    || /Finance Administrator|Finance Manager|Finance Controller|Finance Payroll Reviewer/i.test(role),
  );

/** CFO, MD/CEO, and executive payroll approval-stage roles. */
const isExecutivePayrollApproverRole = (roles: string[]) =>
  roles.some((role) =>
    /^(CFO|MD|CEO)$/i.test(role)
    || /\b(CFO|MD|CEO)\b/i.test(role)
    || /Managing Director|Chief Financial Officer|Chief Executive/i.test(role)
    || /Executive User|Executive Director|Executive Management/i.test(role),
  );

const PAYROLL_APPROVER_REVIEW_PERMISSIONS = [
  'page.hris.payroll.salary-management.view',
  'page.hris.payroll.employee-salary-setup.view',
  'page.hris.payroll.salary-structure.view',
  'page.hris.payroll.approval.view',
  'page.payroll.management.approval.view',
  'page.payroll.management.bank-finance.view',
  'payroll.workflow.cfo-approval.view',
  'payroll.workflow.cfo-approval.approve',
  'payroll.workflow.md-approval.view',
  'payroll.workflow.md-approval.approve',
  'payroll.workflow.finance-review.view',
  'payroll.approve',
  'payroll.view',
  'payroll.*',
  'finance.view',
  'finance.*',
];

/** HR Management module entry — Super Admin and HR department / HR roles only. */
export const canAccessHrManagementNav = (session: SessionLike) => isHrPortalUser(session);

/** HR Performance Management — all HR department / HR portal users (full module access for now). */
export const canAccessHrisPerformanceManagement = (session: SessionLike) => {
  if (session.isGlobalAdmin || (session.roles || []).includes('Super Administrator')) return true;
  return isHrPortalUser(session);
};


/** Pay Setup — Super Admin, HR, payroll specialists, finance, and CFO/MD payroll approvers. */
export const canAccessPaySetupNav = (session: SessionLike) => {
  if (session.isGlobalAdmin || (session.roles || []).includes('Super Administrator')) return true;
  const roles = session.roles || [];
  const permissions = session.permissions || [];
  if (isHrPortalUser(session)) {
    return hasAnyPermission(permissions, [
      'page.hris.payroll.salary-management.view',
      'page.hris.payroll.employee-salary-setup.view',
      'page.hris.payroll.salary-structure.view',
      'payroll.view',
      'payroll.*',
      'hris.*',
    ]);
  }
  if (isPayrollSpecialistRole(roles) || isExecutivePayrollApproverRole(roles) || isFinanceSpecialistRole(roles)) {
    return hasAnyPermission(permissions, PAYROLL_APPROVER_REVIEW_PERMISSIONS);
  }
  return false;
};

/** Explicit Payroll Management page grants — bare payroll.view is not enough for non-specialists. */
const PAYROLL_MANAGEMENT_PAGE_PERMISSIONS = [
  'page.payroll.management.view',
  'page.payroll.management.*',
  'page.payroll.management.approval.view',
  'page.hris.payroll.approval.view',
  'page.hris.payroll.salary-management.view',
  'page.hris.payroll.*',
];

/** Payroll Management module — never grant via ESS payslip, Supervisor, or generic hris.view alone. */
export const canAccessPayrollManagementNav = (session: SessionLike) => {
  if (session.isGlobalAdmin || (session.roles || []).includes('Super Administrator')) return true;
  const roles = session.roles || [];
  const permissions = session.permissions || [];
  if (isPayrollSpecialistRole(roles) || isExecutivePayrollApproverRole(roles) || isFinanceSpecialistRole(roles)) {
    return hasAnyPermission(permissions, [
      ...PAYROLL_APPROVER_REVIEW_PERMISSIONS,
      'payroll.view',
      'page.payroll.management.view',
    ]);
  }
  if (isHrPortalUser(session)) {
    return hasAnyPermission(permissions, [
      'payroll.view',
      'page.payroll.management.view',
      'payroll.*',
      'page.payroll.management.*',
      'page.hris.payroll.*',
      'hris.*',
    ]);
  }
  // Non-HR / non-specialist: require explicit management page grants — not bare payroll.view
  // (user ACL mistakes have granted payroll.view to ESS accounts).
  return hasAnyPermission(permissions, PAYROLL_MANAGEMENT_PAGE_PERMISSIONS);
};

/** Bank & Finance — Super Admin, finance/payroll specialists, HR with grant, and CFO/MD approvers. */
export const canAccessBankFinanceNav = (session: SessionLike) => {
  if (session.isGlobalAdmin || (session.roles || []).includes('Super Administrator')) return true;
  const roles = session.roles || [];
  const permissions = session.permissions || [];
  if (isFinanceSpecialistRole(roles) || isPayrollSpecialistRole(roles) || isExecutivePayrollApproverRole(roles)) {
    return hasAnyPermission(permissions, [
      'page.payroll.management.bank-finance.view',
      'reports.payroll.bank-schedule.view',
      'button.payroll.post.view',
      'finance.view',
      'finance.*',
      'payroll.*',
      'payroll.view',
      ...PAYROLL_APPROVER_REVIEW_PERMISSIONS,
    ]);
  }
  if (isHrPortalUser(session)) {
    return hasAnyPermission(permissions, [
      'page.payroll.management.bank-finance.view',
      'payroll.*',
      'hris.*',
    ]);
  }
  return false;
};

export const hrisRoutePermissionOptions = (pathname: string): string[] | null => {
  const path = normalizePath(pathname);
  if (path.startsWith('/hris/workforce-management/overtime-management')) {
    return [
      'page.hris.workforce-management.overtime-management.view',
      'overtime.authorization.view',
      'overtime.authorization.create',
      'overtime.authorization.approve',
      'overtime.authorization.project-manager.approve',
      'overtime.authorization.md.approve',
      'overtime.authorization.override.override',
      'workforce.view',
      'workforce.manage',
      'operations.view',
      'operations.timesheets.view',
      'operations.timesheets.submit',
      'operations.timesheets.approve',
      'operations.timesheets.export',
    ];
  }
  if (path.startsWith('/hris/reporting-line') || path.startsWith('/hris/employees/reporting-line')) {
    return [
      'reporting-line.bulk-reassignment.assign',
      'reporting-line.maintenance-assignment.assign',
      'employees.edit',
      'employees.assign',
      'hris.view',
    ];
  }
  if (path === '/hris/workforce-management/timesheet-entry' || path === '/hris/time-and-logs/timesheet-entry' || path === '/hris/time-and-logs/project-sites') {
    return [
      'page.hris.time-and-logs.timesheet-entry.view',
      'timesheet.entry.view',
      'timesheet.controls.supervisor-search.view',
      'timesheet.controls.location-search.view',
      'timesheet.controls.work-center-search.view',
      'timesheet.work-center.view',
      'operations.timesheets.view',
      'operations.timesheets.create',
      'operations.timesheets.edit',
      'operations.timesheets.submit',
      'operations.timesheets.approve',
      'timesheet.view',
      'timesheet.create',
      'timesheet.edit',
      'timesheet.approve',
      // Note: bare timesheet.submit alone is NOT enough — canAccessTimesheetEntryAndApproval gates roles.
    ];
  }
  if (
    path === '/hris/workforce-management/timesheet-approval'
    || path.startsWith('/hris/workforce-management/timesheet-approval-')
    || path === '/hris/time-and-logs/timesheet-approval'
    || path.startsWith('/hris/time-and-logs/timesheet-approval-')
  ) {
    return [
      'page.hris.time-and-logs.timesheet-approval.view',
      'timesheet.supervisor.approve',
      'timesheet.cost-control.approve',
      'timesheet.project-manager.approve',
      'timesheet.gm-operations.approve',
      'timesheet.hr.approve',
      'timesheet.payroll.approve',
      'operations.timesheets.approve',
      'timesheet.approve',
    ];
  }
  if (path === '/hris/workforce-management/timesheet-reports' || path === '/hris/time-and-logs/timesheet-reports') {
    return ['operations.timesheets.view', 'operations.timesheets.export', 'timesheet.view', 'timesheet.export'];
  }
  if (path === '/hris/workforce-management/timesheet-recapture' || path === '/hris/time-and-logs/timesheet-recapture') {
    return [
      'page.hris.time-and-logs.timesheet-recapture.view',
      'page.hris.time-and-logs.timesheet-reports.view',
      'operations.timesheets.view',
      'operations.timesheets.edit',
      'timesheet.view',
      'timesheet.edit',
      'timesheet.approve',
    ];
  }
  if (
    path === '/hris/workforce-management/dayrate-schedule-reconcile'
    || path === '/hris/workforce-management/dayrate-payment-schedule'
    || path === '/hris/time-and-logs/dayrate-schedule-reconcile'
  ) {
    return [
      'page.hris.time-and-logs.dayrate-schedule-reconcile.view',
      'page.hris.time-and-logs.timesheet-reports.view',
      'operations.timesheets.view',
      'timesheet.view',
      'timesheet.hr.approve',
      'timesheet.payroll.approve',
      'payroll.view',
    ];
  }
  if (path === '/hris/workforce-management/crew-mobilization' || path === '/hris/time-and-logs/crew-mobilization') {
    return [...CREW_MOBILIZATION_PERMISSIONS];
  }
  if (path === '/hris/workforce-management/reports-and-analytics' || path.startsWith('/hris/workforce-management/reports-and-analytics/')) {
    return ['operations.timesheets.view', 'operations.timesheets.export', 'timesheet.view', 'timesheet.export', 'payroll.view'];
  }
  if (path === '/hris/workforce-management/timesheet-period' || path === '/hris/time-and-logs/timesheet-period') {
    return ['timesheet.period.manage', 'timesheet.period.view', 'timesheet.period.configure', 'timesheet.manage', 'timesheet.work-center.configure'];
  }
  if (path === '/hris/organization/work-centers') {
    return [
      'page.hris.organization.work-centers.view',
      'timesheet.work-center.view',
      'timesheet.work-center.create',
      'timesheet.work-center.edit',
      'timesheet.work-center.configure',
      'positions.view',
      'workforce.view',
      'hris.view',
    ];
  }
  const payrollOptions = payrollRoutePermissionOptions(path);
  if (payrollOptions) return payrollOptions;
  if (path.startsWith('/hris/performance-management')) {
    return ['performance.view', 'hris.performance-management', 'hris.view', 'page.hris.management.view'];
  }
  return null;
};

export const canAccessHrisPath = (session: SessionLike, pathname: string) => {
  const roles = session.roles || [];
  const permissions = session.permissions || [];
  if (session.isGlobalAdmin || roles.includes('Super Administrator')) return true;

  // Admin / System Administrator alone never access HRIS — even via department heuristics.
  const elevated = roles.filter((role) => !['Employee', 'Read-Only User', 'Auditor'].includes(role));
  if (elevated.length && elevated.every((role) => PLATFORM_ROLES_WITHOUT_HRIS.has(role))) {
    return false;
  }

  const path = normalizePath(pathname);
  if (path.includes('/authorize') || path.includes('/email-action')) return true;

  if (path === '/hris' || path === '/hris/dashboard') {
    return canAccessHrManagementNav(session);
  }
  if (isBankFinancePayrollPath(path)) {
    return canAccessBankFinanceNav(session);
  }
  if (isPayrollSalaryReviewPath(path)) {
    return canAccessPaySetupNav(session);
  }
  // Pay Setup / Approval load these hub + processing APIs (mapped from /api/hris/...).
  if (
    path === '/hris/payroll-management'
    || path === '/hris/payroll'
    || path.startsWith('/hris/payroll/payroll-processing')
  ) {
    return canAccessPayrollManagementNav(session) || canAccessPaySetupNav(session);
  }
  if (path.startsWith('/hris/payroll') || path.startsWith('/hris/payroll-management')) {
    if (!canAccessPayrollManagementNav(session)) return false;
  }
  if (path.startsWith('/hris/performance-management')) {
    return canAccessHrisPerformanceManagement(session);
  }

  if (isCrewMobilizationPath(path)) {
    return canAccessCrewMobilization(session);
  }

  // Offboarding Management = HR only. Exit Clearance = HR + line managers.
  if (path.startsWith('/hris/recruitment')) {
    return canAccessRecruitment(session);
  }
  if (path.startsWith('/hris/offboarding/exit-clearance')) {
    return canAccessExitClearance(session);
  }
  if (path.startsWith('/hris/offboarding')) {
    return canAccessOffboardingManagement(session);
  }

  // Timesheet Entry / Approval — supervisors, line managers, IT, admins only (not employees).
  if (isTimesheetEntryOrApprovalPath(path)) {
    return canAccessTimesheetEntryAndApproval(session);
  }

  const explicitOptions = hrisRoutePermissionOptions(path);
  if (explicitOptions) {
    if (!hasAnyPermission(permissions, explicitOptions)) return false;
    if ((path.startsWith('/hris/payroll') || path.startsWith('/hris/payroll-management'))
      && !canAccessPayrollPath(permissions, path, {
        isGlobalAdmin: session.isGlobalAdmin,
        roles: session.roles,
        employeeCode: session.employeeCode,
        username: session.username,
      })) {
      return false;
    }
    return true;
  }
  if (!isHrPortalUser(session)) return false;
  if (path.startsWith('/hris/employees')) return hasAnyPermission(permissions, ['employees.view', 'hris.view']);
  if (path.startsWith('/hris/leave-management')) return hasAnyPermission(permissions, ['leave.view', 'hris.view']);
  if (path.startsWith('/hris/attendance')) return hasAnyPermission(permissions, ['attendance.view', 'attendance.manage', 'hris.view']);
  if (path.startsWith('/hris/organization')) {
    return hasAnyPermission(permissions, [
      'positions.view',
      'workforce.view',
      'hris.view',
      'page.hris.organization.work-centers.view',
      'timesheet.work-center.view',
      'timesheet.work-center.configure',
      'timesheet.work-center.create',
      'timesheet.work-center.edit',
    ]);
  }
  if (path.startsWith('/hris/administration/backup-disaster-recovery')) return hasAnyPermission(permissions, ['backup.view', 'backup.configure', 'page.admin.backup-disaster-recovery.view', 'security.configure']);
  if (path.startsWith('/hris/administration')) return hasAnyPermission(permissions, ['admin.roles.view', 'admin.users.view', 'audit.view', 'backup.view', 'backup.configure']);
  return hasAnyPermission(permissions, ['page.hris.management.view', 'hris.view', 'view_hris']);
};

export const itSupportRoutePermissionOptions = (pathname: string): string[] | null => {
  const path = normalizePath(pathname);
  if (path.startsWith('/it-support/other-users') || path.startsWith('/api/it-support/other-users')) {
    return [
      'it.other-users.view',
      'it.other-users.edit',
      'page.it-support.other-users.view',
      'it.*',
      'security.*',
    ];
  }
  if (path.startsWith('/it-support/account-recovery') || path.startsWith('/api/it-support/account-recovery')) {
    return [
      'it.account-recovery.view',
      'it.account-recovery.edit',
      'page.it-support.account-recovery.view',
      'admin.users.edit',
      'admin.users.view',
      'security.*',
      'it.*',
      'view_it_support',
    ];
  }
  if (path.startsWith('/it-support/telephone-allowance') || path.startsWith('/api/it-support/telephone-allowance')) {
    return [
      'telephone-allowance.view',
      'telephone-allowance.hr-review',
      'telephone-allowance.hr-approve',
      'telephone-allowance.md-approve',
      'telephone-allowance.cfo-authorize',
      'telephone-allowance.treasury',
      'telephone-allowance.export',
      'page.it-support.telephone-allowance.view',
      'treasury.view',
      'finance.view',
      'hris.view',
    ];
  }
  if (path.startsWith('/it-support/inspection-management') || path.startsWith('/api/it-support/inspection-management')) {
    return [
      'page.it-support.inspection-management.view',
      'view_it_support',
      'it.view',
      'it.*',
    ];
  }
  if (path.startsWith('/it-support/asset-management')) {
    return [
      'view_it_assets',
      'view_it_support',
      'it.view',
      'it.assets.view',
      'it.assets.*',
      'page.it-support.asset-management.view',
    ];
  }
  if (path.startsWith('/it-support')) {
    return [
      'view_it_support',
      'it.view',
      'it.*',
      'service-desk.view',
      'application-support.view',
      'infrastructure.view',
    ];
  }
  return null;
};

export const canAccessRoute = (session: SessionLike, pathname: string) => {
  if (session.accountKind === 'portal') return portalVisitorPathAllowed(pathname);
  const path = routePathFromRequestPath(pathname);
  if (isSecurityAuditTrailPath(pathname) || isSecurityAuditTrailPath(path)) return isGlobalSuperAdministrator(session);
  if (path.startsWith('/hris')) {
    if (!pathname.startsWith('/api') && isLegacyWorkforceTimesheetPage(path) && !isGlobalSuperAdministrator(session)) return false;
    return canAccessHrisPath(session, path);
  }
  // Legacy /offboarding/* redirects — same gates as /hris/offboarding/*
  if (path.startsWith('/offboarding/exit-clearance')) return canAccessExitClearance(session);
  if (path.startsWith('/offboarding')) return canAccessOffboardingManagement(session);
  if (path.startsWith('/administration')) {
    if (!canAccessAdministrationCentre(session)) return false;
    return hasAnyPermission(session.permissions || [], administrationRoutePermissions(path));
  }
  const itOptions = itSupportRoutePermissionOptions(path);
  if (itOptions) {
    if (session.isGlobalAdmin || (session.roles || []).includes('Super Administrator')) return true;
    return hasAnyPermission(session.permissions || [], itOptions);
  }
  if (path.startsWith('/finance') || path.startsWith('/api/finance') || path.startsWith('/finance-accounting')) {
    if (session.isGlobalAdmin || (session.roles || []).includes('Super Administrator')) return true;
    const perms = session.permissions || [];
    const fullFinance = hasAnyPermission(perms, [
      'finance.view',
      'finance.*',
      'finance.approve',
      'view_finance_intelligence',
      'view_finance_accounting',
      'budget.view',
      'treasury.view',
    ]);
    if (fullFinance) return true;
    // Employees may open payment self-service routes only.
    const paymentSelf = hasAnyPermission(perms, ['finance.payments.self', 'ess.view', 'workflow.approve']);
    if (!paymentSelf) return false;
    const clean = path.split('?')[0].replace(/\/$/, '') || '/finance';
    if (clean === '/finance' || clean === '/api/finance') return true;
    if (clean.startsWith('/finance/approvals') || clean.startsWith('/api/finance/payment')) return true;
    return false;
  }
  if (path.startsWith('/commercial') || path.startsWith('/api/commercial')) {
    return canAccessTenderPortal(session);
  }
  if (path.startsWith('/corporate-office') || path.startsWith('/api/corporate-office')) {
    // The portal page and API decide. Selected correspondence participants are not in the role pack.
    return Boolean(session);
  }
  if (path.startsWith('/document-management') || path.startsWith('/api/document-management')) {
    if (path.includes('/external')) return true;
    if (session.isGlobalAdmin || (session.roles || []).includes('Super Administrator')) return true;
    return hasAnyPermission(session.permissions || [], [
      'documents.view',
      'view_document_management',
      'documents.*',
      'page.document-management.view',
    ]);
  }
  if (path.startsWith('/procurement') || path.startsWith('/api/procurement')) {
    if (session.isGlobalAdmin || (session.roles || []).includes('Super Administrator')) return true;
    return hasAnyPermission(session.permissions || [], [
      'view_procurement',
      'procurement.view',
      'procurement.*',
      'vendor.view',
      'vendor.*',
    ]);
  }
  if (path.startsWith('/operations-center/galvanizing') || path.startsWith('/api/galvanizing')) {
    return canViewGalvanizing({
      permissions: session.permissions || [],
      isGlobalAdmin: session.isGlobalAdmin,
      roles: session.roles || [],
    });
  }
  if (path.startsWith('/projects-engineering') || path.startsWith('/api/projects-engineering')) {
    if (session.isGlobalAdmin || (session.roles || []).includes('Super Administrator')) return true;
    const canPortal = hasAnyPermission(session.permissions || [], [
      'view_projects_engineering',
      'project.view',
      'project.*',
      'create_project',
      'edit_project',
      'manage_project_planning',
      'manage_project_integrations',
    ]);
    if (!canPortal) return false;
    if (path === '/projects-engineering/projects/new') {
      return canCreateProjects({
        department: session.department,
        isGlobalAdmin: session.isGlobalAdmin,
        permissions: session.permissions || [],
        roles: session.roles || [],
        employeeCode: session.employeeCode,
        username: session.username || '',
        sub: session.sub,
      });
    }
    return true;
  }
  return true;
};
