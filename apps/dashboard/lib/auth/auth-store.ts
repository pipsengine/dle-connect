import { access, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import crypto from 'node:crypto';
import path from 'node:path';
import sql from 'mssql';
import { readDirectoryEmployees } from '@/lib/payroll-employee-source';
import { describeDleEnterpriseDatabase, dleEnterpriseLastPoolError, getDleEnterpriseDbPool, type DleEmployeeDirectoryRow } from '@/lib/dle-enterprise-db';
import { defaultRoleForEmployee, enterpriseRoles, permissionsForRoles, roleDefinitions } from '@/lib/auth/rbac';
import type { SessionPayload, SessionUser } from '@/lib/auth/session';
import { passwordPolicyErrors } from '@/lib/auth/session';
import { effectivePermissionsForRoles, effectivePermissionsForUser, effectivePermissionsForUsers } from '@/lib/auth/access-control-store';
import { withCorrespondenceParticipantPermission } from '@/lib/corporate-office/front-desk-access';
import { assertActorCanAssignRoles, canManageSuperAdministratorRole } from '@/lib/auth/role-delegation';
import {
  assertProtectedGlobalSuperAdminMutable,
  isProtectedGlobalSuperAdminIdentity,
  protectedGlobalSuperAdminRoles,
} from '@/lib/auth/protected-global-admin';
import { sanitizePersonDisplayName } from '@/lib/person-display-name';
import {
  isPortalAccount,
  isPortalVisitorRole,
  nextPortalUsername,
  PORTAL_ACCOUNT_KIND,
  type PortalVisitorRole,
} from '@/lib/auth/portal-users';

export type UserStatus = 'Active' | 'Inactive' | 'Disabled' | 'Locked' | 'Pending First Login' | 'Password Reset Required';

export type UserAccount = {
  id: string;
  username: string;
  employeeId: string;
  employeeCode: string;
  fullName: string;
  surname: string;
  email: string;
  department: string;
  unit: string;
  jobTitle: string;
  grade: string;
  location: string;
  employmentStatus: string;
  reportingManager: string;
  passwordHash: string;
  passwordSalt: string;
  status: UserStatus;
  roles: string[];
  permissions: string[];
  departmentAccess: string[];
  moduleAccess: string[];
  firstLoginRequired: boolean;
  passwordResetRequired: boolean;
  failedAttempts: number;
  lockedUntil: string | null;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
  disabledAt?: string | null;
  deleted?: boolean;
  /** Locked Global Super Administrator — unrestricted access; roles cannot be changed. */
  isGlobalAdmin?: boolean;
  /** Portal accounts sign in for visitor management and are not employee-directory records. */
  accountKind?: 'employee' | 'portal';
  phone?: string;
  organisation?: string;
};

export type SecurityAudit = {
  id: string;
  user: string;
  action: string;
  at: string;
  ipAddress: string;
  device: string;
  oldValue?: string | null;
  newValue?: string | null;
  performedBy: string;
};

export type LoginHistory = {
  id: string;
  userId: string;
  username: string;
  at: string;
  logoutAt?: string | null;
  ipAddress: string;
  device: string;
  status: 'Success' | 'Failed' | 'Blocked' | 'Logout';
  reason?: string;
};

type GlobalAdminState = {
  username: 'Admin';
  passwordHash: string;
  passwordSalt: string;
  firstLoginRequired: boolean;
  passwordResetRequired: boolean;
  failedAttempts: number;
  lockedUntil: string | null;
  lastLoginAt: string | null;
  updatedAt: string;
};

const resolveDashboardRoot = () => {
  if (process.env.DLE_AUTH_DATA_DIR) return path.dirname(path.dirname(process.env.DLE_AUTH_DATA_DIR));
  const cwd = process.cwd();
  const dashboardSuffix = path.join('apps', 'dashboard');
  return cwd.endsWith(dashboardSuffix) ? cwd : path.join(cwd, dashboardSuffix);
};

const DATA_DIR = process.env.DLE_AUTH_DATA_DIR || path.join(resolveDashboardRoot(), 'data', 'auth');
const USERS_PATH = path.join(DATA_DIR, 'users.json');
const AUDIT_PATH = path.join(DATA_DIR, 'security-audit.json');
const LOGIN_PATH = path.join(DATA_DIR, 'login-history.json');
const GLOBAL_ADMIN_PATH = path.join(DATA_DIR, 'global-admin.json');
const LOCKOUT_LIMIT = 5;
const LOCKOUT_MINUTES = 30;
const GLOBAL_ADMIN_KEY = 'Admin';

let authDbReady: Promise<sql.ConnectionPool | null> | null = null;

const nowIso = () => new Date().toISOString();
const compact = (value: unknown) => String(value || '').trim();
const lower = (value: unknown) => compact(value).toLowerCase();
const activeEmployee = (employee: DleEmployeeDirectoryRow) => !lower(employee.status).match(/exited|suspended|terminated|inactive|disabled|resigned|retired/);

const ensure = async () => {
  await mkdir(DATA_DIR, { recursive: true });
  for (const [file, fallback] of [[USERS_PATH, []], [AUDIT_PATH, []], [LOGIN_PATH, []]] as const) {
    try {
      await access(file);
    } catch {
      try {
        await writeFile(file, JSON.stringify(fallback, null, 2), 'utf8');
      } catch (error) {
        console.warn('[Auth] Local JSON store is not writable:', error instanceof Error ? error.message : error);
      }
    }
  }
};

const readJson = async <T,>(file: string, fallback: T): Promise<T> => {
  await ensure();
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
};

const authMirrorPath = (file: string) => {
  const normalizedFile = path.normalize(file);
  const deployedMarker = path.normalize(path.join('deployment', 'iis', 'site', 'apps', 'dashboard', 'data', 'auth'));
  const markerIndex = normalizedFile.toLowerCase().lastIndexOf(deployedMarker.toLowerCase());
  if (markerIndex === -1) return null;
  const repoRoot = normalizedFile.slice(0, markerIndex);
  const fileName = path.basename(normalizedFile);
  return path.join(repoRoot, 'apps', 'dashboard', 'data', 'auth', fileName);
};

const publishJson = async (file: string, content: string) => {
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, content, 'utf8');
  await rename(temp, file);
};

const writeJson = async (file: string, value: unknown) => {
  await ensure();
  const content = JSON.stringify(value, null, 2);
  const mirror = authMirrorPath(file);
  try {
    await publishJson(file, content);
  } catch (error) {
    if (mirror && path.normalize(mirror) !== path.normalize(file)) {
      try {
        await publishJson(mirror, content);
        return;
      } catch {
        // Fall through to the non-blocking warning below.
      }
    }
    console.warn('[Auth] Local JSON write skipped:', error instanceof Error ? error.message : error);
    return;
  }
  if (mirror && path.normalize(mirror) !== path.normalize(file)) {
    try {
      await publishJson(mirror, content);
    } catch {
      // The IIS runtime must remain writable even when the deployed repo mirror is read-only.
    }
  }
};

const ensureAuthDb = async () => {
  const pool = await getDleEnterpriseDbPool();
  if (!pool) return null;
  await pool.request().query(`
IF SCHEMA_ID(N'security') IS NULL EXEC(N'CREATE SCHEMA [security]');
IF OBJECT_ID(N'[security].[AuthUsers]', N'U') IS NULL
CREATE TABLE [security].[AuthUsers] (
  [UserId] NVARCHAR(120) NOT NULL CONSTRAINT [PK_AuthUsers] PRIMARY KEY,
  [Username] NVARCHAR(120) NOT NULL,
  [EmployeeCode] NVARCHAR(120) NULL,
  [EmployeeId] NVARCHAR(120) NULL,
  [Email] NVARCHAR(320) NULL,
  [UserJson] NVARCHAR(MAX) NOT NULL,
  [Deleted] BIT NOT NULL CONSTRAINT [DF_AuthUsers_Deleted] DEFAULT 0,
  [CreatedAt] DATETIME2(0) NOT NULL CONSTRAINT [DF_AuthUsers_CreatedAt] DEFAULT SYSUTCDATETIME(),
  [UpdatedAt] DATETIME2(0) NOT NULL CONSTRAINT [DF_AuthUsers_UpdatedAt] DEFAULT SYSUTCDATETIME(),
  CONSTRAINT [CK_AuthUsers_UserJson] CHECK (ISJSON([UserJson]) = 1)
);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_AuthUsers_Username' AND object_id = OBJECT_ID(N'[security].[AuthUsers]'))
CREATE INDEX [IX_AuthUsers_Username] ON [security].[AuthUsers]([Username]);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_AuthUsers_EmployeeCode' AND object_id = OBJECT_ID(N'[security].[AuthUsers]'))
CREATE INDEX [IX_AuthUsers_EmployeeCode] ON [security].[AuthUsers]([EmployeeCode]);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_AuthUsers_EmployeeId' AND object_id = OBJECT_ID(N'[security].[AuthUsers]'))
CREATE INDEX [IX_AuthUsers_EmployeeId] ON [security].[AuthUsers]([EmployeeId]);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_AuthUsers_Email' AND object_id = OBJECT_ID(N'[security].[AuthUsers]'))
CREATE INDEX [IX_AuthUsers_Email] ON [security].[AuthUsers]([Email]);
IF OBJECT_ID(N'[security].[AuthGlobalAdmin]', N'U') IS NULL
CREATE TABLE [security].[AuthGlobalAdmin] (
  [Username] NVARCHAR(120) NOT NULL CONSTRAINT [PK_AuthGlobalAdmin] PRIMARY KEY,
  [StateJson] NVARCHAR(MAX) NOT NULL,
  [CreatedAt] DATETIME2(0) NOT NULL CONSTRAINT [DF_AuthGlobalAdmin_CreatedAt] DEFAULT SYSUTCDATETIME(),
  [UpdatedAt] DATETIME2(0) NOT NULL CONSTRAINT [DF_AuthGlobalAdmin_UpdatedAt] DEFAULT SYSUTCDATETIME(),
  CONSTRAINT [CK_AuthGlobalAdmin_StateJson] CHECK (ISJSON([StateJson]) = 1)
);
IF OBJECT_ID(N'[security].[AuthLoginHistory]', N'U') IS NULL
CREATE TABLE [security].[AuthLoginHistory] (
  [Id] NVARCHAR(80) NOT NULL CONSTRAINT [PK_AuthLoginHistory] PRIMARY KEY,
  [UserId] NVARCHAR(120) NOT NULL,
  [Username] NVARCHAR(150) NOT NULL,
  [At] DATETIME2(0) NOT NULL,
  [LogoutAt] DATETIME2(0) NULL,
  [IpAddress] NVARCHAR(100) NOT NULL,
  [Device] NVARCHAR(600) NOT NULL,
  [Status] NVARCHAR(30) NOT NULL,
  [Reason] NVARCHAR(600) NULL,
  [CreatedAt] DATETIME2(0) NOT NULL CONSTRAINT [DF_AuthLoginHistory_CreatedAt] DEFAULT SYSUTCDATETIME()
);
IF OBJECT_ID(N'[security].[AuthSecurityAudit]', N'U') IS NULL
CREATE TABLE [security].[AuthSecurityAudit] (
  [Id] NVARCHAR(80) NOT NULL CONSTRAINT [PK_AuthSecurityAudit] PRIMARY KEY,
  [User] NVARCHAR(150) NOT NULL,
  [Action] NVARCHAR(150) NOT NULL,
  [At] DATETIME2(0) NOT NULL,
  [IpAddress] NVARCHAR(100) NOT NULL,
  [Device] NVARCHAR(600) NOT NULL,
  [OldValue] NVARCHAR(MAX) NULL,
  [NewValue] NVARCHAR(MAX) NULL,
  [PerformedBy] NVARCHAR(150) NOT NULL,
  [CreatedAt] DATETIME2(0) NOT NULL CONSTRAINT [DF_AuthSecurityAudit_CreatedAt] DEFAULT SYSUTCDATETIME()
);`);
  return pool;
};

const authDb = async () => {
  if (!authDbReady) {
    authDbReady = ensureAuthDb().catch((error) => {
      authDbReady = null;
      console.warn('[Auth] SQL persistence unavailable; falling back to local JSON:', error instanceof Error ? error.message : error);
      return null;
    });
  }
  return authDbReady;
};

const parseJson = <T,>(value: unknown, fallback: T): T => {
  try {
    return JSON.parse(String(value || '')) as T;
  } catch {
    return fallback;
  }
};

export const hashPassword = (password: string, salt = crypto.randomBytes(16).toString('hex')) => ({
  salt,
  hash: crypto.pbkdf2Sync(password, salt, 210000, 32, 'sha256').toString('hex'),
});

/**
 * Temporary / first-login / reset password derived from surname.
 * Spaces are removed and the result is uppercased (e.g. "Kalu Eke" → "KALUEKE").
 */
export const defaultPasswordFromSurname = (surname: string, fallback = '') => {
  const normalized = compact(surname).replace(/\s+/g, '').toUpperCase();
  if (normalized) return normalized;
  const fromFallback = compact(fallback).replace(/\s+/g, '').toUpperCase();
  return fromFallback || compact(fallback).toUpperCase();
};

/**
 * Login / change-password candidates so spaced / unspaced and mixed-case typing
 * still match surname defaults (CAPS) and older mixed-case hashes.
 */
export const passwordVerifyCandidates = (password: string) => {
  const raw = String(password || '');
  const trimmed = raw.trim();
  const collapsed = trimmed.replace(/\s+/g, ' ');
  const compactSpaces = trimmed.replace(/\s+/g, '');
  const base = [raw, trimmed, collapsed, compactSpaces].filter((item) => item.length > 0);
  return Array.from(new Set(base.flatMap((item) => [item, item.toUpperCase()])));
};

const verifyPassword = (password: string, hash: string, salt: string) => {
  if (!hash || !salt) return false;
  try {
    const next = hashPassword(password, salt).hash;
    const left = Buffer.from(next, 'hex');
    const right = Buffer.from(hash, 'hex');
    if (left.length === 0 || left.length !== right.length) return false;
    return crypto.timingSafeEqual(left, right);
  } catch {
    return false;
  }
};

const passwordMatches = (password: string, hash: string, salt: string) =>
  passwordVerifyCandidates(password).some((candidate) => verifyPassword(candidate, hash, salt));

const upsertDbUser = async (pool: sql.ConnectionPool, user: UserAccount) => {
  await pool.request()
    .input('UserId', sql.NVarChar(120), user.id)
    .input('Username', sql.NVarChar(120), user.username)
    .input('EmployeeCode', sql.NVarChar(120), compact(user.employeeCode) || null)
    .input('EmployeeId', sql.NVarChar(120), compact(user.employeeId) || null)
    .input('Email', sql.NVarChar(320), compact(user.email) || null)
    .input('UserJson', sql.NVarChar(sql.MAX), JSON.stringify(user))
    .input('Deleted', sql.Bit, Boolean(user.deleted))
    .query(`
MERGE [security].[AuthUsers] AS target
USING (SELECT @UserId AS [UserId]) AS source
ON target.[UserId] = source.[UserId]
WHEN MATCHED THEN UPDATE SET
  [Username] = @Username,
  [EmployeeCode] = @EmployeeCode,
  [EmployeeId] = @EmployeeId,
  [Email] = @Email,
  [UserJson] = @UserJson,
  [Deleted] = @Deleted,
  [UpdatedAt] = SYSUTCDATETIME()
WHEN NOT MATCHED THEN INSERT ([UserId], [Username], [EmployeeCode], [EmployeeId], [Email], [UserJson], [Deleted])
VALUES (@UserId, @Username, @EmployeeCode, @EmployeeId, @Email, @UserJson, @Deleted);`);
};

const seedDbUsersFromJsonIfEmpty = async (pool: sql.ConnectionPool) => {
  const count = await pool.request().query(`SELECT COUNT_BIG(1) AS [count] FROM [security].[AuthUsers]`);
  if (Number(count.recordset[0]?.count || 0) > 0) return;
  const legacy = await readJson<UserAccount[]>(USERS_PATH, []);
  for (const user of legacy) await upsertDbUser(pool, user);
};

const liveRegisterRequired = () => describeDleEnterpriseDatabase().configured;

const registerUnavailableError = () => {
  const detail = compact(dleEnterpriseLastPoolError());
  return new Error(detail
    ? `The live staff register is unavailable (${detail}). The saved account file is out of date and is not being used, because it omits employees created recently.`
    : 'The live staff register is unavailable. The saved account file is out of date and is not being used, because it omits employees created recently.');
};

const readUsersFromPool = async (pool: sql.ConnectionPool) => {
  await seedDbUsersFromJsonIfEmpty(pool);
  const result = await pool.request().query(`SELECT [UserJson] FROM [security].[AuthUsers] WHERE [Deleted] = 0 ORDER BY [Username]`);
  return result.recordset.map((row) => parseJson<UserAccount>(row.UserJson, null as unknown as UserAccount)).filter(Boolean);
};

const readUsersStoreRaw = async () => {
  const pool = await authDb();
  if (!pool) {
    if (liveRegisterRequired()) throw registerUnavailableError();
    return readJson<UserAccount[]>(USERS_PATH, []);
  }
  return readUsersFromPool(pool);
};

const accountLookupKeys = (user: Pick<UserAccount, 'id' | 'username' | 'employeeCode' | 'employeeId'>) =>
  [user.id, user.username, user.employeeCode, user.employeeId].map(lower).filter(Boolean);

/** Create login accounts for directory employees who do not have one yet. Does not change existing passwords. */
export const provisionMissingDirectoryAccounts = async () => {
  const pool = await authDb();
  if (!pool) {
    if (liveRegisterRequired()) throw registerUnavailableError();
    return { created: [] as string[] };
  }
  const source = await readDirectoryEmployees();
  if (!source.databaseAvailable) return { created: [] as string[] };
  const stored = await readUsersFromPool(pool);
  const known = new Set(stored.flatMap(accountLookupKeys));
  const created: string[] = [];
  for (const employee of source.employees) {
    const code = lower(employee.employeeCode || employee.employeeId);
    const employeeId = lower(employee.employeeId);
    if (!code || known.has(code) || (employeeId && known.has(employeeId))) continue;
    const account = userFromEmployee(employee);
    if (!account.username || accountLookupKeys(account).some((key) => known.has(key))) continue;
    await persistUserRecord(account);
    for (const key of accountLookupKeys(account)) known.add(key);
    created.push(account.employeeCode || account.username);
  }
  if (created.length) {
    console.info('[Auth] Created login accounts for directory employees', { count: created.length, codes: created.slice(0, 40) });
  }
  return { created };
};

const mirrorAccountsToFile = async (users: UserAccount[]) => {
  const fileUsers = await readJson<UserAccount[]>(USERS_PATH, []);
  const fileKeys = new Set(fileUsers.flatMap(accountLookupKeys));
  const behind = fileUsers.length !== users.length || users.some((user) => accountLookupKeys(user).some((key) => key && !fileKeys.has(key)));
  if (!behind) return;
  await writeJson(USERS_PATH, users);
};

const writeUsersStore = async (users: UserAccount[]) => {
  const pool = await authDb();
  if (!pool) {
    await writeJson(USERS_PATH, users);
    return;
  }
  for (const user of users) await upsertDbUser(pool, user);
  await writeJson(USERS_PATH, users).catch(() => undefined);
};

/** One account change. Does not MERGE the rest of the user register. */
const persistUserRecord = async (user: UserAccount) => {
  const pool = await authDb();
  if (pool) await upsertDbUser(pool, user);
  const stored = await readJson<UserAccount[]>(USERS_PATH, []);
  const next = stored.some((item) => item.id === user.id)
    ? stored.map((item) => item.id === user.id ? user : item)
    : [user, ...stored];
  await writeJson(USERS_PATH, next).catch(() => undefined);
};

const surnameOf = (employee: DleEmployeeDirectoryRow) => compact(employee.lastName || employee.fullName.split(/\s+/).slice(-1)[0] || employee.employeeCode);

const userFromEmployee = (employee: DleEmployeeDirectoryRow): UserAccount => {
  const surname = surnameOf(employee);
  const password = defaultPasswordFromSurname(surname, employee.employeeCode || employee.employeeId);
  const hashed = hashPassword(password);
  const role = defaultRoleForEmployee(
    employee.jobTitle || employee.designation,
    employee.department,
    { employeeCode: employee.employeeCode || employee.employeeId, employmentType: employee.employmentType },
  );
  const username = employee.employeeCode || employee.employeeId;
  const status: UserStatus = activeEmployee(employee) ? 'Pending First Login' : 'Inactive';
  const roles = [role];
  return {
    id: `usr-${username}`,
    username,
    employeeId: employee.employeeId,
    employeeCode: employee.employeeCode || employee.employeeId,
    fullName: sanitizePersonDisplayName(employee.fullName) || employee.fullName,
    surname: surname,
    email: employee.officialEmail || employee.email || employee.personalEmail || '',
    department: employee.department || '',
    unit: employee.businessUnit || employee.division || '',
    jobTitle: employee.jobTitle || employee.designation || '',
    grade: employee.salaryGrade || employee.jobGrade || '',
    location: employee.workLocation || employee.location || employee.officeLocation || '',
    employmentStatus: employee.status || 'Active',
    reportingManager: employee.managerName || employee.functionalManager || employee.departmentHead || '',
    passwordHash: hashed.hash,
    passwordSalt: hashed.salt,
    status,
    roles,
    permissions: permissionsForRoles(roles),
    departmentAccess: [employee.department || ''].filter(Boolean),
    moduleAccess: [],
    firstLoginRequired: true,
    passwordResetRequired: false,
    failedAttempts: 0,
    lockedUntil: null,
    lastLoginAt: null,
    createdAt: nowIso(),
    updatedAt: nowIso(),
    disabledAt: null,
    deleted: false,
  };
};

const mergeEmployee = (user: UserAccount, employee: DleEmployeeDirectoryRow): UserAccount => {
  const employmentStatus = employee.status || user.employmentStatus;
  const inactive = !activeEmployee(employee);
  const lockedGlobal = isProtectedGlobalSuperAdminIdentity(user) || Boolean(user.isGlobalAdmin);
  return {
    ...user,
    employeeId: employee.employeeId || user.employeeId,
    employeeCode: employee.employeeCode || user.employeeCode,
    fullName: sanitizePersonDisplayName(employee.fullName || user.fullName) || user.fullName,
    surname: surnameOf(employee) || user.surname,
    email: employee.officialEmail || employee.email || employee.personalEmail || user.email,
    department: employee.department || user.department,
    unit: employee.businessUnit || employee.division || user.unit,
    jobTitle: employee.jobTitle || employee.designation || user.jobTitle,
    grade: employee.salaryGrade || employee.jobGrade || user.grade,
    location: employee.workLocation || employee.location || employee.officeLocation || user.location,
    employmentStatus,
    reportingManager: employee.managerName || employee.functionalManager || employee.departmentHead || user.reportingManager,
    // Protected Global Super Admins stay Active with locked Super Administrator role.
    status: lockedGlobal ? 'Active' : (inactive && user.status !== 'Locked' ? 'Inactive' : user.status),
    roles: lockedGlobal ? protectedGlobalSuperAdminRoles() : user.roles,
    permissions: lockedGlobal ? ['*'] : user.permissions,
    isGlobalAdmin: lockedGlobal ? true : user.isGlobalAdmin,
    updatedAt: nowIso(),
  };
};

export const appendAudit = async (event: Omit<SecurityAudit, 'id' | 'at'>) => {
  const record = { id: `sec-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`, at: nowIso(), ...event };
  const pool = await authDb();
  if (pool) {
    await pool.request()
      .input('Id', sql.NVarChar(80), record.id)
      .input('User', sql.NVarChar(150), record.user)
      .input('Action', sql.NVarChar(150), record.action)
      .input('At', sql.DateTime2, new Date(record.at))
      .input('IpAddress', sql.NVarChar(100), record.ipAddress)
      .input('Device', sql.NVarChar(600), record.device)
      .input('OldValue', sql.NVarChar(sql.MAX), record.oldValue || null)
      .input('NewValue', sql.NVarChar(sql.MAX), record.newValue || null)
      .input('PerformedBy', sql.NVarChar(150), record.performedBy)
      .query(`INSERT [security].[AuthSecurityAudit] ([Id],[User],[Action],[At],[IpAddress],[Device],[OldValue],[NewValue],[PerformedBy])
VALUES (@Id,@User,@Action,@At,@IpAddress,@Device,@OldValue,@NewValue,@PerformedBy)`);
  }
  const audit = await readJson<SecurityAudit[]>(AUDIT_PATH, []);
  audit.unshift(record);
  await writeJson(AUDIT_PATH, audit.slice(0, 1000));
};

const appendLogin = async (event: Omit<LoginHistory, 'id' | 'at'>) => {
  const record = { id: `login-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`, at: nowIso(), ...event };
  const pool = await authDb();
  if (pool) {
    await pool.request()
      .input('Id', sql.NVarChar(80), record.id)
      .input('UserId', sql.NVarChar(120), record.userId)
      .input('Username', sql.NVarChar(150), record.username)
      .input('At', sql.DateTime2, new Date(record.at))
      .input('LogoutAt', sql.DateTime2, record.logoutAt ? new Date(record.logoutAt) : null)
      .input('IpAddress', sql.NVarChar(100), record.ipAddress)
      .input('Device', sql.NVarChar(600), record.device)
      .input('Status', sql.NVarChar(30), record.status)
      .input('Reason', sql.NVarChar(600), record.reason || null)
      .query(`INSERT [security].[AuthLoginHistory] ([Id],[UserId],[Username],[At],[LogoutAt],[IpAddress],[Device],[Status],[Reason])
VALUES (@Id,@UserId,@Username,@At,@LogoutAt,@IpAddress,@Device,@Status,@Reason)`);
  }
  const history = await readJson<LoginHistory[]>(LOGIN_PATH, []);
  history.unshift(record);
  await writeJson(LOGIN_PATH, history.slice(0, 1000));
};

export const readSecurityAudit = async () => {
  const pool = await authDb();
  if (!pool) return readJson<SecurityAudit[]>(AUDIT_PATH, []);
  const result = await pool.request().query(`SELECT TOP (1000) [Id],[User],[Action],[At],[IpAddress],[Device],[OldValue],[NewValue],[PerformedBy] FROM [security].[AuthSecurityAudit] ORDER BY [At] DESC, [CreatedAt] DESC`);
  return result.recordset.map((row) => ({
    id: row.Id,
    user: row.User,
    action: row.Action,
    at: row.At instanceof Date ? row.At.toISOString() : String(row.At),
    ipAddress: row.IpAddress,
    device: row.Device,
    oldValue: row.OldValue,
    newValue: row.NewValue,
    performedBy: row.PerformedBy,
  } satisfies SecurityAudit));
};

export const readLoginHistory = async (): Promise<LoginHistory[]> => {
  const pool = await authDb();
  if (!pool) return readJson<LoginHistory[]>(LOGIN_PATH, []);
  const result = await pool.request().query(`SELECT TOP (1000) [Id],[UserId],[Username],[At],[LogoutAt],[IpAddress],[Device],[Status],[Reason] FROM [security].[AuthLoginHistory] ORDER BY [At] DESC, [CreatedAt] DESC`);
  return result.recordset.map((row) => ({
    id: row.Id,
    userId: row.UserId,
    username: row.Username,
    at: row.At instanceof Date ? row.At.toISOString() : String(row.At),
    logoutAt: row.LogoutAt instanceof Date ? row.LogoutAt.toISOString() : row.LogoutAt,
    ipAddress: row.IpAddress,
    device: row.Device,
    status: row.Status,
    reason: row.Reason,
  } satisfies LoginHistory));
};

export const syncUsersFromEmployeeDirectory = async () => {
  const source = await readDirectoryEmployees();
  const stored = await readUsersStoreRaw();
  // Other users are created in IT Support. Directory sync must not merge or drop them.
  const portalUsers = stored.filter((user) => isPortalAccount(user) && !user.deleted);
  const portalKeys = new Set(
    portalUsers.flatMap((user) => [user.username, user.employeeCode, user.employeeId].map(lower)).filter(Boolean),
  );
  const byCode = new Map(
    stored
      .filter((user) => !isPortalAccount(user))
      .map((user) => [lower(user.employeeCode || user.employeeId), user]),
  );
  const employees = source.employees
    .filter((employee) => !portalKeys.has(lower(employee.employeeCode || employee.employeeId)))
    .map((employee) => {
      const key = lower(employee.employeeCode || employee.employeeId);
      const existing = byCode.get(key);
      return existing ? mergeEmployee(existing, employee) : userFromEmployee(employee);
    });
  const next = [...employees, ...portalUsers];
  await writeUsersStore(next);
  return { users: next.filter((user) => !user.deleted), source };
};

/** Live staff register for IT recovery. New directory employees get an account before the list is returned. */
export const readAccountRecoveryDirectory = async () => {
  await provisionMissingDirectoryAccounts();
  const stored = await readUsersStoreRaw();
  const users = stored.filter((user) => user && !user.deleted);
  await mirrorAccountsToFile(users).catch((error) => {
    console.warn('[Auth] Could not refresh the saved account file:', error instanceof Error ? error.message : error);
  });
  return users;
};

export const readUsers = async () => {
  const stored = await readUsersStoreRaw();
  const activeUsers = stored.filter((user) => !user.deleted).map((user) => {
    if (!(isProtectedGlobalSuperAdminIdentity(user) || user.isGlobalAdmin)) return user;
    return {
      ...user,
      roles: protectedGlobalSuperAdminRoles(),
      permissions: ['*'],
      isGlobalAdmin: true,
      status: user.status === 'Password Reset Required' ? user.status : 'Active' as UserStatus,
    };
  });
  const permissions = await effectivePermissionsForUsers(activeUsers.map((user) => ({ id: user.id, roles: user.roles })));
  return activeUsers.map((user, index) => ({
    ...user,
    permissions: (user.isGlobalAdmin || isProtectedGlobalSuperAdminIdentity(user)) ? ['*'] : permissions[index],
  }));
};

export const syncPortalMailboxForEmployee = async (employeeCode: string, email: string) => {
  const code = compact(employeeCode).toUpperCase();
  const mailbox = compact(email).toLowerCase();
  if (!code || !mailbox) return false;
  const users = await readUsersStoreRaw();
  const target = users.find((user) =>
    [user.employeeCode, user.employeeId, user.username]
      .map((value) => compact(value).toUpperCase())
      .includes(code),
  );
  if (!target) return false;
  if (compact(target.email).toLowerCase() === mailbox) return true;
  const updated: UserAccount = { ...target, email: mailbox, updatedAt: nowIso() };
  const pool = await authDb();
  if (pool) await upsertDbUser(pool, updated);
  await writeJson(USERS_PATH, users.map((user) => (user.id === updated.id ? updated : user))).catch(() => undefined);
  return true;
};

export const readUsersForAccessControl = async () => {
  const stored = await readUsersStoreRaw();
  const activeUsers = stored.filter((user) => !user.deleted && !isPortalAccount(user));
  const permissions = await effectivePermissionsForUsers(activeUsers.map((user) => ({ id: user.id, roles: user.roles })));
  return activeUsers.map((user, index) => {
    const locked = isProtectedGlobalSuperAdminIdentity(user) || Boolean(user.isGlobalAdmin);
    const storedPermissions = Array.isArray(user.permissions) ? user.permissions.filter(Boolean) : [];
    const merged = Array.from(new Set([...(permissions[index] || []), ...storedPermissions]));
    return {
      id: user.id,
      username: user.username,
      employeeCode: user.employeeCode,
      fullName: sanitizePersonDisplayName(user.fullName) || user.fullName,
      department: user.department,
      jobTitle: user.jobTitle,
      status: user.status,
      roles: locked ? protectedGlobalSuperAdminRoles() : user.roles,
      permissions: locked ? ['*'] : merged,
      isGlobalAdmin: locked,
      rolesLocked: locked,
    };
  });
};

const globalAdminDefault = (): GlobalAdminState => {
  const hashed = hashPassword('P@882w0rd');
  return {
    username: 'Admin',
    passwordHash: hashed.hash,
    passwordSalt: hashed.salt,
    firstLoginRequired: false,
    passwordResetRequired: false,
    failedAttempts: 0,
    lockedUntil: null,
    lastLoginAt: null,
    updatedAt: nowIso(),
  };
};

const readGlobalAdmin = async () => {
  const pool = await authDb();
  if (pool) {
    const result = await pool.request()
      .input('Username', sql.NVarChar(120), GLOBAL_ADMIN_KEY)
      .query(`SELECT [StateJson] FROM [security].[AuthGlobalAdmin] WHERE [Username] = @Username`);
    if (result.recordset[0]?.StateJson) return parseJson<GlobalAdminState>(result.recordset[0].StateJson, globalAdminDefault());
    const legacy = await readJson<GlobalAdminState>(GLOBAL_ADMIN_PATH, globalAdminDefault());
    await writeGlobalAdmin(legacy);
    return legacy;
  }
  await ensure();
  try {
    await access(GLOBAL_ADMIN_PATH);
  } catch {
    await writeJson(GLOBAL_ADMIN_PATH, globalAdminDefault());
  }
  return readJson<GlobalAdminState>(GLOBAL_ADMIN_PATH, globalAdminDefault());
};

const writeGlobalAdmin = async (state: GlobalAdminState) => {
  const pool = await authDb();
  if (pool) {
    await pool.request()
      .input('Username', sql.NVarChar(120), GLOBAL_ADMIN_KEY)
      .input('StateJson', sql.NVarChar(sql.MAX), JSON.stringify(state))
      .query(`
MERGE [security].[AuthGlobalAdmin] AS target
USING (SELECT @Username AS [Username]) AS source
ON target.[Username] = source.[Username]
WHEN MATCHED THEN UPDATE SET [StateJson] = @StateJson, [UpdatedAt] = SYSUTCDATETIME()
WHEN NOT MATCHED THEN INSERT ([Username], [StateJson]) VALUES (@Username, @StateJson);`);
  }
  await writeJson(GLOBAL_ADMIN_PATH, state);
};

const client = (headers: Headers) => ({
  ip: compact(headers.get('x-forwarded-for')).split(',')[0] || compact(headers.get('x-real-ip')) || 'local',
  device: compact(headers.get('user-agent')) || 'Unknown device',
});

const findLoginUserRecord = async (login: string) => {
  const key = compact(login);
  if (!key) return undefined;
  const pool = await authDb();
  if (!pool) {
    const users = await readUsersStoreRaw();
    return findLoginUser(users, login);
  }
  const result = await pool.request()
    .input('Key', sql.NVarChar(320), key)
    .query(`
SELECT TOP 1 [UserJson]
FROM [security].[AuthUsers]
WHERE [Deleted] = 0
  AND (
    [Username] = @Key
    OR [EmployeeCode] = @Key
    OR [EmployeeId] = @Key
    OR [Email] = @Key
  )
`);
  const raw = result.recordset[0]?.UserJson;
  if (!raw) return undefined;
  return parseJson<UserAccount>(raw, null as unknown as UserAccount);
};

const findLoginUser = (users: UserAccount[], login: string) => {
  const key = lower(login);
  if (!key) return undefined;
  return users.find((item) => lower(item.username) === key)
    || users.find((item) => lower(item.employeeCode) === key)
    || users.find((item) => lower(item.employeeId) === key)
    || users.find((item) => lower(item.email) === key);
};

const publicUser = async (user: UserAccount): Promise<SessionUser> => {
  const lockedGlobal = isProtectedGlobalSuperAdminIdentity(user) || Boolean(user.isGlobalAdmin);
  const roles = lockedGlobal ? protectedGlobalSuperAdminRoles() : user.roles;
  return {
    userId: user.id,
    username: user.username,
    employeeId: user.employeeId,
    employeeCode: user.employeeCode,
    fullName: sanitizePersonDisplayName(user.fullName) || user.fullName,
    email: user.email,
    department: user.department,
    unit: user.unit,
    roles,
    permissions: lockedGlobal ? ['*'] : await withCorrespondenceParticipantPermission(Array.from(new Set([
      ...(await effectivePermissionsForUser(user.id, roles)),
      ...(user.permissions || []),
    ])), user.employeeCode),
    status: user.status,
    firstLoginRequired: user.firstLoginRequired,
    passwordResetRequired: user.passwordResetRequired,
    isGlobalAdmin: lockedGlobal,
    accountKind: isPortalAccount(user) ? PORTAL_ACCOUNT_KIND : undefined,
  };
};

const globalSessionUser = (state: GlobalAdminState): SessionUser => ({
  userId: 'global-admin',
  username: 'Admin',
  fullName: 'Global Super Administrator',
  department: 'System Administration',
  unit: 'Global Administration',
  roles: ['Super Administrator'],
  permissions: ['*'],
  status: 'Active',
  firstLoginRequired: false,
  passwordResetRequired: false,
  isGlobalAdmin: true,
});

export const authenticate = async (login: string, password: string, headers: Headers) => {
  const username = compact(login);
  const { ip, device } = client(headers);
  if (lower(username) === 'admin') {
    const state = await readGlobalAdmin();
    if (state.lockedUntil && new Date(state.lockedUntil) > new Date()) {
      await appendLogin({ userId: 'global-admin', username: 'Admin', ipAddress: ip, device, status: 'Blocked', reason: 'Account locked' });
      throw new Error('Account is locked. Contact a security administrator.');
    }
    if (!verifyPassword(password, state.passwordHash, state.passwordSalt)) {
      const failedAttempts = state.failedAttempts + 1;
      state.failedAttempts = failedAttempts;
      state.lockedUntil = failedAttempts >= LOCKOUT_LIMIT ? new Date(Date.now() + LOCKOUT_MINUTES * 60000).toISOString() : null;
      await writeGlobalAdmin(state);
      await appendLogin({ userId: 'global-admin', username: 'Admin', ipAddress: ip, device, status: 'Failed', reason: 'Invalid password' });
      await appendAudit({ user: 'Admin', action: 'Failed login', ipAddress: ip, device, performedBy: 'System', newValue: `Failed attempts: ${failedAttempts}` });
      throw new Error('Invalid username or password.');
    }
    state.failedAttempts = 0;
    state.lockedUntil = null;
    state.lastLoginAt = nowIso();
    await writeGlobalAdmin(state);
    await appendLogin({ userId: 'global-admin', username: 'Admin', ipAddress: ip, device, status: 'Success' });
    await appendAudit({ user: 'Admin', action: 'Login', ipAddress: ip, device, performedBy: 'Admin' });
    return globalSessionUser(state);
  }

  if (!username || !password) {
    await appendLogin({ userId: 'unknown', username: username || '(blank)', ipAddress: ip, device, status: 'Failed', reason: 'Missing username or password' });
    throw new Error('Invalid username or password.');
  }
  let user = await findLoginUserRecord(username);
  if (!user) {
    user = findLoginUser(await readUsersStoreRaw(), username);
  }
  if (!user) {
    await provisionMissingDirectoryAccounts();
    user = await findLoginUserRecord(username) || findLoginUser(await readUsersStoreRaw(), username);
  }
  if (!user || user.deleted) {
    await appendLogin({ userId: 'unknown', username, ipAddress: ip, device, status: 'Failed', reason: 'Unknown user' });
    throw new Error('Invalid username or password.');
  }
  if (['Inactive', 'Disabled'].includes(user.status) || lower(user.employmentStatus).match(/exited|suspended|terminated|inactive|disabled|resigned|retired/)) {
    await appendLogin({ userId: user.id, username: user.username, ipAddress: ip, device, status: 'Blocked', reason: `Status: ${user.status} / ${user.employmentStatus}` });
    throw new Error('This account is not active.');
  }
  if (user.status === 'Locked' || (user.lockedUntil && new Date(user.lockedUntil) > new Date())) {
    await appendLogin({ userId: user.id, username: user.username, ipAddress: ip, device, status: 'Blocked', reason: 'Account locked' });
    throw new Error('Account is locked. Contact an administrator.');
  }
  if (!passwordMatches(password, user.passwordHash, user.passwordSalt)) {
    const failedAttempts = user.failedAttempts + 1;
    await persistUserRecord({
      ...user,
      failedAttempts,
      status: failedAttempts >= LOCKOUT_LIMIT ? 'Locked' as UserStatus : user.status,
      lockedUntil: failedAttempts >= LOCKOUT_LIMIT ? new Date(Date.now() + LOCKOUT_MINUTES * 60000).toISOString() : user.lockedUntil,
      updatedAt: nowIso(),
    });
    await appendLogin({ userId: user.id, username: user.username, ipAddress: ip, device, status: 'Failed', reason: 'Invalid password' });
    await appendAudit({ user: user.username, action: 'Failed login', ipAddress: ip, device, performedBy: 'System', newValue: `Failed attempts: ${user.failedAttempts + 1}` });
    throw new Error('Invalid username or password.');
  }
  const fresh: UserAccount = {
    ...user,
    failedAttempts: 0,
    lockedUntil: null,
    lastLoginAt: nowIso(),
    status: user.status === 'Pending First Login' ? user.status : 'Active' as UserStatus,
    updatedAt: nowIso(),
  };
  await persistUserRecord(fresh);
  await appendLogin({ userId: user.id, username: user.username, ipAddress: ip, device, status: 'Success' });
  await appendAudit({ user: user.username, action: 'Login', ipAddress: ip, device, performedBy: user.username });
  return publicUser(fresh);
};

export const changePassword = async (userId: string, currentPassword: string | undefined, newPassword: string, headers: Headers, performedBy?: string) => {
  const errors = passwordPolicyErrors(newPassword);
  if (errors.length) throw new Error(`Password policy failed: ${errors.join(', ')}`);
  const { ip, device } = client(headers);
  if (userId === 'global-admin') {
    const state = await readGlobalAdmin();
    // Same candidate matching as login (spaced / unspaced surname defaults).
    if (currentPassword && !passwordMatches(currentPassword, state.passwordHash, state.passwordSalt)) {
      throw new Error('Current password is not correct.');
    }
    const hashed = hashPassword(newPassword);
    await writeGlobalAdmin({ ...state, passwordHash: hashed.hash, passwordSalt: hashed.salt, firstLoginRequired: false, passwordResetRequired: false, failedAttempts: 0, lockedUntil: null, updatedAt: nowIso() });
    await appendAudit({ user: 'Admin', action: 'Password change', ipAddress: ip, device, performedBy: performedBy || 'Admin' });
    return globalSessionUser(await readGlobalAdmin());
  }
  const users = await readUsersStoreRaw();
  const target = users.find((item) => item.id === userId);
  if (!target) throw new Error('User account was not found.');
  // Match authenticate(): spaced / mixed-case typing still verifies against CAPS surname defaults.
  if (currentPassword && !passwordMatches(currentPassword, target.passwordHash, target.passwordSalt)) {
    throw new Error('Current password is not correct.');
  }
  const hashed = hashPassword(newPassword);
  const nextUsers = users.map((item) => item.id === userId ? {
    ...item,
    passwordHash: hashed.hash,
    passwordSalt: hashed.salt,
    firstLoginRequired: false,
    passwordResetRequired: false,
    status: 'Active' as UserStatus,
    failedAttempts: 0,
    lockedUntil: null,
    updatedAt: nowIso(),
  } : item);
  const changed = nextUsers.find((item) => item.id === userId);
  if (changed) await persistUserRecord(changed);
  await appendAudit({ user: target.username, action: 'Password change', ipAddress: ip, device, performedBy: performedBy || target.username });
  return publicUser(nextUsers.find((item) => item.id === userId) || target);
};

const canManageSuperAdministratorAccount = (actor?: Pick<SessionPayload, 'sub' | 'username' | 'isGlobalAdmin' | 'roles'> | null) => {
  return canManageSuperAdministratorRole(actor);
};

export const updateUser = async (
  userId: string,
  action: string,
  payload: any,
  headers: Headers,
  performedBy = 'Admin',
  actor?: Pick<SessionPayload, 'sub' | 'username' | 'isGlobalAdmin' | 'roles'> | null,
) => {
  const users = await readUsersStoreRaw();
  const target = users.find((item) => item.id === userId);
  if (!target) throw new Error('User account was not found.');
  if (isPortalAccount(target) && action === 'assign-roles') {
    throw new Error('Other user access is managed in IT Support. These accounts are not employee roles.');
  }
  let updated: UserAccount = target;
  const oldValue = JSON.stringify({ status: target.status, roles: target.roles, departmentAccess: target.departmentAccess, moduleAccess: target.moduleAccess });

  const protectedTarget = isProtectedGlobalSuperAdminIdentity(target) || Boolean(target.isGlobalAdmin);
  if (protectedTarget && !['reset-password', 'force-password-change'].includes(action)) {
    // Password ops allowed; role / access / disable / lock / recover are blocked.
    if (['assign-roles', 'assign-access', 'activate', 'disable', 'lock', 'unlock', 'recover-account'].includes(action)) {
      assertProtectedGlobalSuperAdminMutable(target, action.replace(/-/g, ' '));
    }
  }

  if (action === 'activate') updated = { ...target, status: 'Active', disabledAt: null, updatedAt: nowIso() };
  if (action === 'disable') updated = { ...target, status: 'Disabled', disabledAt: nowIso(), updatedAt: nowIso() };
  if (action === 'lock') updated = { ...target, status: 'Locked', lockedUntil: new Date(Date.now() + LOCKOUT_MINUTES * 60000).toISOString(), updatedAt: nowIso() };
  if (action === 'unlock') updated = { ...target, status: target.firstLoginRequired ? 'Pending First Login' : 'Active', failedAttempts: 0, lockedUntil: null, updatedAt: nowIso() };
  if (action === 'force-password-change') updated = { ...target, status: 'Password Reset Required', passwordResetRequired: true, updatedAt: nowIso() };
  if (action === 'reset-password') {
    const hashed = hashPassword(defaultPasswordFromSurname(target.surname, target.username));
    updated = { ...target, passwordHash: hashed.hash, passwordSalt: hashed.salt, status: 'Password Reset Required', passwordResetRequired: true, failedAttempts: 0, lockedUntil: null, updatedAt: nowIso() };
  }
  if (action === 'recover-account') {
    if (lower(target.username) === 'admin' || target.id === 'global-admin' || protectedTarget) {
      throw new Error('The protected Global Admin account cannot be recovered from this tool.');
    }
    if (target.roles.includes('Super Administrator') && !canManageSuperAdministratorAccount(actor)) {
      throw new Error('Only Global / Super Administrators can recover a Super Administrator account.');
    }
    const resetPassword = Boolean(payload?.resetPassword);
    const clearPasswordFlags = payload?.clearPasswordFlags !== false;
    let next: UserAccount = {
      ...target,
      status: 'Active',
      failedAttempts: 0,
      lockedUntil: null,
      disabledAt: null,
      deleted: false,
      updatedAt: nowIso(),
    };
    if (resetPassword) {
      const hashed = hashPassword(defaultPasswordFromSurname(target.surname, target.username));
      next = {
        ...next,
        passwordHash: hashed.hash,
        passwordSalt: hashed.salt,
        firstLoginRequired: false,
        passwordResetRequired: true,
        status: 'Password Reset Required',
      };
    } else if (clearPasswordFlags) {
      next = {
        ...next,
        firstLoginRequired: false,
        passwordResetRequired: false,
        status: 'Active',
      };
    }
    updated = next;
  }
  if (action === 'assign-roles') {
    if (protectedTarget) assertProtectedGlobalSuperAdminMutable(target, 'role-changed');
    const roles = Array.isArray(payload.roles) ? payload.roles.filter((item: string) => enterpriseRoles.includes(item as any)) : target.roles;
    const touchesSuperAdministrator = roles.includes('Super Administrator') || target.roles.includes('Super Administrator');
    if (touchesSuperAdministrator && !canManageSuperAdministratorAccount(actor)) {
      throw new Error('Only Global / Super Administrators can grant, remove, or modify the Super Administrator role. Admin and System Administrator cannot self-elevate or promote others to that level.');
    }
    // Prevent non-super actors from elevating themselves even if the target check is bypassed.
    if (actor?.sub && actor.sub === userId && roles.includes('Super Administrator') && !canManageSuperAdministratorAccount(actor)) {
      throw new Error('You cannot assign the Super Administrator role to yourself.');
    }
    assertActorCanAssignRoles(actor?.roles || [], roles, actor || undefined);
    updated = { ...target, roles, permissions: await effectivePermissionsForRoles(roles), updatedAt: nowIso() };
  }
  if (action === 'assign-access') {
    if (protectedTarget) assertProtectedGlobalSuperAdminMutable(target, 'access-changed');
    updated = {
      ...target,
      departmentAccess: Array.isArray(payload.departmentAccess) ? payload.departmentAccess.map(compact).filter(Boolean) : target.departmentAccess,
      moduleAccess: Array.isArray(payload.moduleAccess) ? payload.moduleAccess.map(compact).filter(Boolean) : target.moduleAccess,
      updatedAt: nowIso(),
    };
  }

  // Re-assert locked identity invariants after any allowed mutation.
  if (isProtectedGlobalSuperAdminIdentity(updated) || Boolean(updated.isGlobalAdmin)) {
    updated = {
      ...updated,
      roles: protectedGlobalSuperAdminRoles(),
      permissions: ['*'],
      isGlobalAdmin: true,
      status: updated.status === 'Password Reset Required' ? updated.status : 'Active',
      disabledAt: null,
      deleted: false,
    };
  }

  await persistUserRecord(updated);
  const { ip, device } = client(headers);
  await appendAudit({ user: target.username, action: `User ${action}`, ipAddress: ip, device, oldValue, newValue: JSON.stringify({ status: updated.status, roles: updated.roles, departmentAccess: updated.departmentAccess, moduleAccess: updated.moduleAccess }), performedBy });
  return updated;
};

export const logoutAudit = async (user: string, userId: string, headers: Headers) => {
  const { ip, device } = client(headers);
  await appendLogin({ userId, username: user, ipAddress: ip, device, status: 'Logout' });
  await appendAudit({ user, action: 'Logout', ipAddress: ip, device, performedBy: user });
};

export const rolesPayload = () => roleDefinitions;

const surnameFromFullName = (fullName: string) => {
  const parts = compact(fullName).split(/\s+/).filter(Boolean);
  return parts[parts.length - 1] || compact(fullName);
};

const portalPermissions = (role: PortalVisitorRole) => permissionsForRoles([role]);

export type PortalUserInput = {
  fullName: string;
  email?: string;
  phone?: string;
  organisation?: string;
  role: string;
};

export type PortalUserView = {
  id: string;
  username: string;
  fullName: string;
  email: string;
  phone: string;
  organisation: string;
  role: string;
  department: string;
  status: UserStatus;
  firstLoginRequired: boolean;
  passwordResetRequired: boolean;
  failedAttempts: number;
  lastLoginAt: string | null;
  createdAt: string;
};

export const toPortalUserView = (user: UserAccount): PortalUserView => ({
  id: user.id,
  username: user.username,
  fullName: user.fullName,
  email: user.email || '',
  phone: user.phone || '',
  organisation: user.organisation || '',
  role: user.roles[0] || '',
  department: user.department || '',
  status: user.status,
  firstLoginRequired: user.firstLoginRequired,
  passwordResetRequired: user.passwordResetRequired,
  failedAttempts: user.failedAttempts,
  lastLoginAt: user.lastLoginAt,
  createdAt: user.createdAt,
});

export const listPortalUsers = async () => {
  const users = await readUsersStoreRaw();
  return users
    .filter((user) => isPortalAccount(user) && !user.deleted)
    .map(toPortalUserView)
    .sort((a, b) => a.username.localeCompare(b.username));
};

const takenLoginKeys = async () => {
  const users = await readUsersStoreRaw();
  const source = await readDirectoryEmployees().catch(() => ({ employees: [] as DleEmployeeDirectoryRow[] }));
  return [
    ...users.flatMap((user) => [user.username, user.employeeCode, user.employeeId, user.email]),
    ...source.employees.flatMap((employee) => [
      employee.employeeCode,
      employee.employeeId,
      employee.officialEmail,
      employee.email,
      employee.personalEmail,
    ]),
  ];
};

export const createPortalUser = async (input: PortalUserInput, headers: Headers, performedBy: string) => {
  const fullName = sanitizePersonDisplayName(compact(input.fullName)) || compact(input.fullName);
  if (fullName.length < 2) throw new Error('Enter the person\'s full name.');
  if (!isPortalVisitorRole(input.role)) throw new Error('Choose Visitor Reception or Visitor Security.');
  const email = lower(input.email);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Enter a valid email address.');
  const phone = compact(input.phone);
  const organisation = compact(input.organisation);
  const users = await readUsersStoreRaw();
  if (email && users.some((user) => !user.deleted && lower(user.email) === email)) {
    throw new Error('That email is already used by another sign-in account.');
  }
  const taken = await takenLoginKeys();
  if (email && taken.some((value) => lower(value) === email)) {
    throw new Error('That email belongs to an employee directory record. Use an email that is not on the directory.');
  }
  const username = nextPortalUsername(taken);
  const surname = surnameFromFullName(fullName);
  const temporaryPassword = defaultPasswordFromSurname(surname, username);
  const hashed = hashPassword(temporaryPassword);
  const role: PortalVisitorRole = input.role;
  const now = nowIso();
  const user: UserAccount = {
    id: `usr-${username}`,
    username,
    employeeId: username,
    employeeCode: username,
    fullName,
    surname,
    email,
    department: 'Visitor Management',
    unit: organisation,
    jobTitle: role,
    grade: '',
    location: '',
    employmentStatus: 'Portal',
    reportingManager: '',
    passwordHash: hashed.hash,
    passwordSalt: hashed.salt,
    status: 'Pending First Login',
    roles: [role],
    permissions: portalPermissions(role),
    departmentAccess: ['Visitor Management'],
    moduleAccess: ['security'],
    firstLoginRequired: true,
    passwordResetRequired: false,
    failedAttempts: 0,
    lockedUntil: null,
    lastLoginAt: null,
    createdAt: now,
    updatedAt: now,
    disabledAt: null,
    deleted: false,
    accountKind: PORTAL_ACCOUNT_KIND,
    phone,
    organisation,
  };
  await persistUserRecord(user);
  const { ip, device } = client(headers);
  await appendAudit({
    user: username,
    action: 'Create other user',
    ipAddress: ip,
    device,
    newValue: JSON.stringify({ fullName, role, email, organisation }),
    performedBy,
  });
  return { user: toPortalUserView(user), temporaryPassword };
};

export const updatePortalUser = async (
  userId: string,
  action: 'disable' | 'enable' | 'reset-password' | 'update',
  input: Partial<PortalUserInput>,
  headers: Headers,
  performedBy: string,
) => {
  const users = await readUsersStoreRaw();
  const target = users.find((user) => user.id === userId && isPortalAccount(user) && !user.deleted);
  if (!target) throw new Error('Other user account was not found.');
  let updated: UserAccount = { ...target, updatedAt: nowIso() };
  let temporaryPassword: string | undefined;

  if (action === 'disable') {
    updated = { ...updated, status: 'Disabled', disabledAt: nowIso() };
  }
  if (action === 'enable') {
    updated = {
      ...updated,
      status: updated.firstLoginRequired ? 'Pending First Login' : 'Active',
      disabledAt: null,
      failedAttempts: 0,
      lockedUntil: null,
    };
  }
  if (action === 'reset-password') {
    temporaryPassword = defaultPasswordFromSurname(target.surname, target.username);
    const hashed = hashPassword(temporaryPassword);
    updated = {
      ...updated,
      passwordHash: hashed.hash,
      passwordSalt: hashed.salt,
      status: 'Password Reset Required',
      passwordResetRequired: true,
      failedAttempts: 0,
      lockedUntil: null,
    };
  }
  if (action === 'update') {
    const fullName = sanitizePersonDisplayName(compact(input.fullName || target.fullName)) || target.fullName;
    if (fullName.length < 2) throw new Error('Enter the person\'s full name.');
    const role = compact(input.role || target.roles[0] || '');
    if (!isPortalVisitorRole(role)) throw new Error('Choose Visitor Reception or Visitor Security.');
    const email = input.email === undefined ? target.email : lower(input.email);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Enter a valid email address.');
    if (email && users.some((user) => user.id !== target.id && !user.deleted && lower(user.email) === email)) {
      throw new Error('That email is already used by another sign-in account.');
    }
    updated = {
      ...updated,
      fullName,
      surname: surnameFromFullName(fullName),
      email,
      phone: input.phone === undefined ? target.phone : compact(input.phone),
      organisation: input.organisation === undefined ? target.organisation : compact(input.organisation),
      unit: input.organisation === undefined ? target.unit : compact(input.organisation),
      jobTitle: role,
      roles: [role],
      permissions: portalPermissions(role),
    };
  }

  await persistUserRecord(updated);
  const { ip, device } = client(headers);
  await appendAudit({
    user: target.username,
    action: `Other user ${action}`,
    ipAddress: ip,
    device,
    oldValue: JSON.stringify({ status: target.status, roles: target.roles, email: target.email }),
    newValue: JSON.stringify({ status: updated.status, roles: updated.roles, email: updated.email }),
    performedBy,
  });
  return { user: toPortalUserView(updated), temporaryPassword };
};
