import { NextRequest } from 'next/server';
import { AUTH_COOKIE, verifySessionToken } from '@/lib/auth/session';
import { withResolvedAccess } from '@/lib/auth/resolve-access-session';
import {
  canAccessProjectsEngineeringPortal,
  filterProjectsForSession,
} from '@/lib/access/projects-engineering-access';
import { listAllProjects } from '@/lib/projects-engineering/project-store';
import { canonicalProjectCode } from '@/lib/timesheet-entry-shared';
import { accessFromSession, type ManHourAccess } from '@/lib/project-man-hours/access';

export async function authorizeManHours(request: NextRequest): Promise<ManHourAccess | null> {
  const session = await verifySessionToken(request.cookies.get(AUTH_COOKIE)?.value);
  if (!session) return null;
  const resolved = await withResolvedAccess(session);
  if (!canAccessProjectsEngineeringPortal(resolved.permissions, resolved.isGlobalAdmin, resolved.roles, resolved.sub)) {
    return { view: false, cost: false, administer: false, projects: [], actor: resolved.fullName || '', userId: resolved.sub };
  }
  const projects = await listAllProjects().catch(() => []);
  const codes = [...new Set(filterProjectsForSession(resolved, projects).map((project) => canonicalProjectCode(project.code)).filter(Boolean))];
  return accessFromSession(resolved, codes);
}
