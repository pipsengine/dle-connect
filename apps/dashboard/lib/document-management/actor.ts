import { NextRequest } from 'next/server';
import { effectivePermissionsForUser } from '@/lib/auth/access-control-store';
import { AUTH_COOKIE, verifySessionToken } from '@/lib/auth/session';
import { isSuperActor } from '@/lib/auth/role-delegation';
import type { DocumentActor } from '@/lib/document-management/repository';

/** Session plus the live Access Control grants, so a published change applies on the next request. */
export async function documentActorFrom(request: NextRequest): Promise<DocumentActor | null> {
  const session = await verifySessionToken(request.cookies.get(AUTH_COOKIE)?.value);
  if (!session) return null;
  const isGlobalAdmin = request.headers.get('x-auth-global-admin') === '1' || Boolean(session.isGlobalAdmin) || isSuperActor(session);
  if (isGlobalAdmin) return { session, permissions: ['*'], isGlobalAdmin: true };
  const headerPermissions = (request.headers.get('x-auth-permissions') || '').split(',').map((item) => item.trim()).filter(Boolean);
  const fallback = [...new Set([...headerPermissions, ...(session.permissions || [])])];
  const permissions = await effectivePermissionsForUser(session.sub, session.roles || []).catch(() => fallback);
  return { session, permissions: permissions.length ? permissions : fallback, isGlobalAdmin: false };
}
