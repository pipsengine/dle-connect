const unique = (values: string[]) => Array.from(new Set(values.filter(Boolean)));

/** Roles allowed to see the global Administration centre in navigation. */
export const ADMINISTRATION_CENTRE_ROLES = new Set([
  'Super Administrator',
  'Admin',
  'System Administrator',
  'Application Administrator',
]);

export const canAccessAdministrationCentre = (input: {
  roles?: string[];
  isGlobalAdmin?: boolean;
  permissions?: string[];
  sub?: string;
}) => {
  if (input.isGlobalAdmin || input.sub === 'global-admin') return true;
  if ((input.permissions || []).includes('*')) return true;
  return (input.roles || []).some((role) => ADMINISTRATION_CENTRE_ROLES.has(role));
};

/** Map legacy/module permissions to page grants saved in Access Control Centre. */
const PERMISSION_ALIASES: Record<string, string[]> = {
  'operations.timesheets.submit': [
    'page.hris.time-and-logs.timesheet-entry.view',
    'timesheet.entry.view',
    'timesheet.submit',
    'timesheet.create',
    'timesheet.edit',
  ],
  'operations.timesheets.approve': [
    'page.hris.time-and-logs.timesheet-approval.view',
    'timesheet.approve',
    'timesheet.supervisor.approve',
  ],
  'timesheet.approve': [
    'page.hris.time-and-logs.timesheet-approval.view',
    'timesheet.supervisor.approve',
    'operations.timesheets.approve',
  ],
  'offboarding.view': [
    'page.hris.offboarding.resignation-management.view',
    'page.hris.offboarding.handover-checklist.view',
    'page.hris.offboarding.exit-clearance.view',
    'page.hris.offboarding.asset-return.view',
    'page.hris.offboarding.final-payroll.view',
  ],
  'offboarding.*': [
    'page.hris.offboarding.resignation-management.view',
    'page.hris.offboarding.handover-checklist.view',
    'page.hris.offboarding.exit-clearance.view',
    'page.hris.offboarding.asset-return.view',
    'page.hris.offboarding.final-payroll.view',
    'offboarding.clearance.view',
    'offboarding.clearance.approve',
  ],
  'offboarding.clearance.approve': [
    'page.hris.offboarding.exit-clearance.view',
    'offboarding.clearance.view',
  ],
  'page.hris.time-and-logs.crew-mobilization.view': [
    'page.hris.time-and-logs.crew-mobilization',
  ],
  'page.admin.user-sessions.view': [
    'admin.users.view',
    'security.configure',
    'audit.view',
  ],
  'button.admin.user-sessions.disconnect': [
    'admin.users.edit',
    'security.configure',
    'button.admin.user-sessions.remove',
  ],
  'button.admin.user-sessions.remove': [
    'admin.users.edit',
    'security.configure',
  ],
  'page.timesheet.management.periods.view': [
    'timesheet.period.view',
    'timesheet.period.manage',
  ],
  'view_timesheet_management': [
    'enterprise.view',
    'operations.timesheets.view',
    'operations.timesheets.submit',
    'operations.timesheets.approve',
    'timesheet.view',
    'page.timesheet.management.periods.view',
    'timesheet.period.view',
    'timesheet.period.manage',
  ],
  'recruitment.view': [
    'page.hris.recruitment.view',
    'page.hris.recruitment.dashboard.view',
    'page.hris.recruitment.manpower-request.view',
    'recruitment.manage',
    'recruitment.*',
  ],
  'recruitment.*': [
    'page.hris.recruitment.view',
    'page.hris.recruitment.dashboard.view',
    'page.hris.recruitment.manpower-request.view',
    'recruitment.view',
    'recruitment.manage',
  ],
  'operations.timesheets.view': [
    'page.hris.time-and-logs.timesheet-reports.view',
    'page.hris.time-and-logs.timesheet-recapture.view',
    'page.hris.time-and-logs.dayrate-schedule-reconcile.view',
    'timesheet.view',
    'timesheet.export',
  ],
  'timesheet.period.manage': [
    'page.hris.time-and-logs.timesheet-period.view',
    'timesheet.period.view',
    'timesheet.period.configure',
  ],
  'admin.roles.view': ['page.admin.access-control.view'],
  'admin.users.view': ['page.admin.user-management.view'],
  // Keep payroll.view as a management grant — do NOT treat payslip-only access as payroll.view.
  'payroll.view': [
    'page.payroll.management.view',
  ],
  'page.hris.payroll.salary-management.view': [
    'page.payroll.management.view',
    'page.hris.payroll.salary-structure.view',
    'page.hris.payroll.employee-salary-setup.view',
  ],
  'page.hris.payroll.approval.view': [
    'page.payroll.management.approval.view',
    'payroll.workflow.hr-review.view',
    'payroll.workflow.finance-review.view',
    'payroll.workflow.cfo-approval.view',
    'payroll.workflow.md-approval.view',
  ],
  'page.hris.payroll.employee-salary-setup.view': [
    'page.hris.payroll.salary-management.view',
  ],
  'page.hris.payroll.salary-structure.view': [
    'page.hris.payroll.salary-management.view',
  ],
  'page.payroll.management.bank-finance.view': [
    'reports.payroll.bank-schedule.view',
    'button.payroll.post.view',
  ],
  'view_it_support': [
    'it.view',
    'it.*',
    'it.assets.view',
    'it.assets.*',
    'it.account-recovery',
    'it.account-recovery.view',
    'it.account-recovery.edit',
    'view_it_assets',
    'page.it-support.asset-management.view',
    'page.it-support.account-recovery.view',
    'service-desk.view',
    'application-support.view',
    'infrastructure.view',
  ],
  'view_it_assets': [
    'page.it-support.asset-management.view',
    'it.assets.view',
    'it.assets.*',
    'it.view',
    'it.*',
  ],
  'view_itsm': ['it.view', 'it.create', 'it.submit', 'it.review', 'it.*', 'service-desk.view'],
  'it.view': ['page.it-support.asset-management.view', 'page.it-support.account-recovery.view', 'it.assets.view', 'it.account-recovery.view'],
  'it.create': ['it.assets.create'],
  'it.edit': ['it.assets.edit', 'it.account-recovery.edit'],
  'it.assets.view': ['page.it-support.asset-management.view'],
  'it.account-recovery': ['it.account-recovery.view', 'it.account-recovery.edit', 'page.it-support.account-recovery.view'],
  'it.account-recovery.view': ['page.it-support.account-recovery.view'],
  'page.it-support.account-recovery.view': ['it.account-recovery.view'],
  'it.other-users': ['it.other-users.view', 'it.other-users.edit', 'page.it-support.other-users.view'],
  'it.other-users.view': ['page.it-support.other-users.view'],
  'page.it-support.other-users.view': ['it.other-users.view'],
  'application-support.view': ['it.view'],
  'service-desk.view': ['it.view'],
  'view_corporate_office': [
    'corporate.view',
    'corporate.*',
    'corporate.front-desk.view',
    'corporate.front-desk.*',
    'page.corporate-office.view',
    'page.corporate-office.front-desk.view',
  ],
  'corporate.view': ['view_corporate_office', 'corporate.front-desk.view', 'page.corporate-office.view'],
  'corporate.front-desk.view': ['view_corporate_office', 'page.corporate-office.front-desk.view', 'corporate.view'],
  'page.corporate-office.view': ['view_corporate_office', 'corporate.view', 'corporate.front-desk.view'],
  'page.corporate-office.front-desk.view': ['view_corporate_office', 'corporate.front-desk.view'],
  'view_sales_crm': [
    'commercial.view',
    'commercial.*',
    'commercial.tenders.dashboard.view',
    'commercial.tenders.opportunities.view',
    'page.commercial.tenders.view',
    'page.commercial.tenders.dashboard.view',
    'page.commercial.tenders.opportunities.view',
  ],
  'commercial.view': [
    'view_sales_crm',
    'commercial.*',
    'page.commercial.tenders.view',
    'commercial.tenders.dashboard.view',
    'commercial.tenders.opportunities.view',
  ],
  'page.commercial.tenders.view': [
    'view_sales_crm',
    'commercial.view',
    'page.commercial.tenders.dashboard.view',
    'page.commercial.tenders.opportunities.view',
  ],
  'view_logistics_fleet': ['fleet.view', 'fleet.*', 'logistics.view', 'logistics.*', 'driver.view'],
  'fleet.view': ['view_logistics_fleet', 'logistics.view', 'driver.view'],
  'performance.view': ['page.hris.performance-management.view', 'hris.performance-management', 'page.hris.management.view'],
  'hris.performance-management': ['page.hris.performance-management.view', 'performance.view'],
  'performance.admin': ['performance.cycles', 'performance.objectives', 'performance.calibration'],
  'operations.galvanizing.view': [
    'operations.view',
    'operations.dashboard.view',
    'operations.production.view',
    'quality.view',
    'quality.*',
    'inventory.view',
    'inventory.*',
    'ncr.view',
  ],
};

const reverseAliases = () => {
  const map = new Map<string, string[]>();
  for (const [canonical, aliases] of Object.entries(PERMISSION_ALIASES)) {
    for (const alias of aliases) {
      const existing = map.get(alias) || [];
      map.set(alias, unique([...existing, canonical]));
    }
  }
  return map;
};

const REVERSE_ALIASES = reverseAliases();

/**
 * Canonical keys whose aliases satisfy the canonical, but holding the canonical
 * must NOT satisfy the alias (e.g. payroll.view must not open page.payroll.management.view).
 */
const ONE_WAY_PERMISSION_ALIASES = new Set([
  'payroll.view',
  'operations.galvanizing.view',
]);

export const hasPermission = (permissions: string[], required: string, visited = new Set<string>()): boolean => {
  if (!required) return true;
  if (visited.has(required)) return false;
  visited.add(required);

  if (permissions.includes('*')) return true;
  if (permissions.includes(required)) return true;

  const [module] = required.split('.');
  if (module && permissions.includes(`${module}.*`)) return true;

  const aliases = PERMISSION_ALIASES[required] || [];
  if (aliases.some((alias) => permissions.includes(alias))) return true;

  for (const canonical of REVERSE_ALIASES.get(required) || []) {
    if (ONE_WAY_PERMISSION_ALIASES.has(canonical)) continue;
    if (hasPermission(permissions, canonical, visited)) return true;
  }

  if (required.startsWith('page.')) {
    const parts = required.split('.');
    parts.pop();
    const pagePrefix = parts.join('.');
    if (permissions.some((permission) => permission.startsWith(`${pagePrefix}.`) || permission === pagePrefix)) {
      return true;
    }
  }

  if (required === 'payroll.view') {
    return permissions.some((permission) =>
      permission === 'page.payroll.management.view'
      || permission === 'page.payroll.management.bank-finance.view'
      || permission.startsWith('page.payroll.management.')
      || permission.startsWith('page.hris.payroll.'),
    );
  }

  return false;
};

export const hasAnyPermission = (permissions: string[], required: string[]) =>
  required.some((permission) => hasPermission(permissions, permission));

/** Global Super Administrator account or any subject granted unrestricted `*`. */
export const hasUnrestrictedAccess = (permissions?: string[] | null, isGlobalAdmin?: boolean) =>
  Boolean(isGlobalAdmin) || (permissions || []).includes('*');

const IT_PERMISSION_PREFIXES = ['it', 'it.assets', 'service-desk', 'application-support', 'infrastructure', 'page.it-support'];

/** Add navigation/page keys when publishing module permissions so menus and routes work immediately. */
export const expandPublishedPermissions = (permissions: string[]) => {
  const out = new Set(permissions.filter(Boolean));
  const list = Array.from(out);

  if (list.some((permission) => IT_PERMISSION_PREFIXES.some((prefix) => permission === prefix || permission.startsWith(`${prefix}.`)))) {
    out.add('view_it_support');
    out.add('view_it_assets');
    out.add('page.it-support.asset-management.view');
    out.add('page.admin.user-sessions.view');
    out.add('page.timesheet.management.periods.view');
    out.add('view_timesheet_management');
    out.add('timesheet.period.view');
    out.add('timesheet.period.manage');
  }
  if (list.some((permission) => permission.startsWith('it.account-recovery') || permission.startsWith('page.it-support.account-recovery'))) {
    out.add('view_it_support');
    out.add('it.account-recovery.view');
    out.add('it.account-recovery.edit');
    out.add('page.it-support.account-recovery.view');
  }
  if (list.some((permission) => permission.startsWith('it.other-users') || permission.startsWith('page.it-support.other-users'))) {
    out.add('view_it_support');
    out.add('it.other-users.view');
    out.add('it.other-users.edit');
    out.add('page.it-support.other-users.view');
  }
  if (list.some((permission) => permission.startsWith('admin.roles'))) out.add('page.admin.access-control.view');
  if (list.some((permission) => permission.startsWith('admin.users'))) {
    out.add('page.admin.user-management.view');
    out.add('page.admin.user-sessions.view');
  }
  if (list.some((permission) => permission.startsWith('security.') || permission.startsWith('audit.'))) {
    out.add('page.admin.user-sessions.view');
  }
  if (list.some((permission) => permission === 'page.hris.time-and-logs.crew-mobilization' || permission.startsWith('page.hris.time-and-logs.crew-mobilization.'))) {
    out.add('page.hris.time-and-logs.crew-mobilization.view');
  }
  if (list.some((permission) => permission.startsWith('hris.') || permission.startsWith('employees.'))) out.add('hris.view');
  // ESS payslip access must not promote to full payroll.view / Pay Setup.
  if (list.some((permission) =>
    (permission.startsWith('payroll.') && permission !== 'payroll.payslip.view' && !permission.startsWith('payroll.payslip.'))
    || (permission.startsWith('page.payroll.') && !permission.includes('payslip'))
    || permission.startsWith('page.hris.payroll.'),
  )) {
    out.add('payroll.view');
  }
  if (list.some((permission) => permission.startsWith('corporate.') || permission.startsWith('page.corporate-office'))) {
    out.add('view_corporate_office');
    out.add('corporate.view');
    out.add('page.corporate-office.view');
    out.add('page.corporate-office.front-desk.view');
  }
  if (list.some((permission) =>
    permission === 'view_sales_crm'
    || permission.startsWith('commercial.')
    || permission.startsWith('page.commercial.')
    || permission.startsWith('button.commercial.'),
  )) {
    out.add('view_sales_crm');
    out.add('commercial.view');
    out.add('page.commercial.tenders.view');
    out.add('page.commercial.tenders.dashboard.view');
    out.add('page.commercial.tenders.opportunities.view');
  }
  if (list.some((permission) => {
    if (permission === 'finance.payments.self' || permission.startsWith('finance.payments.')) return false;
    return permission === 'finance'
      || permission.startsWith('finance.')
      || permission === 'view_finance_accounting'
      || permission === 'view_finance_intelligence'
      || permission.startsWith('budget.')
      || permission.startsWith('treasury.');
  })) {
    out.add('finance.view');
    out.add('view_finance_intelligence');
    out.add('view_finance_accounting');
  }

  if (list.some((permission) => permission.startsWith('page.document-management.') || permission === 'documents' || permission.startsWith('documents.'))) {
    out.add('view_document_management');
    out.add('documents.view');
  }

  return Array.from(out);
};
