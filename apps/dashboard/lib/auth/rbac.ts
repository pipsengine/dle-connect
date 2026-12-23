import { DOCUMENT_PAGE, DOCUMENT_PORTAL_VIEW, DOCUMENT_PORTAL_WORK } from '@/lib/auth/document-portal-access';
import { PLATFORM_WITHOUT_HRIS_PERMISSIONS } from '@/lib/auth/platform-access';

export const actions = ['view', 'create', 'edit', 'delete', 'submit', 'approve', 'reject', 'export', 'import', 'configure', 'audit'] as const;

export const enterpriseRoles = [
  'Super Administrator',
  'Admin',
  'System Administrator',
  'Application Administrator',
  'Security Administrator',
  'Audit Administrator',
  'Integration Administrator',
  'Executive User',
  'Department Head',
  'Manager',
  'Supervisor',
  'Employee',
  'Auditor',
  'Read-Only User',
  'HR Administrator',
  'HR Manager',
  'HR Director',
  'HR Officer',
  'Recruitment Officer',
  'Onboarding Officer',
  'Offboarding Officer',
  'Employee Records Officer',
  'Payroll Administrator',
  'Payroll Officer',
  'Payroll Supervisor',
  'Payroll Approver',
  'Payroll Auditor',
  'Finance Payroll Reviewer',
  'Finance Administrator',
  'Finance Manager',
  'Finance Controller',
  'CFO',
  'Executive Director',
  'Executive Management',
  'GM Commercial',
  'GM Operations',
  'Accountant',
  'Accounts Payable Officer',
  'Accounts Receivable Officer',
  'Budget Officer',
  'Treasury Officer',
  'Procurement Administrator',
  'Procurement Officer',
  'Procurement Manager',
  'Vendor Manager',
  'Purchase Request Approver',
  'Project Administrator',
  'Project Manager',
  'Project Engineer',
  'Project Planner',
  'Project Cost Controller',
  'Operations Manager',
  'Operations Officer',
  'Cost Control Officer',
  'Asset Administrator',
  'Maintenance Manager',
  'Maintenance Planner',
  'Maintenance Technician',
  'Asset Custodian',
  'HSE Administrator',
  'HSE Manager',
  'HSE Officer',
  'Incident Investigator',
  'Compliance Reviewer',
  'Quality Administrator',
  'Quality Manager',
  'Quality Inspector',
  'NCR Reviewer',
  'Corrective Action Owner',
  'Inventory Administrator',
  'Store Manager',
  'Store Officer',
  'Inventory Controller',
  'Stock Approver',
  'Fleet Administrator',
  'Fleet Manager',
  'Logistics Officer',
  'Driver Supervisor',
  'Vehicle Custodian',
  'IT Administrator',
  'IT Support Officer',
  'Service Desk Agent',
  'Infrastructure Officer',
  'Application Support Officer',
  'Document Administrator',
  'Document Controller',
  'Document Reviewer',
  'Document Approver',
  'Document Viewer',
  'Visitor Reception',
  'Visitor Security',
] as const;

export type EnterpriseRole = typeof enterpriseRoles[number];

export type RoleDefinition = {
  name: EnterpriseRole;
  category: string;
  permissions: string[];
  description: string;
};

const crud = (module: string) => actions.map((action) => `${module}.${action}`);
const read = (module: string) => [`${module}.view`, `${module}.export`];

const financeBankFinancePerms = [
  'page.payroll.management.bank-finance.view',
  'reports.payroll.bank-schedule.view',
  'reports.payroll.bank-schedule.export',
  'button.payroll.post.view',
  'button.payroll.post.post',
  'payroll.workflow.finance-review.view',
  'payroll.workflow.finance-review.approve',
  'finance.view',
  'finance.export',
];

const telephoneAllowanceViewPerms = [
  'telephone-allowance.view',
  'page.it-support.telephone-allowance.view',
];
/** Prepare/import are Global Super Admin only — do not grant via role baselines. */
const telephoneAllowanceHrReviewPerms = [
  ...telephoneAllowanceViewPerms,
  'telephone-allowance.hr-review',
];
const telephoneAllowanceHrApprovePerms = [
  ...telephoneAllowanceViewPerms,
  'telephone-allowance.hr-approve',
];
const telephoneAllowanceMdPerms = [
  ...telephoneAllowanceViewPerms,
  'telephone-allowance.md-approve',
];
const telephoneAllowanceCfoPerms = [
  ...telephoneAllowanceViewPerms,
  'telephone-allowance.cfo-authorize',
];
const telephoneAllowanceTreasuryPerms = [
  ...telephoneAllowanceViewPerms,
  'telephone-allowance.treasury',
  'telephone-allowance.export',
];

/** Shared grants so every payroll approval-stage role can open Pay Setup / salary review. */
const payrollSalaryReviewPerms = [
  'page.hris.payroll.salary-management.view',
  'page.hris.payroll.salary-structure.view',
  'page.hris.payroll.employee-salary-setup.view',
  'page.hris.payroll.approval.view',
  'page.payroll.management.approval.view',
  'hris.view',
];

/** Process Payroll / Bank & Finance pages — payroll.view must not open these on its own. */
const payrollOperatorPagePerms = [
  'page.payroll.management.view',
  'page.payroll.management.bank-finance.view',
  'reports.payroll.bank-schedule.view',
];

const payrollHrReviewPerms = [
  ...payrollSalaryReviewPerms,
  'payroll.workflow.hr-review.view',
  'payroll.workflow.hr-review.approve',
];

const payrollFinanceReviewPerms = [
  ...payrollSalaryReviewPerms,
  'payroll.workflow.finance-review.view',
  'payroll.workflow.finance-review.approve',
];

const payrollCfoReviewPerms = [
  ...payrollSalaryReviewPerms,
  'page.payroll.management.bank-finance.view',
  'reports.payroll.bank-schedule.view',
  'payroll.workflow.cfo-approval.view',
  'payroll.workflow.cfo-approval.approve',
];

const payrollMdReviewPerms = [
  ...payrollSalaryReviewPerms,
  'page.payroll.management.bank-finance.view',
  'reports.payroll.bank-schedule.view',
  'payroll.workflow.md-approval.view',
  'payroll.workflow.md-approval.approve',
];

const performanceHrPerms = [
  'hris.view',
  'hris.performance-management',
  'page.hris.performance-management.view',
  'performance.view',
  'performance.cycles',
  'performance.objectives',
  'performance.reviews',
  'performance.calibration',
  'performance.appeals',
  'performance.probation',
];

const role = (name: EnterpriseRole, category: string, permissions: string[], description: string): RoleDefinition => ({
  name,
  category,
  permissions: Array.from(new Set(permissions)),
  description,
});

const platformWithoutHris = [...PLATFORM_WITHOUT_HRIS_PERMISSIONS];
const galvanizingView = ['operations.galvanizing.view'] as const;
const galvanizingFloor = ['operations.galvanizing.view', 'operations.galvanizing.intake', 'operations.galvanizing.production'] as const;
const galvanizingGm = ['operations.galvanizing.view', 'operations.galvanizing.release', 'operations.galvanizing.dispatch', 'operations.galvanizing.scrap'] as const;
const galvanizingQc = ['operations.galvanizing.view', 'operations.galvanizing.qc'] as const;
const galvanizingQcLead = ['operations.galvanizing.view', 'operations.galvanizing.qc', 'operations.galvanizing.release', 'operations.galvanizing.scrap'] as const;
const galvanizingStores = ['operations.galvanizing.view', 'operations.galvanizing.inventory', 'operations.galvanizing.dispatch'] as const;

export const roleDefinitions: RoleDefinition[] = [
  role('Super Administrator', 'Global / System', ['*'], 'Unrestricted emergency system administration including HRIS.'),
  role('Admin', 'Global / System', platformWithoutHris, 'Full platform administration across DLE Connect modules except HRIS / HR Management. Only Super Administrators may access HRIS.'),
  role('System Administrator', 'Global / System', platformWithoutHris, 'System and platform operations across all modules except HRIS / HR Management. Only Super Administrators may access HRIS.'),
  role('Application Administrator', 'Global / System', ['admin.*', 'hris.*', 'workflow.*'], 'Application configuration and module administration.'),
  role('Security Administrator', 'Global / System', ['security.*', 'admin.users.view', 'admin.users.edit', 'audit.view', 'page.admin.user-sessions.view', 'button.admin.user-sessions.disconnect', 'button.admin.user-sessions.remove', 'it.account-recovery.view', 'it.account-recovery.edit', 'page.it-support.account-recovery.view', 'it.other-users.view', 'it.other-users.edit', 'page.it-support.other-users.view'], 'Identity, session, lockout, MFA, and access control operations.'),
  role('Audit Administrator', 'Global / System', ['audit.*', 'admin.roles.view', 'admin.users.view'], 'Security and compliance audit administration.'),
  role('Integration Administrator', 'Global / System', ['integration.*', 'admin.roles.view', 'audit.view'], 'ERP, AD, SSO, API, and service integration administration.'),
  role('Executive User', 'General Enterprise', ['enterprise.view', 'dashboard.view', 'reports.view', 'reports.export', 'hris.view', 'operations.view', 'operations.dashboard.view', 'operations.reports.view', 'workflow.approve', 'procurement.view', 'procurement.approve', 'procurement.reject', ...payrollMdReviewPerms, ...telephoneAllowanceMdPerms], 'Executive dashboard, reports, MD/CEO payroll salary review, and purchase requisition / SSJ approval.'),
  role('Department Head', 'General Enterprise', ['hris.view', 'employees.view', 'workflow.approve', 'reports.view', 'operations.view', 'operations.allocation.view', 'operations.dashboard.view', 'finance.payments.self', 'offboarding.clearance.approve', 'page.hris.time-and-logs.timesheet-approval.view', 'page.hris.time-and-logs.timesheet-entry.view', 'timesheet.approve', 'operations.timesheets.approve'], 'Department-level visibility and approvals.'),
  role('Manager', 'General Enterprise', ['hris.view', 'employees.view', 'workflow.approve', 'leave.approve', 'timesheet.approve', 'timesheet.supervisor.approve', 'page.hris.time-and-logs.timesheet-approval.view', 'page.hris.time-and-logs.timesheet-entry.view', 'operations.view', 'operations.timesheets.approve', 'operations.timesheets.submit', 'operations.allocation.view', 'finance.payments.self', 'offboarding.clearance.approve'], 'Team management and approvals, including purchase requisitions waiting on the line manager.'),
  role('Supervisor', 'General Enterprise', ['hris.view', 'employees.view', 'timesheet.submit', 'timesheet.approve', 'timesheet.supervisor.approve', 'timesheet.supervisor.reject', 'timesheet.supervisor.return', 'page.hris.time-and-logs.timesheet-approval.view', 'page.hris.time-and-logs.timesheet-entry.view', 'attendance.view', 'operations.view', 'operations.timesheets.submit', 'operations.timesheets.approve', 'operations.daily-reports.create', 'finance.payments.self', 'offboarding.clearance.approve', ...galvanizingFloor], 'Supervisor timesheet, attendance, and galvanizing floor review.'),
  role('Employee', 'General Enterprise', ['ess.view', 'profile.view', 'leave.submit', 'payroll.payslip.view', 'finance.payments.self'], 'Employee self-service access including own payment requests.'),
  role('Auditor', 'General Enterprise', ['audit.view', 'reports.view', 'reports.export', ...telephoneAllowanceViewPerms], 'Read-oriented compliance review.'),
  role('Read-Only User', 'General Enterprise', ['enterprise.view', 'hris.view', 'reports.view'], 'Read-only enterprise visibility.'),
  role('HR Administrator', 'HRIS', ['hris.*', 'employees.*', 'leave.*', 'workflow.*', 'offboarding.*', 'payroll.view', 'page.hris.management.view', 'performance.admin', 'timesheet.period.view', 'timesheet.period.manage', 'page.timesheet.management.periods.view', ...performanceHrPerms, ...payrollHrReviewPerms, ...telephoneAllowanceHrReviewPerms, ...telephoneAllowanceHrApprovePerms], 'Full HRIS administration including payroll salary review.'),
  role('HR Manager', 'HRIS', ['hris.view', ...crud('employees'), ...crud('leave'), 'workflow.approve', 'reports.view', 'reports.export', 'performance.admin', 'timesheet.period.view', 'timesheet.period.manage', 'page.timesheet.management.periods.view', ...performanceHrPerms, ...payrollHrReviewPerms, ...telephoneAllowanceHrReviewPerms, ...telephoneAllowanceHrApprovePerms, 'offboarding.*'], 'HR management, payroll HR approval, and salary review.'),
  role('HR Director', 'HRIS', ['hris.view', ...crud('employees'), ...crud('leave'), 'workflow.approve', 'reports.view', 'reports.export', 'performance.admin', 'timesheet.period.view', 'timesheet.period.manage', 'page.timesheet.management.periods.view', ...performanceHrPerms, ...payrollHrReviewPerms, ...telephoneAllowanceHrReviewPerms, ...telephoneAllowanceHrApprovePerms, 'offboarding.*'], 'HR director payroll approval and salary review.'),
  role('HR Officer', 'HRIS', ['hris.view', 'employees.view', 'employees.create', 'employees.edit', 'leave.view', 'leave.edit', 'reports.view', 'timesheet.period.view', 'timesheet.period.manage', 'page.timesheet.management.periods.view', ...performanceHrPerms, ...telephoneAllowanceHrReviewPerms, 'offboarding.*'], 'HR operations and records maintenance.'),
  role('Recruitment Officer', 'HRIS', ['recruitment.*', 'employees.view', 'onboarding.submit', 'hris.view', 'timesheet.period.view', 'timesheet.period.manage', 'page.timesheet.management.periods.view', ...performanceHrPerms], 'Recruitment and hiring workflows.'),
  role('Onboarding Officer', 'HRIS', ['onboarding.*', 'employees.view', 'employees.edit', 'hris.view', 'timesheet.period.view', 'timesheet.period.manage', 'page.timesheet.management.periods.view', ...performanceHrPerms], 'Onboarding and employee setup.'),
  role('Offboarding Officer', 'HRIS', ['offboarding.*', 'employees.view', 'employees.edit', 'hris.view', 'timesheet.period.view', 'timesheet.period.manage', 'page.timesheet.management.periods.view', ...performanceHrPerms], 'Exit management and offboarding.'),
  role('Employee Records Officer', 'HRIS', ['employees.view', 'employees.create', 'employees.edit', 'documents.view', 'documents.edit', 'hris.view', 'timesheet.period.view', 'timesheet.period.manage', 'page.timesheet.management.periods.view', ...performanceHrPerms, 'offboarding.view'], 'Employee records and document control.'),
  role('Payroll Administrator', 'Payroll', ['payroll.*', 'hris.view', 'employees.view', 'employees.edit', 'employees.create', 'page.hris.management.view', 'page.hris.employees.employee-profile.view', 'page.hris.employees.employee-directory.view', 'button.payroll.post.view', ...payrollOperatorPagePerms], 'Full payroll administration including employee payroll setup.'),
  role('Payroll Officer', 'Payroll', ['payroll.view', 'payroll.create', 'payroll.edit', 'payroll.export', 'payroll.payslip.view', ...payrollSalaryReviewPerms, ...payrollOperatorPagePerms], 'Payroll processing operations and salary setup.'),
  role('Payroll Supervisor', 'Payroll', ['payroll.view', 'payroll.create', 'payroll.edit', 'payroll.approve', 'payroll.export', ...payrollSalaryReviewPerms, ...payrollOperatorPagePerms], 'Payroll supervision, processing, and salary review.'),
  role('Payroll Approver', 'Payroll', ['payroll.view', 'payroll.approve', 'payroll.reject', ...payrollSalaryReviewPerms], 'Payroll approval authority with salary review access.'),
  role('Payroll Auditor', 'Payroll', ['payroll.view', 'payroll.audit', 'audit.view', 'reports.export', ...payrollSalaryReviewPerms], 'Payroll audit and salary review access.'),
  role('Finance Payroll Reviewer', 'Payroll', [...financeBankFinancePerms, ...payrollFinanceReviewPerms, 'payroll.approve', 'payroll.reject'], 'Finance-side bank schedule, journal posting, payroll approval, and salary review.'),
  role('Finance Manager', 'Finance', [...financeBankFinancePerms, ...payrollFinanceReviewPerms, 'finance.view', 'finance.approve', 'finance.posting.operate', 'view_finance_intelligence', 'reports.view'], 'Finance Intelligence management with payroll approval and salary review access.'),
  role('Finance Controller', 'Finance', [...financeBankFinancePerms, ...payrollFinanceReviewPerms, 'finance.view', 'finance.approve', 'finance.posting.operate', 'view_finance_intelligence', 'reports.view'], 'Finance controller payroll approval and salary review.'),
  role('Finance Administrator', 'Finance', ['finance.*', 'view_finance_intelligence', 'view_finance_accounting', 'finance.posting.operate', 'finance.treasury.operate', ...financeBankFinancePerms, ...payrollFinanceReviewPerms], 'Finance Intelligence administration with payroll salary review.'),
  role('CFO', 'Finance', [...payrollCfoReviewPerms, 'finance.view', 'finance.approve', 'view_finance_intelligence', 'reports.view', 'reports.export', ...telephoneAllowanceCfoPerms], 'CFO payroll approval and salary review.'),
  role('Executive Director', 'General Enterprise', [...payrollMdReviewPerms, 'enterprise.view', 'dashboard.view', 'reports.view', 'reports.export', 'workflow.approve', 'procurement.view', 'procurement.approve', 'procurement.reject', 'commercial.view', 'view_sales_crm', ...telephoneAllowanceMdPerms], 'Executive director payroll MD/CEO approval, salary review, purchase requisition / SSJ approval, and commercial tender management.'),
  role('Executive Management', 'General Enterprise', [...payrollMdReviewPerms, 'enterprise.view', 'dashboard.view', 'reports.view', 'reports.export', 'workflow.approve', 'procurement.view', 'procurement.approve', 'procurement.reject', 'commercial.view', 'view_sales_crm', ...telephoneAllowanceMdPerms], 'Executive management payroll MD/CEO approval, salary review, purchase requisition / SSJ approval, and commercial tender management.'),
  role('GM Commercial', 'Commercial', ['enterprise.view', 'dashboard.view', 'reports.view', 'workflow.approve', 'commercial.view', 'commercial.edit', 'commercial.create', 'view_sales_crm'], 'GM Commercial tender review, assignment, and first approval authority.'),
  role('GM Operations', 'Operations', ['enterprise.view', 'dashboard.view', 'reports.view', 'workflow.approve', 'operations.view', 'commercial.view', 'view_sales_crm', ...galvanizingGm], 'GM Operations visibility, galvanizing release, and commercial outcome notifications.'),
  role('Accountant', 'Finance', [...financeBankFinancePerms, 'finance.create', 'finance.edit', 'finance.posting.operate'], 'Accounting transactions and bank-and-finance payroll outputs.'),
  role('Accounts Payable Officer', 'Finance', ['finance.ap.view', 'finance.ap.create', 'finance.ap.edit'], 'Accounts payable operations.'),
  role('Accounts Receivable Officer', 'Finance', ['finance.ar.view', 'finance.ar.create', 'finance.ar.edit'], 'Accounts receivable operations.'),
  role('Budget Officer', 'Finance', ['budget.view', 'budget.create', 'budget.edit', 'budget.export'], 'Budget management.'),
  role('Treasury Officer', 'Finance', [...financeBankFinancePerms, 'treasury.view', 'treasury.create', 'treasury.edit', 'finance.treasury.operate', ...telephoneAllowanceTreasuryPerms], 'Treasury operations and bank payment outputs.'),
  role('Procurement Administrator', 'Procurement', ['procurement.*'], 'Procurement administration.'),
  role('Procurement Officer', 'Procurement', ['procurement.view', 'procurement.create', 'procurement.edit'], 'Procurement operations.'),
  role('Procurement Manager', 'Procurement', ['procurement.view', 'procurement.approve', 'procurement.export'], 'Procurement management.'),
  role('Vendor Manager', 'Procurement', ['vendor.view', 'vendor.create', 'vendor.edit', 'vendor.approve'], 'Vendor administration.'),
  role('Purchase Request Approver', 'Procurement', ['procurement.view', 'procurement.approve', 'procurement.reject'], 'Purchase request approvals.'),
  role('Project Administrator', 'Project', ['project.*'], 'Project module administration.'),
  role('Project Manager', 'Project', ['project.view', 'project.create', 'project.edit', 'project.approve', 'timesheet.approve', 'operations.view', 'operations.timesheets.approve', 'operations.production.view', 'operations.reports.view', ...galvanizingView], 'Project delivery and approvals.'),
  role('Project Engineer', 'Project', ['project.view', 'project.edit', 'timesheet.submit', 'operations.view', 'operations.daily-reports.create', 'operations.production.view'], 'Engineering project execution.'),
  role('Project Planner', 'Project', ['project.view', 'planning.view', 'planning.create', 'planning.edit', 'operations.view', 'operations.resource-planning.view', 'operations.resource-planning.edit'], 'Project planning.'),
  role('Project Cost Controller', 'Project', ['project.view', 'cost.view', 'cost.approve', 'timesheet.approve', 'operations.view', 'operations.cost-control.view', 'operations.timesheets.approve', 'operations.reports.view', ...galvanizingView], 'Project cost control.'),
  role('Operations Manager', 'Operations', ['operations.*', 'timesheet.approve', 'reports.view', 'reports.export'], 'Operations execution, workforce allocation, and production oversight.'),
  role('Operations Officer', 'Operations', ['operations.view', 'operations.timesheets.submit', 'operations.allocation.view', 'operations.daily-reports.create', 'operations.production.view', ...galvanizingFloor], 'Daily operations execution, galvanizing intake, and reporting.'),
  role('Cost Control Officer', 'Operations', ['operations.view', 'operations.cost-control.view', 'operations.timesheets.approve', 'operations.reports.view', 'cost.view', 'cost.approve', ...galvanizingView], 'Operations cost control and labor allocation review.'),
  role('Asset Administrator', 'EAM / CMMS', ['asset.*'], 'Asset administration.'),
  role('Maintenance Manager', 'EAM / CMMS', ['maintenance.view', 'maintenance.approve', 'asset.view'], 'Maintenance management.'),
  role('Maintenance Planner', 'EAM / CMMS', ['maintenance.view', 'maintenance.create', 'maintenance.edit'], 'Maintenance planning.'),
  role('Maintenance Technician', 'EAM / CMMS', ['maintenance.view', 'maintenance.submit', 'asset.view'], 'Maintenance execution.'),
  role('Asset Custodian', 'EAM / CMMS', ['asset.view', 'asset.submit'], 'Assigned asset custody.'),
  role('HSE Administrator', 'HSE', ['hse.*'], 'HSE administration.'),
  role('HSE Manager', 'HSE', ['hse.view', 'hse.approve', 'hse.export'], 'HSE management.'),
  role('HSE Officer', 'HSE', ['hse.view', 'hse.create', 'hse.edit'], 'HSE operations.'),
  role('Incident Investigator', 'HSE', ['incident.view', 'incident.create', 'incident.edit', 'incident.submit'], 'Incident investigation.'),
  role('Compliance Reviewer', 'HSE', ['compliance.view', 'compliance.approve', 'audit.view'], 'Compliance review.'),
  role('Quality Administrator', 'Quality', ['quality.*', ...galvanizingQcLead], 'Quality administration, including galvanizing inspection and scrap authority.'),
  role('Quality Manager', 'Quality', ['quality.view', 'quality.approve', 'quality.export', ...galvanizingQcLead], 'Quality management and galvanizing disposition.'),
  role('Quality Inspector', 'Quality', ['quality.view', 'quality.create', 'quality.edit', ...galvanizingQc], 'Inspection operations, including galvanizing QC.'),
  role('NCR Reviewer', 'Quality', ['ncr.view', 'ncr.approve', 'ncr.reject', ...galvanizingQc], 'NCR reviews, including galvanizing nonconformance.'),
  role('Corrective Action Owner', 'Quality', ['corrective-action.view', 'corrective-action.edit', 'corrective-action.submit'], 'Corrective action execution.'),
  role('Inventory Administrator', 'Inventory', ['inventory.*', ...galvanizingStores], 'Inventory administration, including galvanizing stock and dispatch.'),
  role('Store Manager', 'Inventory', ['inventory.view', 'inventory.approve', 'inventory.export', ...galvanizingStores], 'Store management, including galvanizing stock and dispatch.'),
  role('Store Officer', 'Inventory', ['inventory.view', 'inventory.create', 'inventory.edit', ...galvanizingStores], 'Store operations, including galvanizing stock and dispatch.'),
  role('Inventory Controller', 'Inventory', ['inventory.view', 'inventory.edit', 'inventory.audit'], 'Inventory control.'),
  role('Stock Approver', 'Inventory', ['inventory.view', 'inventory.approve', 'inventory.reject'], 'Stock approvals.'),
  role('Fleet Administrator', 'Logistics & Fleet', ['fleet.*'], 'Fleet administration.'),
  role('Fleet Manager', 'Logistics & Fleet', ['fleet.view', 'fleet.approve', 'fleet.export'], 'Fleet management.'),
  role('Logistics Officer', 'Logistics & Fleet', ['logistics.view', 'logistics.create', 'logistics.edit'], 'Logistics operations.'),
  role('Driver Supervisor', 'Logistics & Fleet', ['driver.view', 'driver.approve', 'fleet.view'], 'Driver supervision.'),
  role('Vehicle Custodian', 'Logistics & Fleet', ['fleet.view', 'fleet.submit'], 'Vehicle custody.'),
  role('IT Administrator', 'IT Support', ['it.*', 'it.assets.*', 'view_it_assets', 'it.account-recovery.view', 'it.account-recovery.edit', 'page.it-support.account-recovery.view', 'it.other-users.view', 'it.other-users.edit', 'page.it-support.other-users.view', 'page.admin.user-sessions.view', 'button.admin.user-sessions.disconnect', 'button.admin.user-sessions.remove', 'timesheet.period.view', 'timesheet.period.manage', 'page.timesheet.management.periods.view'], 'IT platform administration without global access-control rights.'),
  role('IT Support Officer', 'IT Support', ['it.view', 'it.create', 'it.edit', 'it.assets.view', 'it.assets.create', 'it.assets.edit', 'view_it_assets', 'it.account-recovery.view', 'it.account-recovery.edit', 'page.it-support.account-recovery.view', 'it.other-users.view', 'it.other-users.edit', 'page.it-support.other-users.view', 'page.admin.user-sessions.view', 'timesheet.period.view', 'timesheet.period.manage', 'page.timesheet.management.periods.view'], 'IT support operations.'),
  role('Service Desk Agent', 'IT Support', ['service-desk.view', 'service-desk.create', 'service-desk.edit', 'it.account-recovery.view', 'it.account-recovery.edit', 'page.it-support.account-recovery.view', 'it.other-users.view', 'it.other-users.edit', 'page.it-support.other-users.view', 'timesheet.period.view', 'timesheet.period.manage', 'page.timesheet.management.periods.view'], 'Service desk operations.'),
  role('Infrastructure Officer', 'IT Support', ['infrastructure.view', 'infrastructure.edit', 'timesheet.period.view', 'timesheet.period.manage', 'page.timesheet.management.periods.view'], 'Infrastructure support.'),
  role('Application Support Officer', 'IT Support', ['application-support.view', 'application-support.edit', 'timesheet.period.view', 'timesheet.period.manage', 'page.timesheet.management.periods.view'], 'Application support.'),
  role('Visitor Reception', 'Visitor Management', ['view_security', 'security.view', 'security.visitor.view', 'visitor.view'], 'Front desk visitor registration and check-in. Not an employee-directory account.'),
  role('Visitor Security', 'Visitor Management', ['view_security', 'security.view', 'security.visitor.view', 'visitor.view'], 'Site security visitor operations. Not an employee-directory account.'),
  role('Document Administrator', 'Document Management', ['documents.*', 'view_document_management', DOCUMENT_PAGE.company, DOCUMENT_PAGE.audit, DOCUMENT_PAGE.emailOutbox], 'Document management administration, including every record, the audit log, and the email outbox.'),
  role('Document Controller', 'Document Management', ['documents.view', 'documents.create', 'documents.edit', 'documents.configure', DOCUMENT_PAGE.audit, DOCUMENT_PAGE.emailOutbox], 'Document control, including the audit log and the email outbox.'),
  role('Document Reviewer', 'Document Management', ['documents.view', 'documents.approve', 'documents.reject'], 'Document review.'),
  role('Document Approver', 'Document Management', ['documents.view', 'documents.approve'], 'Document approval.'),
  role('Document Viewer', 'Document Management', ['documents.view'], 'Document viewing.'),
];

const NO_DOCUMENT_PORTAL = new Set(['Visitor Reception', 'Visitor Security']);
const DOCUMENT_VIEW_ONLY = new Set(['Read-Only User', 'Auditor', 'Document Viewer']);

const roleMap = new Map(roleDefinitions.map((item) => [item.name, item]));

export const permissionsForRoles = (roles: string[]) => {
  if (roles.includes('Super Administrator')) return ['*'];
  const seeded = Array.from(new Set(['enterprise.view', ...roles.flatMap((item) => roleMap.get(item as EnterpriseRole)?.permissions || [])]));
  const working = roles.filter((role) => role && !NO_DOCUMENT_PORTAL.has(role));
  if (!working.length) return seeded;
  const pack = working.every((role) => DOCUMENT_VIEW_ONLY.has(role)) ? DOCUMENT_PORTAL_VIEW : DOCUMENT_PORTAL_WORK;
  const audit = working.some((role) => role === 'Auditor' || role === 'Audit Administrator' || role === 'Document Controller' || role === 'Document Administrator');
  const outbox = working.some((role) => role === 'Document Controller' || role === 'Document Administrator');
  return Array.from(new Set([
    ...seeded,
    ...pack,
    ...(audit ? [DOCUMENT_PAGE.audit] : []),
    ...(outbox ? [DOCUMENT_PAGE.emailOutbox] : []),
  ]));
};

export const roleCategory = (roleName: string) => roleMap.get(roleName as EnterpriseRole)?.category || 'Custom';

export const defaultRoleForEmployee = (
  jobTitle: string,
  department: string,
  options?: { employeeCode?: string; employmentType?: string },
) => {
  const text = `${jobTitle} ${department} ${options?.employmentType || ''}`.toLowerCase();
  const code = String(options?.employeeCode || '').trim().toUpperCase();
  if (/^IT\d+/.test(code) || /industrial train|it student|intern|trainee|nysc/i.test(text)) return 'Employee';
  if (/\bcfo\b|chief financial officer/i.test(text)) return 'CFO';
  if (/managing director|chief executive|md\s*\/\s*ceo|\bmd\/ceo\b/i.test(text) || code === 'P0413') return 'Executive Director';
  if (/gm\s*commercial|general\s*manager[, ]+commercial/i.test(text)) return 'GM Commercial';
  if (/gm\s*operations|general\s*manager[, ]+operations/i.test(text)) return 'GM Operations';
  if (text.includes('payroll')) return 'Payroll Officer';
  if (/\bhr\b|human\s*resources/i.test(text)) return 'HR Officer';
  if (text.includes('finance') || text.includes('account')) return 'Accountant';
  if (text.includes('procurement') || text.includes('purchase')) return 'Procurement Officer';
  if (text.includes('hse') || text.includes('safety')) return 'HSE Officer';
  if (text.includes('quality') || text.includes('qc')) return 'Quality Inspector';
  if (/it administrator|systems administrator|system administrator|ict manager|network administrator/i.test(text)) return 'IT Administrator';
  if (text.includes('information technology') || text.includes('ict')) {
    if (/support|helpdesk|service desk/i.test(text)) return 'IT Support Officer';
    return 'IT Support Officer';
  }
  if (text.includes('manager') || text.includes('head')) return 'Manager';
  if (/\bsupervisor\b|\bforeman\b|site lead|site-lead/i.test(text)) return 'Supervisor';
  return 'Employee';
};
