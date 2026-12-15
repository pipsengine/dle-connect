import { NextResponse } from 'next/server';
import { effectivePermissionsForUser } from '@/lib/auth/access-control-store';
import { readAccountRecoveryDirectory, readLoginHistory, readUsers, updateUser, type LoginHistory } from '@/lib/auth/auth-store';
import { accountMatchesQuery } from '@/lib/it-support/account-recovery-search';
import { hasPermission } from '@/lib/auth/permission-match';
import { isSuperActor } from '@/lib/auth/role-delegation';
import { AUTH_COOKIE, verifySessionToken } from '@/lib/auth/session';
import { sendPasswordResetEmail, type MailSendResult } from '@/lib/mail-service';
import { resolveWorkflowLinkOriginFromRequest } from '@/lib/public-app-url';

const tokenFrom = (request: Request) =>
  request.headers.get('cookie')?.split(';').map((item) => item.trim()).find((item) => item.startsWith(`${AUTH_COOKIE}=`))?.split('=').slice(1).join('=');

const RECOVERY_PERMISSIONS = [
  'it.account-recovery.view',
  'it.account-recovery.edit',
  'page.it-support.account-recovery.view',
  'admin.users.edit',
  'admin.users.view',
  'security.*',
  'it.*',
];

const canRecover = (permissions: string[]) =>
  permissions.includes('*')
  || RECOVERY_PERMISSIONS.some((permission) => hasPermission(permissions, permission));

const canMutateRecovery = (permissions: string[]) =>
  permissions.includes('*')
  || hasPermission(permissions, 'it.account-recovery.edit')
  || hasPermission(permissions, 'admin.users.edit')
  || hasPermission(permissions, 'security.*')
  || hasPermission(permissions, 'it.*');

const authorize = async (request: Request) => {
  const raw = tokenFrom(request);
  const session = await verifySessionToken(raw ? decodeURIComponent(raw) : '');
  if (!session) return { error: NextResponse.json({ status: 'error', error: 'Unauthenticated' }, { status: 401 }) };
  const superActor = isSuperActor(session);
  const permissions = superActor ? ['*'] : await effectivePermissionsForUser(session.sub, session.roles);
  if (!superActor && !canRecover(permissions)) {
    return { error: NextResponse.json({ status: 'error', error: 'Forbidden. You need IT Account Recovery or User Administration rights.' }, { status: 403 }) };
  }
  return { session: { ...session, permissions } };
};

const accountIssues = (user: Awaited<ReturnType<typeof readUsers>>[number]) => {
  const issues: string[] = [];
  if (user.status === 'Locked' || (user.lockedUntil && new Date(user.lockedUntil) > new Date())) issues.push('Locked');
  if (user.status === 'Disabled' || user.disabledAt) issues.push('Disabled');
  if (user.status === 'Inactive') issues.push('Inactive');
  if (user.failedAttempts > 0) issues.push(`${user.failedAttempts} failed login attempt(s)`);
  if (user.passwordResetRequired || user.status === 'Password Reset Required') issues.push('Password reset required');
  if (user.firstLoginRequired || user.status === 'Pending First Login') issues.push('Pending first login / password change');
  if (user.deleted) issues.push('Marked deleted');
  return issues;
};

const passwordResetEmailNote = (mail: MailSendResult) => {
  if (mail.sent) return 'Notification email sent to the employee.';
  return `Notification email could not be sent${mail.reason ? `: ${mail.reason}` : '.'}`;
};

const recentHistoryByUsername = (history: LoginHistory[]) => {
  const grouped = new Map<string, LoginHistory[]>();
  for (const item of history) {
    const key = String(item.username || '').toLowerCase();
    const bucket = grouped.get(key);
    if (!bucket) {
      grouped.set(key, [item]);
      continue;
    }
    if (bucket.length < 8) bucket.push(item);
  }
  return grouped;
};

export async function GET(request: Request) {
  const auth = await authorize(request);
  if (auth.error) return auth.error;
  try {
    const url = new URL(request.url);
    const q = String(url.searchParams.get('q') || '').trim();
    const issuesOnly = url.searchParams.get('issuesOnly') !== '0';
    const users = await readAccountRecoveryDirectory();
  const historyByUser = recentHistoryByUsername(await readLoginHistory());
  const enriched = users
    .map((user) => {
      const issues = accountIssues(user);
      const recentHistory = historyByUser.get(user.username.toLowerCase()) || [];
      return {
        id: user.id,
        username: user.username,
        employeeCode: user.employeeCode,
        employeeId: user.employeeId,
        fullName: user.fullName,
        surname: user.surname,
        email: user.email,
        department: user.department,
        unit: user.unit,
        jobTitle: user.jobTitle,
        status: user.status,
        roles: user.roles,
        firstLoginRequired: user.firstLoginRequired,
        passwordResetRequired: user.passwordResetRequired,
        failedAttempts: user.failedAttempts,
        lockedUntil: user.lockedUntil,
        lastLoginAt: user.lastLoginAt,
        issues,
        recentHistory,
      };
    })
    .filter((user) => {
      if (q) return accountMatchesQuery(user, q);
      if (issuesOnly && !user.issues.length) return false;
      return true;
    })
    .sort((a, b) => b.issues.length - a.issues.length || a.username.localeCompare(b.username));

  return NextResponse.json({
    status: 'success',
    data: {
      users: enriched,
      summary: {
        total: users.length,
        withIssues: users.filter((user) => accountIssues(user).length).length,
        locked: users.filter((user) => user.status === 'Locked' || (user.lockedUntil && new Date(user.lockedUntil) > new Date())).length,
        disabled: users.filter((user) => user.status === 'Disabled').length,
        passwordFlags: users.filter((user) => user.passwordResetRequired || user.firstLoginRequired).length,
      },
    },
  });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to load the live staff register.';
    return NextResponse.json({ status: 'error', error: message }, { status: 503 });
  }
}

export async function POST(request: Request) {
  const auth = await authorize(request);
  if (auth.error) return auth.error;
  if (!canMutateRecovery(auth.session?.permissions || [])) {
    return NextResponse.json({ status: 'error', error: 'Forbidden. You need IT Account Recovery edit rights.' }, { status: 403 });
  }
  try {
    const body = await request.json().catch(() => ({})) as {
      userId?: string;
      username?: string;
      action?: 'recover-account' | 'unlock' | 'activate' | 'reset-password';
      resetPassword?: boolean;
      clearPasswordFlags?: boolean;
    };
    const users = await readUsers();
    const target = users.find((user) => user.id === body.userId)
      || users.find((user) => user.username.toLowerCase() === String(body.username || '').trim().toLowerCase())
      || users.find((user) => user.employeeCode?.toLowerCase() === String(body.username || '').trim().toLowerCase());
    if (!target) {
      return NextResponse.json({ status: 'error', error: 'User account was not found. Search by username or employee code.' }, { status: 404 });
    }

    const action = body.action || 'recover-account';
    const payload = {
      resetPassword: Boolean(body.resetPassword),
      clearPasswordFlags: body.clearPasswordFlags !== false,
    };
    const updated = await updateUser(
      target.id,
      action,
      payload,
      request.headers,
      auth.session?.username || 'IT Support',
      auth.session,
    );
    const issues = accountIssues(updated as typeof target);

    const shouldNotifyReset = action === 'reset-password'
      || (action === 'recover-account' && Boolean(body.resetPassword));
    let notification: MailSendResult | null = null;
    if (shouldNotifyReset) {
      notification = await sendPasswordResetEmail({
        recipientName: updated.fullName || updated.username,
        recipientEmail: updated.email,
        username: updated.username,
        employeeCode: updated.employeeCode || updated.employeeId,
        actorName: auth.session?.username || 'IT Support',
        baseUrl: resolveWorkflowLinkOriginFromRequest(request),
      });
    }

    const baseMessage = issues.length
      ? `Recovery applied. Remaining notes: ${issues.join(', ')}.`
      : `Account ${updated.username} is clear for login.`;
    const message = shouldNotifyReset
      ? `${action === 'reset-password' ? 'Password reset applied.' : baseMessage} ${passwordResetEmailNote(notification!)}`
      : baseMessage;

    return NextResponse.json({
      status: 'success',
      data: {
        user: updated,
        issues,
        notification,
        message,
      },
    });
  } catch (error) {
    return NextResponse.json({ status: 'error', error: error instanceof Error ? error.message : 'Unable to recover account.' }, { status: 400 });
  }
}
