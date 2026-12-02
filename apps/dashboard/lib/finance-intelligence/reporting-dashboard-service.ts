import sql from 'mssql';
import { canViewAllPaymentRequests, type PaymentAccessActor } from '@/lib/finance-intelligence/payment-access';
import {
  buildReportingDashboard,
  resolveReportingFilters,
  type ReportingDashboardFacts,
  type ReportingFilters,
  type ReportingRegisterFact,
  type ReportingVersionFact,
} from '@/lib/finance-intelligence/reporting-dashboard';
import { ensureFinanceDb } from '@/lib/finance-intelligence/store';

const num = (value: unknown) => {
  const amount = Number(value ?? 0);
  return Number.isFinite(amount) ? amount : 0;
};

const safe = async <T>(label: string, run: () => Promise<T>, fallback: T): Promise<T> => {
  try {
    return await run();
  } catch (error) {
    console.error(`[finance] reporting dashboard ${label} failed`, error);
    return fallback;
  }
};

export const canReadFinanceReports = (actor: PaymentAccessActor) => canViewAllPaymentRequests(actor);

const readVersions = async (pool: sql.ConnectionPool): Promise<ReportingVersionFact[]> => {
  const result = await pool.request().query(`
SELECT TOP 2000
  v.[ReportId] AS reportId,
  r.[Category] AS category,
  r.[ReportName] AS name,
  v.[CreatedAt] AS at
FROM [finance].[ReportVersions] v
INNER JOIN [finance].[Reports] r ON r.[ReportId] = v.[ReportId]
ORDER BY v.[CreatedAt] DESC
`);
  return (result.recordset || []).map((row) => ({
    reportId: String(row.reportId || ''),
    category: String(row.category || ''),
    name: String(row.name || ''),
    at: row.at ? new Date(row.at).toISOString() : '',
  })).filter((row) => row.at);
};

const readRegister = async (pool: sql.ConnectionPool): Promise<ReportingRegisterFact[]> => {
  const result = await pool.request().query(`
SELECT [ReportId] AS id, [ReportCode] AS code, [ReportName] AS name, [Category] AS category,
  [Status] AS status, [PendingSignOffCount] AS pendingSignOff, [LastGeneratedAt] AS lastGeneratedAt
FROM [finance].[Reports]
`);
  return (result.recordset || []).map((row) => ({
    id: String(row.id || ''),
    code: String(row.code || ''),
    name: String(row.name || ''),
    category: String(row.category || ''),
    status: String(row.status || ''),
    pendingSignOff: num(row.pendingSignOff),
    lastGeneratedAt: row.lastGeneratedAt ? new Date(row.lastGeneratedAt).toISOString() : null,
  }));
};

const countBetween = async (pool: sql.ConnectionPool, table: string, year: number, month: number, extra = '') => {
  const start = new Date(Date.UTC(year, month - 1, 1));
  const end = new Date(Date.UTC(year, month, 1));
  const result = await pool.request()
    .input('start', sql.DateTime2, start)
    .input('end', sql.DateTime2, end)
    .query(`SELECT COUNT(1) AS count FROM ${table} WHERE [CreatedAt] >= @start AND [CreatedAt] < @end ${extra}`);
  return num(result.recordset?.[0]?.count);
};

const countWhere = async (pool: sql.ConnectionPool, query: string) => {
  const result = await pool.request().query(query);
  return num(result.recordset?.[0]?.count);
};

const readDownloads = async (pool: sql.ConnectionPool) => {
  const result = await pool.request().query(`
SELECT TOP 2000 [CreatedAt] AS at
FROM [finance].[AuditEvents]
WHERE [EventType] = N'report.export'
ORDER BY [CreatedAt] DESC
`);
  return (result.recordset || []).map((row) => ({ at: row.at ? new Date(row.at).toISOString() : '' })).filter((row) => row.at);
};

const ledgerConnected = async (pool: sql.ConnectionPool) => {
  const result = await pool.request().query(`
SELECT TOP 1 [Status] AS status FROM [finance].[IntegrationStatus]
`);
  return /healthy|optimal|connected/i.test(String(result.recordset?.[0]?.status || ''));
};

export const buildFinanceReportingDashboard = async (input?: Partial<ReportingFilters>, now = new Date()) => {
  const filters = resolveReportingFilters(input, now);
  const pool = await ensureFinanceDb().catch(() => null);
  const facts: ReportingDashboardFacts = {
    now: now.toISOString(),
    connected: Boolean(pool),
    ledgerConnected: false,
    filters,
    versions: [],
    register: [],
    scheduled: 0,
    scheduledPrevious: 0,
    pendingSignOff: 0,
    pendingSignOffPrevious: 0,
    exceptionsOpen: 0,
    exceptionsPrevious: 0,
    failedDeliveries: 0,
    downloads: [],
  };
  if (!pool) return buildReportingDashboard(facts);
  const [versions, register, scheduled, pendingSignOff, exceptionsOpen, exceptionsPrevious, failedDeliveries, downloads, ledger] = await Promise.all([
    safe('versions', () => readVersions(pool), []),
    safe('register', () => readRegister(pool), []),
    safe('scheduled', () => countWhere(pool, `SELECT COUNT(1) AS count FROM [finance].[ReportDistributions] WHERE [Status] = N'Scheduled'`), 0),
    safe('signoff', () => countWhere(pool, `SELECT COUNT(1) AS count FROM [finance].[ReportSignOffs] WHERE [Status] IN (N'Pending', N'Awaiting', N'In Review')`), 0),
    safe('exceptions', () => countWhere(pool, `SELECT COUNT(1) AS count FROM [finance].[Exceptions] WHERE [Status] = N'Open'`), 0),
    safe('exceptions-prior', () => countBetween(pool, '[finance].[Exceptions]', filters.yearNumber - 1, filters.month), 0),
    safe('failed', () => countWhere(pool, `SELECT COUNT(1) AS count FROM [finance].[ReportDistributions] WHERE [Status] = N'Failed'`), 0),
    safe('downloads', () => readDownloads(pool), []),
    safe('ledger', () => ledgerConnected(pool), false),
  ]);
  const priorScheduled = await safe('scheduled-prior', () => countBetween(pool, '[finance].[ReportDistributions]', filters.yearNumber - 1, filters.month, `AND [Status] = N'Scheduled'`), 0);
  return buildReportingDashboard({
    ...facts,
    connected: true,
    ledgerConnected: ledger,
    versions,
    register,
    scheduled,
    scheduledPrevious: priorScheduled,
    pendingSignOff,
    pendingSignOffPrevious: 0,
    exceptionsOpen,
    exceptionsPrevious,
    failedDeliveries,
    downloads,
  });
};

export const findReportingReport = async (id: string, input?: Partial<ReportingFilters>, now = new Date()) => {
  const snapshot = await buildFinanceReportingDashboard(input, now);
  return snapshot.reports.find((report) => report.id === id) || null;
};

export const recordReportExport = async (input: { reportId: string; format: string; actorCode: string; actorName: string }) => {
  const pool = await ensureFinanceDb().catch(() => null);
  if (!pool) return;
  await pool.request()
    .input('id', sql.NVarChar(60), `exp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
    .input('actor', sql.NVarChar(60), input.actorCode)
    .input('name', sql.NVarChar(200), input.actorName)
    .input('resource', sql.NVarChar(120), input.reportId)
    .input('detail', sql.NVarChar(sql.MAX), JSON.stringify({ format: input.format }))
    .query(`
INSERT INTO [finance].[AuditEvents] ([EventId], [EventType], [ActorCode], [ActorName], [ResourceType], [ResourceId], [DetailJson])
VALUES (@id, N'report.export', @actor, @name, N'Report', @resource, @detail)
`);
};
