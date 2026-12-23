import { NextRequest, NextResponse } from 'next/server';
import { AUTH_COOKIE, clearAuthCookieOptions, isPublicPath, verifySessionToken } from '@/lib/auth/session';
import { canAccessRoute } from '@/lib/access/route-access';
import { portalVisitorPathAllowed } from '@/lib/auth/portal-users';
import { deriveHrisRole } from '@/lib/hris-access';
import { resolveAccessPermissions } from '@/lib/auth/resolve-access-session';
import { isSuperActor } from '@/lib/auth/role-delegation';
import {
  isWorkforcePortalExceptionPath,
  isWorkforcePortalPath,
  WORKFORCE_PORTAL_ENABLED,
} from '@/lib/workforce-portal-availability';

const denied = (request: NextRequest, status = 403) => {
  if (request.nextUrl.pathname.startsWith('/api')) {
    const response = NextResponse.json({ status: 'error', error: status === 401 ? 'Unauthenticated' : 'Forbidden' }, { status });
    response.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    if (status === 401) response.cookies.set(AUTH_COOKIE, '', clearAuthCookieOptions(request));
    return response;
  }
  const url = request.nextUrl.clone();
  url.pathname = status === 401 ? '/login' : '/access-denied';
  if (status === 401) url.searchParams.set('next', request.nextUrl.pathname + request.nextUrl.search);
  const response = NextResponse.redirect(url);
  response.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  if (status === 401) response.cookies.set(AUTH_COOKIE, '', clearAuthCookieOptions(request));
  return response;
};

/**
 * Resolve route permissions without HTTP self-fetch.
 * JWT omits permissions for cookie size — seed from roles in-process.
 * Live Access Control Centre grants are applied by /api/auth/me on the client.
 */
const resolveMiddlewarePermissions = (session: Awaited<ReturnType<typeof verifySessionToken>>) => {
  if (!session) return [] as string[];
  return resolveAccessPermissions(session);
};

export async function middleware(request: NextRequest) {
  try {
    const { pathname } = request.nextUrl;
    const hostname = request.nextUrl.hostname.toLowerCase();
    if (hostname === '0.0.0.0' || hostname === '::' || hostname === '[::]') {
      const url = request.nextUrl.clone();
      url.hostname = 'localhost';
      return NextResponse.redirect(url, 307);
    }
    if (pathname.startsWith('/change-password')) {
      const session = await verifySessionToken(request.cookies.get(AUTH_COOKIE)?.value);
      if (session?.isGlobalAdmin || (session && !session.firstLoginRequired && !session.passwordResetRequired)) {
        const url = request.nextUrl.clone();
        url.pathname = '/';
        url.search = '';
        return NextResponse.redirect(url);
      }
    }
    if (isPublicPath(pathname)) return NextResponse.next();

    const session = await verifySessionToken(request.cookies.get(AUTH_COOKIE)?.value);
    if (!session) return denied(request, 401);

    if (!session.isGlobalAdmin && (session.firstLoginRequired || session.passwordResetRequired) && !pathname.startsWith('/change-password') && !pathname.startsWith('/api/auth/change-password')) {
      if (pathname.startsWith('/api')) {
        return NextResponse.json({ status: 'error', error: 'Password change required' }, { status: 401 });
      }
      const url = request.nextUrl.clone();
      url.pathname = '/change-password';
      url.searchParams.set('next', pathname + request.nextUrl.search);
      return NextResponse.redirect(url);
    }

    if (session.accountKind === 'portal' && !portalVisitorPathAllowed(pathname)) {
      return denied(request, 403);
    }

    const roles = session.roles;
    const permissions = resolveMiddlewarePermissions(session);

    if (!WORKFORCE_PORTAL_ENABLED && isWorkforcePortalPath(pathname) && !isWorkforcePortalExceptionPath(pathname)) {
      if (pathname.startsWith('/api')) {
        return NextResponse.json(
          { status: 'error', error: 'Workforce Portal is temporarily unavailable.' },
          { status: 503 },
        );
      }
      if (pathname !== '/workforce-portal') {
        const url = request.nextUrl.clone();
        url.pathname = '/workforce-portal';
        url.search = '';
        return NextResponse.redirect(url);
      }
    }

    if (
      (!pathname.startsWith('/api')
        || pathname.startsWith('/api/hris')
        || pathname.startsWith('/api/it-support')
        || pathname.startsWith('/api/procurement')
        || pathname.startsWith('/api/projects-engineering')
        || pathname.startsWith('/api/commercial')
        || pathname.startsWith('/api/galvanizing')
        || pathname.startsWith('/api/document-management'))
      && !canAccessRoute({ ...session, permissions }, pathname)
    ) {
      return denied(request, 403);
    }

    const requestHeaders = new Headers(request.headers);
    requestHeaders.set('x-auth-sub', session.sub || '');
    requestHeaders.set('x-auth-user', session.username || '');
    requestHeaders.set('x-auth-roles', roles.join(','));
    requestHeaders.set('x-auth-permissions', permissions.join(','));
    requestHeaders.set('x-auth-global-admin', session.isGlobalAdmin || isSuperActor(session) ? '1' : '0');
    requestHeaders.set('x-auth-employee-code', session.employeeCode || '');
    requestHeaders.set('x-auth-employee-id', session.employeeId || '');
    requestHeaders.set('x-auth-department', session.department || '');
    requestHeaders.set('x-auth-unit', session.unit || '');
    requestHeaders.set('x-hris-actor', session.fullName || session.username || 'HRIS User');
    if (!requestHeaders.get('x-hris-role')) {
      requestHeaders.set('x-hris-role', deriveHrisRole(roles));
    }

    const response = NextResponse.next({ request: { headers: requestHeaders } });
    response.headers.set('x-auth-user', session.username || '');
    response.headers.set('x-auth-roles', roles.join(','));
    response.headers.set('x-auth-global-admin', session.isGlobalAdmin ? '1' : '0');
    if (!pathname.startsWith('/api/auth') && !pathname.startsWith('/_next')) {
      response.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      response.headers.set('Pragma', 'no-cache');
      response.headers.set('Expires', '0');
    }
    return response;
  } catch (error) {
    console.error('[middleware] request failed', error);
    const detail = error instanceof Error ? error.message : String(error);
    if (request.nextUrl.pathname.startsWith('/api')) {
      return NextResponse.json({ status: 'error', error: 'Internal Server Error', detail: process.env.NODE_ENV === 'development' ? detail : undefined }, { status: 500 });
    }
    const body = process.env.NODE_ENV === 'development'
      ? `Internal Server Error\n\n${detail}\n\nTry: npm run dev:3020:restart`
      : 'Internal Server Error';
    return new NextResponse(body, { status: 500 });
  }
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|_next/webpack-hmr|favicon.ico|brand/).*)'],
};
