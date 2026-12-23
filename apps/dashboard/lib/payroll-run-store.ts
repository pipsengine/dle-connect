import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sql from 'mssql';
import { getDleEnterpriseDbPool } from '@/lib/dle-enterprise-db';
import { invalidateEssPortalCache } from '@/lib/ess-portal-cache';
import type { PayrollCalculationRecord } from '@/lib/payroll-calculation-service';
import {
  normalizePayrollRunPack,
  payrollRunPackShortLabel,
  type PayrollRunPack,
} from '@/lib/payroll-employee-classification';
import {
  findPayrollScheduleScope,
  normalizePayrollCompany,
  payrollRunScopes,
  payrollScheduleIdFromRunId,
  payrollScheduleScopeById,
  type PayrollCompany,
  type PayrollScheduleScopeId,
} from '@/lib/payroll-schedule-scope';
import { ensurePayrollSqlSchema, payrollJsonMirrorEnabled, payrollSqlRequired, toIso } from '@/lib/payroll-sql-schema';
import { resolvePayrollRunUsdNgnRate } from '@/lib/payroll-run-fx';
import type { PayrollRunFx } from '@/lib/payroll-fx-display';

export type { PayrollRunPack, PayrollCompany };

export type UnifiedPayrollRunStatus =
  | 'Draft'
  | 'Open'
  | 'Validation'
  | 'Validated'
  | 'Calculated'
  | 'Computed'
  | 'Ready for Approval'
  | 'Submitted'
  | 'Under Review'
  | 'Finance Approved'
  | 'CFO Approved'
  | 'HR Approved'
  | 'Approved'
  | 'Released'
  | 'Rejected'
  | 'Revision Requested'
  | 'Locked'
  | 'Posted'
  | 'Published'
  | 'Closed'
  | 'Reopened'
  | 'Cancelled';

export type PayrollRunArtifact = {
  id: string;
  type: 'payslips' | 'bank-schedule' | 'statutory-schedules' | 'journal' | 'export';
  label: string;
  fileName: string | null;
  generatedAt: string;
  generatedBy: string;
  meta?: Record<string, unknown>;
};

export type PayrollRunAuditEntry = {
  id: string;
  at: string;
  user: string;
  role: string;
  action: string;
  record: string;
  oldValue?: string | null;
  newValue?: string | null;
  reason?: string | null;
  comment?: string | null;
  ip?: string | null;
};

export type PayrollRunSnapshot = {
  capturedAt: string;
  capturedBy: string;
  action: string;
  summary: Record<string, unknown>;
  records: PayrollCalculationRecord[];
  /** Versions of payroll inputs at capture. Display compares this and does not recalculate. */
  inputFingerprint?: string | null;
  /** USD/NGN rate used when this run was computed. */
  fx?: PayrollRunFx | null;
};

export type UnifiedPayrollRun = {
  id: string;
  period: string;
  periodLabel: string;
  /** Dual-pack approval: salaried/stipend vs contract daily-rate. Legacy runs default to salaried. */
  pack: PayrollRunPack;
  /** Payment-management site: DLE or DLPC. Legacy pack-only runs have no company. */
  company?: PayrollCompany | null;
  /** Schedule card this approval belongs to. Legacy salaried-DLE runs are DLE Salaries. */
  scheduleId?: PayrollScheduleScopeId | null;
  status: UnifiedPayrollRunStatus;
  employeeCount: number;
  grossPay: number;
  deductions: number;
  netPay: number;
  employerCost: number;
  exceptionCount: number;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  updatedBy: string;
  validatedAt?: string | null;
  validatedBy?: string | null;
  submittedAt?: string | null;
  submittedBy?: string | null;
  hrReviewedAt?: string | null;
  hrReviewedBy?: string | null;
  financeReviewedAt?: string | null;
  financeReviewedBy?: string | null;
  cfoReviewedAt?: string | null;
  cfoReviewedBy?: string | null;
  approvedAt?: string | null;
  approvedBy?: string | null;
  /** Last approval reminder (auto or manual) for the current pending stage. */
  lastReminderAt?: string | null;
  lastReminderStageId?: string | null;
  releasedAt?: string | null;
  releasedBy?: string | null;
  lockedAt?: string | null;
  payslipsGeneratedAt?: string | null;
  payslipsGeneratedBy?: string | null;
  bankScheduleGeneratedAt?: string | null;
  bankScheduleGeneratedBy?: string | null;
  statutorySchedulesGeneratedAt?: string | null;
  statutorySchedulesGeneratedBy?: string | null;
  postedAt?: string | null;
  postedBy?: string | null;
  closedAt?: string | null;
  reopenedAt?: string | null;
  reopenedBy?: string | null;
  reopenReason?: string | null;
  latestSnapshotAt?: string | null;
  /** USD/NGN rate locked to this payroll run. */
  usdNgnFx?: PayrollRunFx | null;
  artifacts: PayrollRunArtifact[];
  audit: PayrollRunAuditEntry[];
};

type PayrollRunStoreState = {
  runs: UnifiedPayrollRun[];
  audit: PayrollRunAuditEntry[];
  snapshots: Record<string, PayrollRunSnapshot>;
};

const resolveDashboardRoot = () => {
  const cwd = process.cwd();
  const dashboardSuffix = path.join('apps', 'dashboard');
  return cwd.endsWith(dashboardSuffix) ? cwd : path.join(cwd, dashboardSuffix);
};

const STORE_PATH = path.join(resolveDashboardRoot(), 'data', 'hris', 'payroll-runs.json');
const LEGACY_PROCESSING_PATH = path.join(resolveDashboardRoot(), 'data', 'hris', 'payroll-processing-runs.json');
const nowIso = () => new Date().toISOString();
const newId = (prefix: string) => `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;

const emptyState = (): PayrollRunStoreState => ({ runs: [], audit: [], snapshots: {} });

export const payrollRunIdForPack = (period: string, pack: PayrollRunPack, company?: PayrollCompany | null) =>
  company ? `payroll-${period}-${pack}-${company}` : `payroll-${period}-${pack}`;

/** DLE USD has its own id. Every other schedule keeps payroll-{period}-{pack}-{company}. */
export const payrollRunIdForScope = (
  period: string,
  pack: PayrollRunPack,
  company: PayrollCompany,
  scheduleId?: string | null,
) => {
  if (payrollScheduleScopeById(scheduleId)?.id === 'dle-usd') return `payroll-${period}-salaried-DLE-usd`;
  return `payroll-${period}-${pack}-${company}`;
};

export const resolvePayrollRunScheduleId = (
  run: Pick<UnifiedPayrollRun, 'id' | 'pack' | 'company' | 'scheduleId'> | null | undefined,
): PayrollScheduleScopeId => {
  const explicit = payrollScheduleScopeById(run?.scheduleId);
  if (explicit) return explicit.id;
  const fromId = payrollScheduleIdFromRunId(run?.id);
  if (fromId) return fromId;
  const pack = resolvePayrollRunPack(run);
  const company = resolvePayrollRunCompany(run) || 'DLE';
  return findPayrollScheduleScope(pack, company).id;
};

export const inferPayrollRunPackFromId = (runId: string): PayrollRunPack => {
  const id = String(runId || '').toLowerCase();
  if (id.includes('-daily-rate')) return 'daily-rate';
  return 'salaried';
};

export const inferPayrollCompanyFromId = (runId: string): PayrollCompany | null => {
  const id = String(runId || '').toUpperCase();
  if (id.endsWith('-DLPC') || id.includes('-DAILY-RATE-DLPC') || id.includes('-SALARIED-DLPC')) return 'DLPC';
  if (id.endsWith('-DLE') || id.includes('-DAILY-RATE-DLE') || id.includes('-SALARIED-DLE')) return 'DLE';
  return null;
};

export const resolvePayrollRunPack = (run: Pick<UnifiedPayrollRun, 'id' | 'pack'> | null | undefined): PayrollRunPack =>
  normalizePayrollRunPack(run?.pack) || inferPayrollRunPackFromId(run?.id || '') || 'salaried';

export const resolvePayrollRunCompany = (
  run: Pick<UnifiedPayrollRun, 'id' | 'company'> | null | undefined,
): PayrollCompany | null =>
  normalizePayrollCompany(run?.company) || inferPayrollCompanyFromId(run?.id || '');

export const payrollRunPeriodLabelForPack = (
  periodLabel: string,
  pack: PayrollRunPack,
  company?: PayrollCompany | null,
  scheduleId?: string | null,
) => {
  const scope = payrollScheduleScopeById(scheduleId) || (company ? findPayrollScheduleScope(pack, company) : null);
  return scope ? `${periodLabel} · ${scope.shortLabel}` : `${periodLabel} · ${payrollRunPackShortLabel(pack)}`;
};

const defaultRun = (run: Partial<UnifiedPayrollRun> & Pick<UnifiedPayrollRun, 'id' | 'period' | 'periodLabel'>): UnifiedPayrollRun => {
  const pack = normalizePayrollRunPack(run.pack) || inferPayrollRunPackFromId(run.id);
  const company = normalizePayrollCompany(run.company) || inferPayrollCompanyFromId(run.id);
  const scheduleId = resolvePayrollRunScheduleId({ ...run, pack, company });
  return {
    status: 'Draft',
    employeeCount: 0,
    grossPay: 0,
    deductions: 0,
    netPay: 0,
    employerCost: 0,
    exceptionCount: 0,
    createdAt: nowIso(),
    createdBy: 'System',
    updatedAt: nowIso(),
    updatedBy: 'System',
    artifacts: [],
    audit: [],
    ...run,
    pack,
    company,
    scheduleId,
  };
};

const parseRunJson = (raw: string): UnifiedPayrollRun | null => {
  try {
    const parsed = JSON.parse(raw) as UnifiedPayrollRun;
    if (!parsed?.id || !parsed?.period) return null;
    return defaultRun({
      ...parsed,
      artifacts: Array.isArray(parsed.artifacts) ? parsed.artifacts : [],
      audit: Array.isArray(parsed.audit) ? parsed.audit : [],
    });
  } catch {
    return null;
  }
};

const migrateLegacyRun = (legacy: any): UnifiedPayrollRun => {
  const stamp = legacy.updatedAt || legacy.createdAt || nowIso();
  const rawId = String(legacy.id || `payroll-${legacy.period}`);
  const pack = normalizePayrollRunPack(legacy.pack) || inferPayrollRunPackFromId(rawId);
  const id = rawId === `payroll-${legacy.period}` ? payrollRunIdForPack(legacy.period, 'salaried') : rawId;
  return defaultRun({
    id,
    period: legacy.period,
    periodLabel: legacy.periodLabel || legacy.period,
    pack,
    status: (legacy.status || 'Draft') as UnifiedPayrollRunStatus,
    employeeCount: Number(legacy.employeeCount || 0),
    grossPay: Number(legacy.grossPay || 0),
    deductions: Number(legacy.totalDeductions || legacy.deductions || 0),
    netPay: Number(legacy.netPay || 0),
    employerCost: Number(legacy.employerCost || 0),
    exceptionCount: Number(legacy.exceptionCount || 0),
    createdAt: legacy.createdAt || stamp,
    createdBy: legacy.createdBy || 'Legacy Import',
    updatedAt: stamp,
    updatedBy: legacy.updatedBy || legacy.createdBy || 'Legacy Import',
    audit: Array.isArray(legacy.audit)
      ? legacy.audit.map((item: any) => ({
          id: newId('aud'),
          at: item.at || stamp,
          user: item.actor || item.performedBy || 'Legacy Import',
          role: item.actor || 'Legacy Import',
          action: item.action || 'legacy-import',
          record: id,
          oldValue: item.from || null,
          newValue: item.to || null,
          reason: item.note || null,
        }))
      : [],
  });
};

const readStateFromJson = async (): Promise<PayrollRunStoreState> => {
  try {
    await access(STORE_PATH);
    const parsed = JSON.parse(await readFile(STORE_PATH, 'utf8')) as PayrollRunStoreState;
    return {
      runs: Array.isArray(parsed.runs) ? parsed.runs : [],
      audit: Array.isArray(parsed.audit) ? parsed.audit : [],
      snapshots: parsed.snapshots && typeof parsed.snapshots === 'object' ? parsed.snapshots : {},
    };
  } catch {
    try {
      await access(LEGACY_PROCESSING_PATH);
      const legacy = JSON.parse(await readFile(LEGACY_PROCESSING_PATH, 'utf8'));
      const runs = Array.isArray(legacy) ? legacy.map(migrateLegacyRun) : [];
      return { runs, audit: runs.flatMap((run) => run.audit), snapshots: {} };
    } catch {
      return emptyState();
    }
  }
};

const writeStateToJson = async (state: PayrollRunStoreState) => {
  await mkdir(path.dirname(STORE_PATH), { recursive: true });
  await writeFile(STORE_PATH, JSON.stringify(state, null, 2), 'utf8');
};

const persistRunToSql = async (run: UnifiedPayrollRun) => {
  const pool = await getDleEnterpriseDbPool();
  if (!pool) throw new Error('DLE_Enterprise database connection is unavailable.');
  await ensurePayrollSqlSchema(pool);
  await pool.request()
    .input('run_id', sql.NVarChar(80), run.id)
    .input('period_code', sql.Char(7), run.period)
    .input('run_status', sql.NVarChar(40), run.status)
    .input('employee_count', sql.Int, run.employeeCount)
    .input('gross_pay', sql.Decimal(19, 4), run.grossPay)
    .input('deductions', sql.Decimal(19, 4), run.deductions)
    .input('net_pay', sql.Decimal(19, 4), run.netPay)
    .input('employer_cost', sql.Decimal(19, 4), run.employerCost)
    .input('exception_count', sql.Int, run.exceptionCount)
    .input('run_json', sql.NVarChar(sql.MAX), JSON.stringify(run))
    .query(`
      MERGE [hris].[PayrollRuns] AS target
      USING (SELECT @run_id AS run_id) AS source
      ON target.run_id = source.run_id
      WHEN MATCHED THEN UPDATE SET
        period_code = @period_code,
        run_status = @run_status,
        employee_count = @employee_count,
        gross_pay = @gross_pay,
        deductions = @deductions,
        net_pay = @net_pay,
        employer_cost = @employer_cost,
        exception_count = @exception_count,
        run_json = @run_json,
        modified_at = SYSUTCDATETIME()
      WHEN NOT MATCHED THEN INSERT (
        run_id, period_code, run_status, employee_count, gross_pay, deductions, net_pay, employer_cost, exception_count, run_json
      ) VALUES (
        @run_id, @period_code, @run_status, @employee_count, @gross_pay, @deductions, @net_pay, @employer_cost, @exception_count, @run_json
      );
    `);
};

const persistAuditToSql = async (entry: PayrollRunAuditEntry) => {
  const pool = await getDleEnterpriseDbPool();
  if (!pool) throw new Error('DLE_Enterprise database connection is unavailable.');
  await ensurePayrollSqlSchema(pool);
  await pool.request()
    .input('audit_id', sql.NVarChar(80), entry.id)
    .input('run_id', sql.NVarChar(80), entry.record.startsWith('payroll-') ? entry.record : null)
    .input('record_ref', sql.NVarChar(120), entry.record)
    .input('at', sql.DateTime2, new Date(entry.at))
    .input('user_name', sql.NVarChar(128), entry.user)
    .input('role_name', sql.NVarChar(80), entry.role)
    .input('action', sql.NVarChar(120), entry.action)
    .input('old_value', sql.NVarChar(400), entry.oldValue || null)
    .input('new_value', sql.NVarChar(400), entry.newValue || null)
    .input('reason', sql.NVarChar(500), entry.reason || null)
    .input('comment', sql.NVarChar(1000), entry.comment || null)
    .input('ip_address', sql.NVarChar(64), entry.ip || null)
    .query(`
      MERGE [hris].[PayrollRunAudit] AS target
      USING (SELECT @audit_id AS audit_id) AS source
      ON target.audit_id = source.audit_id
      WHEN MATCHED THEN UPDATE SET
        run_id = @run_id, record_ref = @record_ref, [at] = @at, user_name = @user_name, role_name = @role_name,
        action = @action, old_value = @old_value, new_value = @new_value, reason = @reason, comment = @comment, ip_address = @ip_address
      WHEN NOT MATCHED THEN INSERT (
        audit_id, run_id, record_ref, [at], user_name, role_name, action, old_value, new_value, reason, comment, ip_address
      ) VALUES (
        @audit_id, @run_id, @record_ref, @at, @user_name, @role_name, @action, @old_value, @new_value, @reason, @comment, @ip_address
      );
    `);
};

const persistSnapshotToSql = async (runId: string, snapshot: PayrollRunSnapshot) => {
  const pool = await getDleEnterpriseDbPool();
  if (!pool) throw new Error('DLE_Enterprise database connection is unavailable.');
  await ensurePayrollSqlSchema(pool);
  await pool.request()
    .input('run_id', sql.NVarChar(80), runId)
    .input('captured_at', sql.DateTime2, new Date(snapshot.capturedAt))
    .input('captured_by', sql.NVarChar(128), snapshot.capturedBy)
    .input('action', sql.NVarChar(80), snapshot.action)
    .input('snapshot_json', sql.NVarChar(sql.MAX), JSON.stringify(snapshot))
    .query(`
      MERGE [hris].[PayrollRunSnapshots] AS target
      USING (SELECT @run_id AS run_id) AS source
      ON target.run_id = source.run_id
      WHEN MATCHED THEN UPDATE SET
        captured_at = @captured_at, captured_by = @captured_by, action = @action, snapshot_json = @snapshot_json
      WHEN NOT MATCHED THEN INSERT (run_id, captured_at, captured_by, action, snapshot_json)
      VALUES (@run_id, @captured_at, @captured_by, @action, @snapshot_json);
    `);
};

const readStateFromSql = async (): Promise<PayrollRunStoreState | null> => {
  const pool = await getDleEnterpriseDbPool();
  if (!pool) return null;
  await ensurePayrollSqlSchema(pool);

  const [runsResult, auditResult, snapshotsResult] = await Promise.all([
    pool.request().query(`SELECT run_json FROM [hris].[PayrollRuns] ORDER BY modified_at DESC`),
    pool.request().query(`SELECT TOP (500) * FROM [hris].[PayrollRunAudit] ORDER BY [at] DESC`),
    pool.request().query(`SELECT run_id, snapshot_json FROM [hris].[PayrollRunSnapshots]`),
  ]);

  const runs = runsResult.recordset
    .map((row) => parseRunJson(String(row.run_json || '')))
    .filter((run): run is UnifiedPayrollRun => Boolean(run));

  const audit: PayrollRunAuditEntry[] = auditResult.recordset.map((row) => ({
    id: String(row.audit_id),
    at: toIso(row.at) || nowIso(),
    user: String(row.user_name || ''),
    role: String(row.role_name || ''),
    action: String(row.action || ''),
    record: String(row.record_ref || row.run_id || ''),
    oldValue: row.old_value ? String(row.old_value) : null,
    newValue: row.new_value ? String(row.new_value) : null,
    reason: row.reason ? String(row.reason) : null,
    comment: row.comment ? String(row.comment) : null,
    ip: row.ip_address ? String(row.ip_address) : null,
  }));

  const snapshots: Record<string, PayrollRunSnapshot> = {};
  for (const row of snapshotsResult.recordset) {
    try {
      const snapshot = JSON.parse(String(row.snapshot_json || '')) as PayrollRunSnapshot;
      if (snapshot?.capturedAt) snapshots[String(row.run_id)] = snapshot;
    } catch {
      // ignore corrupt snapshot rows
    }
  }

  return { runs, audit, snapshots };
};

const migrateJsonToSql = async (state: PayrollRunStoreState) => {
  for (const run of state.runs) await persistRunToSql(run);
  for (const entry of state.audit.slice(0, 500)) await persistAuditToSql(entry);
  for (const [runId, snapshot] of Object.entries(state.snapshots)) await persistSnapshotToSql(runId, snapshot);
};

const readState = async (): Promise<PayrollRunStoreState> => {
  const sqlState = await readStateFromSql();
  if (sqlState && sqlState.runs.length > 0) return sqlState;

  const jsonState = await readStateFromJson();
  if (sqlState && sqlState.runs.length === 0 && jsonState.runs.length > 0) {
    await migrateJsonToSql(jsonState).catch((error) => {
      console.warn('[PayrollRunStore] JSON to SQL migration skipped:', error instanceof Error ? error.message : error);
    });
    const migrated = await readStateFromSql();
    if (migrated && migrated.runs.length > 0) return migrated;
  }

  if (sqlState) return sqlState;
  if (payrollSqlRequired()) {
    throw new Error('Payroll processing requires DLE_Enterprise on 192.168.5.5. Database connection failed or payroll tables are empty.');
  }
  return jsonState;
};

const writeState = async (state: PayrollRunStoreState) => {
  const pool = await getDleEnterpriseDbPool();
  if (!pool) {
    if (payrollSqlRequired()) {
      throw new Error('Payroll processing requires DLE_Enterprise on 192.168.5.5. Unable to save payroll run.');
    }
    await writeStateToJson(state);
    return;
  }

  await ensurePayrollSqlSchema(pool);
  for (const run of state.runs) await persistRunToSql(run);
  if (payrollJsonMirrorEnabled()) await writeStateToJson(state);
};

export const listPayrollRuns = async () => {
  const state = await readState();
  return [...state.runs].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
};

export const PAYROLL_ESS_RELEASED_STATUSES: UnifiedPayrollRunStatus[] = ['Released', 'Locked', 'Posted', 'Published', 'Closed'];

export const isPayrollRunReleasedForEmployeeAccess = (run: UnifiedPayrollRun | null | undefined) => {
  if (!run) return false;
  if (run.releasedAt) return true;
  return PAYROLL_ESS_RELEASED_STATUSES.includes(run.status);
};

export const listEmployeeAccessiblePayrollPeriods = async (limit = 24) => {
  const runs = await listPayrollRuns();
  const seen = new Set<string>();
  const periods: string[] = [];
  for (const run of runs) {
    if (!isPayrollRunReleasedForEmployeeAccess(run)) continue;
    if (!run.period || seen.has(run.period)) continue;
    seen.add(run.period);
    periods.push(run.period);
  }
  return periods.sort((a, b) => b.localeCompare(a)).slice(0, limit);
};

export const getPayrollRun = async (runId: string) => {
  const pool = await getDleEnterpriseDbPool();
  if (pool) {
    await ensurePayrollSqlSchema(pool);
    const result = await pool.request()
      .input('run_id', sql.NVarChar(80), runId)
      .query(`SELECT run_json FROM [hris].[PayrollRuns] WHERE run_id = @run_id`);
    const run = parseRunJson(String(result.recordset[0]?.run_json || ''));
    if (run) return run;
  }
  const state = await readState();
  return state.runs.find((run) => run.id === runId) || null;
};

export const listPayrollRunsForPeriod = async (period: string) => {
  const runs = await listPayrollRuns();
  return runs
    .filter((run) => run.period === period)
    .sort((a, b) => resolvePayrollRunPack(a).localeCompare(resolvePayrollRunPack(b)));
};

export const getPayrollRunForPeriod = async (
  period: string,
  pack: PayrollRunPack = 'salaried',
  company?: PayrollCompany | null,
  scheduleId?: string | null,
) => {
  const schedule = payrollScheduleScopeById(scheduleId) || (company ? findPayrollScheduleScope(pack, company) : null);
  const targetPack = schedule?.pack || pack;
  const targetCompany = schedule?.company || company || null;
  const targetId = targetCompany
    ? payrollRunIdForScope(period, targetPack, targetCompany, schedule?.id)
    : payrollRunIdForPack(period, targetPack);
  const byId = await getPayrollRun(targetId);
  if (byId && (!schedule || resolvePayrollRunScheduleId(byId) === schedule.id)) return byId;

  const matchRun = (run: UnifiedPayrollRun) => {
    if (run.period !== period) return false;
    if (schedule) return resolvePayrollRunScheduleId(run) === schedule.id;
    if (resolvePayrollRunPack(run) !== targetPack) return false;
    if (!targetCompany) return !resolvePayrollRunCompany(run);
    return resolvePayrollRunCompany(run) === targetCompany && resolvePayrollRunScheduleId(run) !== 'dle-usd';
  };

  const pool = await getDleEnterpriseDbPool();
  if (pool) {
    await ensurePayrollSqlSchema(pool);
    const result = await pool.request()
      .input('period_code', sql.Char(7), period)
      .query(`SELECT run_id, run_json FROM [hris].[PayrollRuns] WHERE period_code = @period_code ORDER BY modified_at DESC`);
    const parsed = (result.recordset || [])
      .map((row: { run_json?: string }) => parseRunJson(String(row.run_json || '')))
      .filter((run: UnifiedPayrollRun | null): run is UnifiedPayrollRun => Boolean(run));
    const match = parsed.find(matchRun);
    if (match) return match;
  }

  const state = await readState();
  const local = state.runs.filter((run) => run.period === period);
  const match = local.find((run) => run.id === targetId || matchRun(run));
  if (match) return defaultRun({ ...match, pack: resolvePayrollRunPack(match), company: resolvePayrollRunCompany(match) });
  return null;
};

export const getLatestPayrollRun = async () => {
  const runs = await listPayrollRuns();
  return runs[0] || null;
};

export const ensurePayrollRun = async (
  period: string,
  periodLabel: string,
  actor: string,
  pack: PayrollRunPack = 'salaried',
  company: PayrollCompany = 'DLE',
  scheduleId?: string | null,
) => {
  const scope = payrollScheduleScopeById(scheduleId) || findPayrollScheduleScope(pack, company);
  const existing = await getPayrollRunForPeriod(period, scope.pack, scope.company, scope.id);
  if (existing && resolvePayrollRunScheduleId(existing) === scope.id) return existing;
  const stamp = nowIso();
  const run = defaultRun({
    id: payrollRunIdForScope(period, scope.pack, scope.company, scope.id),
    period,
    periodLabel: payrollRunPeriodLabelForPack(periodLabel, scope.pack, scope.company, scope.id),
    pack: scope.pack,
    company: scope.company,
    scheduleId: scope.id,
    status: 'Draft',
    createdAt: stamp,
    createdBy: actor,
    updatedAt: stamp,
    updatedBy: actor,
  });
  await persistRunToSql(run);
  if (payrollJsonMirrorEnabled()) {
    const state = await readStateFromJson();
    state.runs.unshift(run);
    await writeStateToJson(state);
  }
  return run;
};

export const ensurePayrollRunsForPeriod = async (period: string, periodLabel: string, actor: string) => {
  const runs: UnifiedPayrollRun[] = [];
  for (const scope of payrollRunScopes()) {
    runs.push(await ensurePayrollRun(period, periodLabel, actor, scope.pack, scope.company, scope.id));
  }
  return runs;
};

export const savePayrollRun = async (run: UnifiedPayrollRun) => {
  const pack = resolvePayrollRunPack(run);
  const company = resolvePayrollRunCompany(run) || 'DLE';
  const id = run.id.startsWith(`payroll-${run.period}`) ? run.id : payrollRunIdForScope(run.period, pack, company, run.scheduleId);
  const scheduleId = resolvePayrollRunScheduleId({ ...run, id, pack, company });
  const next = {
    ...run,
    pack,
    company,
    scheduleId,
    id,
    periodLabel: run.periodLabel.includes('·') ? run.periodLabel : payrollRunPeriodLabelForPack(run.periodLabel, pack, company, scheduleId),
    updatedAt: nowIso(),
  };
  if (!(Number(next.usdNgnFx?.rate) > 0)) {
    const existing = await getPayrollRun(next.id);
    if (Number(existing?.usdNgnFx?.rate) > 0) next.usdNgnFx = existing!.usdNgnFx;
  }
  await persistRunToSql(next);
  if (payrollJsonMirrorEnabled()) {
    const state = await readStateFromJson();
    const index = state.runs.findIndex((item) => item.id === next.id);
    if (index >= 0) state.runs[index] = next;
    else state.runs.unshift(next);
    await writeStateToJson(state);
  }
  return next;
};

export const appendPayrollAudit = async (entry: Omit<PayrollRunAuditEntry, 'id' | 'at'> & { at?: string }) => {
  const row: PayrollRunAuditEntry = {
    id: newId('aud'),
    at: entry.at || nowIso(),
    ...entry,
  };
  await persistAuditToSql(row);

  const run = (await getPayrollRun(row.record)) || (await getPayrollRunForPeriod(row.record.replace(/^payroll-/, '')));
  if (run) {
    run.audit = [row, ...(run.audit || [])].slice(0, 100);
    run.updatedAt = row.at;
    await savePayrollRun(run);
  }

  if (payrollJsonMirrorEnabled()) {
    const state = await readStateFromJson();
    state.audit.unshift(row);
    if (state.audit.length > 500) state.audit.length = 500;
    await writeStateToJson(state);
  }
  return row;
};

export const payrollInputFingerprint = async (period: string) => {
  const periodCode = sanitizePayrollPeriodCode(period) || String(period || '').replace(/^per-/, '').trim();
  const periodId = periodCode ? `per-${periodCode}` : '';
  let timesheetStamp = '';
  let leaveStamp = '';
  const pool = await getDleEnterpriseDbPool();
  if (pool && periodId) {
    const result = await pool.request()
      .input('period_id', sql.NVarChar(40), periodId)
      .query(`
        SELECT
          (SELECT CONCAT(COUNT(*), ':', CONVERT(varchar(30), MAX([TimesheetDate]), 126))
             FROM [hris].[TimesheetHeaders] WHERE [PeriodId] = @period_id) AS timesheet_stamp,
          (SELECT CONCAT(COUNT(*), ':', CONVERT(varchar(30), MAX([UpdatedAt]), 126))
             FROM [hris].[LeaveApplications]) AS leave_stamp
      `);
    timesheetStamp = String(result.recordset[0]?.timesheet_stamp || '');
    leaveStamp = String(result.recordset[0]?.leave_stamp || '');
  }
  const { adjustmentsFileMtime } = await import('@/lib/payroll-period-earning-adjustments-store');
  return `${periodCode}|ts:${timesheetStamp}|leave:${leaveStamp}|adj:${adjustmentsFileMtime()}`;
};

const storedRunFx = (run?: UnifiedPayrollRun | null) =>
  Number(run?.usdNgnFx?.rate) > 0 ? run!.usdNgnFx! : null;

/** Keep the first computed USD/NGN rate for the period on every schedule run. */
export const freezePayrollRunFx = async (period: string, fx?: PayrollRunFx | null) => {
  const runs = await listPayrollRunsForPeriod(period);
  const existing = runs.map(storedRunFx).find(Boolean) || null;
  const frozen = existing || fx || await resolvePayrollRunUsdNgnRate(period).catch(() => null);
  if (!frozen || !(Number(frozen.rate) > 0)) return existing;
  for (const run of runs) {
    if (storedRunFx(run)) continue;
    run.usdNgnFx = frozen;
    await savePayrollRun(run);
  }
  return frozen;
};

export const capturePayrollSnapshot = async (runId: string, action: string, actor: string, summary: Record<string, unknown>, records: PayrollCalculationRecord[]) => {
  const runForFingerprint = await getPayrollRun(runId);
  const inputFingerprint = runForFingerprint
    ? await payrollInputFingerprint(runForFingerprint.period).catch(() => null)
    : null;
  const fx = runForFingerprint
    ? (storedRunFx(runForFingerprint) || await freezePayrollRunFx(runForFingerprint.period).catch(() => null))
    : null;
  const snapshot: PayrollRunSnapshot = {
    capturedAt: nowIso(),
    capturedBy: actor,
    action,
    summary,
    records,
    inputFingerprint,
    fx,
  };
  await persistSnapshotToSql(runId, snapshot);
  invalidateEssPortalCache();

  const run = await getPayrollRun(runId);
  if (run) {
    run.latestSnapshotAt = snapshot.capturedAt;
    if (fx && !storedRunFx(run)) run.usdNgnFx = fx;
    await savePayrollRun(run);
  }

  if (payrollJsonMirrorEnabled()) {
    const state = await readStateFromJson();
    state.snapshots[runId] = snapshot;
    await writeStateToJson(state);
  }
  return snapshot;
};

export const readPayrollSnapshot = async (runId: string) => {
  const pool = await getDleEnterpriseDbPool();
  if (pool) {
    await ensurePayrollSqlSchema(pool);
    const result = await pool.request()
      .input('run_id', sql.NVarChar(80), runId)
      .query(`SELECT snapshot_json FROM [hris].[PayrollRunSnapshots] WHERE run_id = @run_id`);
    if (result.recordset[0]?.snapshot_json) {
      return JSON.parse(String(result.recordset[0].snapshot_json)) as PayrollRunSnapshot;
    }
  }
  const state = await readState();
  return state.snapshots[runId] || null;
};

const sanitizePayrollPeriodCode = (period: string) => (/^\d{4}-\d{2}$/.test(String(period || '').trim()) ? String(period).trim() : '');

export type PayrollPeriodSnapshotRow = {
  period: string;
  runId: string;
  pack: PayrollRunPack | null;
  company: PayrollCompany | null;
  status: UnifiedPayrollRunStatus | string | null;
  payslipsGeneratedAt: string | null;
  snapshot: PayrollRunSnapshot;
};

const periodSnapshotRowFromRun = (
  period: string,
  runId: string,
  run: UnifiedPayrollRun | null,
  snapshot: PayrollRunSnapshot,
): PayrollPeriodSnapshotRow => ({
  period,
  runId,
  pack: run ? resolvePayrollRunPack(run) : inferPayrollRunPackFromId(runId),
  company: run ? resolvePayrollRunCompany(run) : inferPayrollCompanyFromId(runId),
  status: run?.status || null,
  payslipsGeneratedAt: run?.payslipsGeneratedAt || null,
  snapshot,
});

/** Every company/pack snapshot for the requested periods — ESS must not keep only the last SQL row. */
export const readAllPayrollSnapshotsByPeriods = async (periods: string[]) => {
  const safePeriods = Array.from(new Set(periods.map(sanitizePayrollPeriodCode).filter(Boolean)));
  const byPeriod = new Map<string, PayrollPeriodSnapshotRow[]>();
  if (!safePeriods.length) return byPeriod;

  const pushRow = (row: PayrollPeriodSnapshotRow) => {
    const current = byPeriod.get(row.period) || [];
    current.push(row);
    byPeriod.set(row.period, current);
  };

  const pool = await getDleEnterpriseDbPool();
  if (pool) {
    await ensurePayrollSqlSchema(pool);
    const periodList = safePeriods.map((period) => `'${period.replace(/'/g, "''")}'`).join(', ');
    const result = await pool.request().query(`
      SELECT r.period_code, r.run_id, r.run_json, s.snapshot_json
      FROM [hris].[PayrollRuns] r
      INNER JOIN [hris].[PayrollRunSnapshots] s
        ON s.run_id = r.run_id
      WHERE r.period_code IN (${periodList})
    `);
    for (const row of result.recordset || []) {
      const period = String(row.period_code || '').trim();
      const runId = String(row.run_id || '').trim();
      if (!period || !runId) continue;
      try {
        const snapshot = JSON.parse(String(row.snapshot_json || '')) as PayrollRunSnapshot;
        if (!snapshot?.records?.length) continue;
        pushRow(periodSnapshotRowFromRun(period, runId, parseRunJson(String(row.run_json || '')), snapshot));
      } catch {
        continue;
      }
    }
    return byPeriod;
  }

  const state = await readState();
  for (const period of safePeriods) {
    for (const run of state.runs.filter((item) => item.period === period)) {
      const snapshot = state.snapshots[run.id];
      if (snapshot?.records?.length) pushRow(periodSnapshotRowFromRun(period, run.id, run, snapshot));
    }
  }
  return byPeriod;
};

const payrollRecordMatchesEmployee = (record: PayrollCalculationRecord, employeeCode: string) => {
  const code = employeeCode.trim().toUpperCase();
  return [
    record.employeeCode,
    record.sageActual?.directoryEmployeeCode,
    record.sageActual?.employeeCode,
  ].some((value) => String(value || '').trim().toUpperCase() === code);
};

export type LatestEmployeePayrollRunRecord = {
  period: string;
  periodLabel: string;
  runId: string;
  processedAt: string | null;
  record: PayrollCalculationRecord;
};

/** Latest payroll snapshot lines for an employee — used on C-code profiles instead of leftover package amounts. */
export const findLatestPayrollRunRecordForEmployee = async (
  employeeCode: string,
  options?: { pack?: PayrollRunPack | null },
): Promise<LatestEmployeePayrollRunRecord | null> => {
  const code = String(employeeCode || '').trim().toUpperCase();
  if (!code) return null;
  const state = await readState();
  const pack = options?.pack || null;
  const runs = [...state.runs]
    .filter((run) => !pack || resolvePayrollRunPack(run) === pack)
    .sort((a, b) => {
      const period = b.period.localeCompare(a.period);
      if (period) return period;
      const released = Number(isPayrollRunReleasedForEmployeeAccess(b)) - Number(isPayrollRunReleasedForEmployeeAccess(a));
      if (released) return released;
      return b.updatedAt.localeCompare(a.updatedAt);
    });

  for (const run of runs.slice(0, 16)) {
    const snapshot = state.snapshots[run.id] || await readPayrollSnapshot(run.id);
    const record = snapshot?.records?.find((row) => payrollRecordMatchesEmployee(row, code));
    if (!record) continue;
    const hasLines = Array.isArray(record.earningLines)
      && record.earningLines.some((line) => Number(line.amount || 0) !== 0);
    if (!hasLines && !(Number(record.grossPay || 0) > 0)) continue;
    return {
      period: run.period,
      periodLabel: run.periodLabel,
      runId: run.id,
      processedAt: run.releasedAt || run.payslipsGeneratedAt || snapshot?.capturedAt || run.updatedAt || null,
      record,
    };
  }
  return null;
};

export const readPayrollSnapshotsByPeriods = async (periods: string[]) => {
  const snapshots = new Map<string, PayrollRunSnapshot>();
  const all = await readAllPayrollSnapshotsByPeriods(periods);
  for (const [period, rows] of all.entries()) {
    const last = rows[rows.length - 1];
    if (last) snapshots.set(period, last.snapshot);
  }
  return snapshots;
};

export const appendPayrollArtifact = async (
  runId: string,
  artifact: Omit<PayrollRunArtifact, 'id' | 'generatedAt'> & { generatedAt?: string },
) => {
  const run = await getPayrollRun(runId);
  if (!run) throw new Error('Payroll run not found.');
  const row: PayrollRunArtifact = {
    id: newId('artifact'),
    generatedAt: artifact.generatedAt || nowIso(),
    ...artifact,
  };
  run.artifacts = [row, ...(run.artifacts || [])];
  run.updatedAt = row.generatedAt;
  return savePayrollRun(run);
};

export const listPayrollAudit = async (limit = 200) => {
  const pool = await getDleEnterpriseDbPool();
  if (pool) {
    await ensurePayrollSqlSchema(pool);
    const result = await pool.request()
      .input('limit', sql.Int, limit)
      .query(`SELECT TOP (@limit) * FROM [hris].[PayrollRunAudit] ORDER BY [at] DESC`);
    return result.recordset.map((row) => ({
      id: String(row.audit_id),
      at: toIso(row.at) || nowIso(),
      user: String(row.user_name || ''),
      role: String(row.role_name || ''),
      action: String(row.action || ''),
      record: String(row.record_ref || row.run_id || ''),
      oldValue: row.old_value ? String(row.old_value) : null,
      newValue: row.new_value ? String(row.new_value) : null,
      reason: row.reason ? String(row.reason) : null,
      comment: row.comment ? String(row.comment) : null,
      ip: row.ip_address ? String(row.ip_address) : null,
    }));
  }
  const state = await readState();
  return state.audit.slice(0, limit);
};
