import type { SessionPayload } from '@/lib/auth/session';
import { hasAnyPermission } from '@/lib/auth/permission-match';
import { canViewEnterprisePortfolio, type ProjectsSessionIdentity } from '@/lib/access/projects-engineering-access';

export type ManHourPrincipal = ProjectsSessionIdentity & {
  sub?: string;
  fullName?: string;
  username?: string;
};

const roleText = (session: ManHourPrincipal | null | undefined) => (session?.roles || []).join(' ');

export const canSeeManHourCost = (session: ManHourPrincipal | null | undefined) => {
  if (!session) return false;
  if (session.isGlobalAdmin) return true;
  if (/cost control|finance|cfo|payroll|human resource|\bhr\b|project manager|super administrator/i.test(roleText(session))) return true;
  return hasAnyPermission(session.permissions || [], [
    'view_project_costs',
    'COST_CONTROL_VIEW',
    'COST_CONTROL_REPORT',
    'COST_CONTROL_VALIDATE',
    'cost.view',
    'cost.approve',
    'operations.cost-control.view',
  ]);
};

/** Sending the consolidated or correction mail is limited to Cost Control and the global administrator. */
export const canAdministerManHourMail = (session: ManHourPrincipal | null | undefined) => {
  if (!session) return false;
  if (session.isGlobalAdmin) return true;
  if (/cost control/i.test(roleText(session))) return true;
  return hasAnyPermission(session.permissions || [], [
    'COST_CONTROL_REPORT',
    'COST_CONTROL_VALIDATE',
    'operations.cost-control.view',
  ]);
};

export const isOrgWideManHourViewer = (session: ManHourPrincipal | null | undefined) => {
  if (!session) return false;
  if (canViewEnterprisePortfolio(session)) return true;
  return /cost control|finance|cfo|payroll|human resource|\bhr\b/i.test(roleText(session));
};

export const isActiveMailboxUser = (status: string) =>
  status === 'Active' || status === 'Password Reset Required' || status === 'Pending First Login';

export type ManHourAccess = {
  view: boolean;
  cost: boolean;
  administer: boolean;
  projects: string[] | null;
  actor: string;
  userId: string;
};

export const accessFromSession = (
  session: (SessionPayload & { permissions?: string[] }) | null,
  projectCodes: string[] | null,
): ManHourAccess => {
  if (!session) {
    return { view: false, cost: false, administer: false, projects: [], actor: '', userId: '' };
  }
  const principal: ManHourPrincipal = session;
  return {
    view: true,
    cost: canSeeManHourCost(principal),
    administer: canAdministerManHourMail(principal),
    projects: isOrgWideManHourViewer(principal) ? null : projectCodes || [],
    actor: session.fullName || session.username || 'Timesheet User',
    userId: session.sub,
  };
};
