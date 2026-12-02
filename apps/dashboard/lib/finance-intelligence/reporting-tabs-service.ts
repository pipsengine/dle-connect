import sql from 'mssql';
import { buildFinanceExecutiveOverview } from '@/lib/finance-intelligence/executive-overview-service';
import { canViewAllPaymentRequests, type PaymentAccessActor } from '@/lib/finance-intelligence/payment-access';
import { resolveReportingFilters, type ReportingFilters } from '@/lib/finance-intelligence/reporting-dashboard';
import { buildReportExport, reportFileName, type ReportExportFormat } from '@/lib/finance-intelligence/reporting-export';
import type { ReportingReport } from '@/lib/finance-intelligence/reporting-dashboard';
import {
  buildReportingTab,
  planReportingTabAction,
  reportingTabCatalogue,
  REPORTING_TAB_IDS,
  type ReportingTabCommand,
  type ReportingTabFacts,
  type ReportingTabId,
  type ReportingTabPack,
  type ReportingTabReport,
  type ReportingTabSchedule,
  type ReportingTabSignOff,
  type ReportingTabVersion,
} from '@/lib/finance-intelligence/reporting-tabs';
import { ensureFinanceDb } from '@/lib/finance-intelligence/store';

export const canReadFinanceReports = (actor: PaymentAccessActor) => canViewAllPaymentRequests(actor);

const text = (value: unknown) => String(value || '');
const iso = (value: unknown) => (value ? new Date(String(value)).toISOString() : null);
const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`.slice(0, 60);

const readJson = (value: unknown) => {
  try {
    const parsed = JSON.parse(text(value) || '{}');
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
};

const emptyFacts = (filters: ReportingTabFacts['filters'], now: Date): ReportingTabFacts => ({
  now: now.toISOString(),
  ledgerConnected: false,
  filters,
  reports: [],
  versions: [],
  signOffs: [],
  packs: [],
  schedules: [],
  paymentOpex: null,
});

const loadFacts = async (pool: sql.ConnectionPool, filters: ReportingTabFacts['filters'], now: Date, tab: ReportingTabId): Promise<ReportingTabFacts> => {
  const [reports, versions, signOffs, packs, distributions, ledger] = await Promise.all([
    pool.request().query(`
SELECT [ReportCode] AS code, [ReportName] AS name, [Category] AS category, [Status] AS status,
  [PendingSignOffCount] AS pendingSignOff, [LastGeneratedAt] AS lastGeneratedAt
FROM [finance].[Reports]`),
    pool.request().query(`
SELECT [ReportId] AS reportId, [VersionNumber] AS version, [CreatedAt] AS at
FROM [finance].[ReportVersions]`),
    pool.request().query(`
SELECT [ReportId] AS reportId, [Status] AS status, [SignerName] AS signerName, [CreatedAt] AS at
FROM [finance].[ReportSignOffs]
ORDER BY [CreatedAt] DESC`),
    pool.request().query(`
SELECT [PackId] AS id, [PackType] AS type, [PackName] AS name, [PeriodLabel] AS period,
  [Status] AS status, [CreatedAt] AS createdAt, [UpdatedAt] AS updatedAt
FROM [finance].[FinancePacks]
ORDER BY [UpdatedAt] DESC`),
    pool.request().query(`
SELECT [DistributionId] AS id, [ReportId] AS reportId, [RecipientsJson] AS recipientsJson,
  [ScheduledFor] AS nextRun, [Status] AS status, [DeliveredAt] AS lastRun, [CreatedAt] AS createdAt
FROM [finance].[ReportDistributions]
ORDER BY [CreatedAt] DESC`),
    pool.request().query(`SELECT TOP 1 [Status] AS status FROM [finance].[IntegrationStatus]`),
  ]);
  const versionMax = new Map<string, number>();
  const versionRows: ReportingTabVersion[] = [];
  for (const row of versions.recordset || []) {
    const reportId = text(row.reportId);
    const version = Number(row.version || 0);
    versionMax.set(reportId, Math.max(versionMax.get(reportId) || 0, version));
    if (row.at) versionRows.push({ reportId, at: new Date(row.at).toISOString() });
  }
  const reportRows: ReportingTabReport[] = (reports.recordset || []).map((row) => ({
    code: text(row.code),
    name: text(row.name),
    category: text(row.category),
    status: text(row.status) || 'Draft',
    pendingSignOff: Number(row.pendingSignOff || 0),
    lastGeneratedAt: iso(row.lastGeneratedAt),
    version: versionMax.get(text(row.code)) || 0,
  }));
  const signOffRows: ReportingTabSignOff[] = (signOffs.recordset || []).map((row) => ({
    reportId: text(row.reportId),
    status: text(row.status),
    signerName: text(row.signerName),
    at: iso(row.at) || '',
  }));
  const packRows: ReportingTabPack[] = (packs.recordset || []).map((row) => ({
    id: text(row.id),
    type: text(row.type),
    name: text(row.name),
    period: text(row.period),
    status: text(row.status) || 'Draft',
    createdAt: iso(row.createdAt) || '',
    updatedAt: iso(row.updatedAt) || '',
  }));
  const catalogue = new Map(reportingTabCatalogue('schedules').map((item) => [item.id, item]));
  const scheduleRows: ReportingTabSchedule[] = (distributions.recordset || []).map((row) => {
    const meta = readJson(row.recipientsJson);
    const linked = catalogue.get(text(row.reportId));
    return {
      id: text(row.id),
      reportId: text(row.reportId) || null,
      name: text(meta.name) || linked?.name || 'Schedule',
      category: text(meta.category) || linked?.category || 'Custom / Others',
      frequency: text(meta.frequency) || 'Monthly',
      nextRun: iso(row.nextRun),
      lastRun: iso(row.lastRun),
      status: text(row.status) || 'Scheduled',
      recipients: text(meta.recipients),
      lastResult: text(meta.lastResult) || text(row.status),
      createdAt: iso(row.createdAt) || '',
    };
  });
  let paymentOpex: number | null = null;
  if (tab === 'management') {
    const overview = await buildFinanceExecutiveOverview({
      company: filters.company,
      year: filters.year,
      period: filters.period,
      currency: filters.currency,
    }, now).catch(() => null);
    const value = overview?.metrics.find((item) => item.label === 'Operating Expenses')?.value;
    paymentOpex = typeof value === 'number' ? value : null;
  }
  return {
    now: now.toISOString(),
    ledgerConnected: /healthy|optimal|connected/i.test(text(ledger.recordset?.[0]?.status)),
    filters,
    reports: reportRows,
    versions: versionRows,
    signOffs: signOffRows,
    packs: packRows,
    schedules: scheduleRows,
    paymentOpex,
  };
};

const audit = async (tx: sql.Transaction, actor: { actorCode: string; actorName: string }, type: string, resourceId: string, detail: unknown) => {
  await new sql.Request(tx)
    .input('id', sql.NVarChar(60), newId('aud'))
    .input('type', sql.NVarChar(80), type)
    .input('actor', sql.NVarChar(60), actor.actorCode)
    .input('name', sql.NVarChar(200), actor.actorName)
    .input('resource', sql.NVarChar(120), resourceId)
    .input('detail', sql.NVarChar(sql.MAX), JSON.stringify(detail))
    .query(`
INSERT INTO [finance].[AuditEvents] ([EventId], [EventType], [ActorCode], [ActorName], [ResourceType], [ResourceId], [DetailJson])
VALUES (@id, @type, @actor, @name, N'Report', @resource, @detail)`);
};

const applyCommand = async (pool: sql.ConnectionPool, command: ReportingTabCommand, actor: { actorCode: string; actorName: string }) => {
  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    if (command.kind === 'generate') {
      await new sql.Request(tx)
        .input('code', sql.NVarChar(60), command.reportCode)
        .input('name', sql.NVarChar(200), command.name)
        .input('category', sql.NVarChar(80), command.category)
        .input('actor', sql.NVarChar(120), actor.actorCode)
        .query(`
IF NOT EXISTS (SELECT 1 FROM [finance].[Reports] WHERE [ReportCode] = @code)
  INSERT INTO [finance].[Reports] ([ReportId], [ReportCode], [ReportName], [Category], [Status], [CreatedBy])
  VALUES (@code, @code, @name, @category, N'Draft', @actor);
UPDATE [finance].[Reports]
SET [Status] = N'Generated', [LastGeneratedAt] = SYSUTCDATETIME(), [UpdatedAt] = SYSUTCDATETIME()
WHERE [ReportCode] = @code;`);
      await new sql.Request(tx)
        .input('id', sql.NVarChar(60), newId('ver'))
        .input('code', sql.NVarChar(60), command.reportCode)
        .input('actor', sql.NVarChar(120), actor.actorCode)
        .input('snapshot', sql.NVarChar(sql.MAX), JSON.stringify(command.snapshot))
        .query(`
DECLARE @next INT = ISNULL((SELECT MAX([VersionNumber]) FROM [finance].[ReportVersions] WHERE [ReportId] = @code), 0) + 1;
INSERT INTO [finance].[ReportVersions] ([VersionId], [ReportId], [VersionNumber], [SnapshotJson], [CreatedBy])
VALUES (@id, @code, @next, @snapshot, @actor);`);
      await audit(tx, actor, 'report.generate', command.reportCode, command.snapshot);
    } else if (command.kind === 'signoff') {
      await new sql.Request(tx)
        .input('id', sql.NVarChar(60), newId('sig'))
        .input('code', sql.NVarChar(60), command.reportCode)
        .input('actor', sql.NVarChar(60), actor.actorCode)
        .input('name', sql.NVarChar(200), actor.actorName)
        .input('comment', sql.NVarChar(sql.MAX), command.comment)
        .query(`
INSERT INTO [finance].[ReportSignOffs] ([SignOffId], [ReportId], [SignerCode], [SignerName], [Status], [Comment])
VALUES (@id, @code, @actor, @name, N'Pending', @comment);
UPDATE [finance].[Reports]
SET [Status] = N'In Review', [PendingSignOffCount] = [PendingSignOffCount] + 1, [UpdatedAt] = SYSUTCDATETIME()
WHERE [ReportCode] = @code;`);
      await audit(tx, actor, 'report.signoff', command.reportCode, { comment: command.comment });
    } else if (command.kind === 'approve') {
      await new sql.Request(tx)
        .input('code', sql.NVarChar(60), command.reportCode)
        .input('actor', sql.NVarChar(60), actor.actorCode)
        .input('name', sql.NVarChar(200), actor.actorName)
        .query(`
UPDATE [finance].[ReportSignOffs]
SET [Status] = N'Approved', [SignedAt] = SYSUTCDATETIME(), [SignerCode] = @actor, [SignerName] = @name
WHERE [ReportId] = @code AND [Status] IN (N'Pending', N'Awaiting', N'In Review');
UPDATE [finance].[Reports]
SET [Status] = N'Approved', [PendingSignOffCount] = 0, [UpdatedAt] = SYSUTCDATETIME()
WHERE [ReportCode] = @code;`);
      await audit(tx, actor, 'report.approve', command.reportCode, {});
    } else if (command.kind === 'pack') {
      const id = newId('pack');
      await new sql.Request(tx)
        .input('id', sql.NVarChar(60), id)
        .input('type', sql.NVarChar(80), command.packType)
        .input('name', sql.NVarChar(200), command.name)
        .input('period', sql.NVarChar(80), command.period)
        .input('actor', sql.NVarChar(120), actor.actorCode)
        .query(`
INSERT INTO [finance].[FinancePacks] ([PackId], [PackType], [PackName], [PeriodLabel], [Status], [CreatedBy])
VALUES (@id, @type, @name, @period, N'Draft', @actor);`);
      await audit(tx, actor, 'pack.create', id, { name: command.name, type: command.packType });
    } else if (command.kind === 'schedule') {
      const id = newId('sch');
      await new sql.Request(tx)
        .input('id', sql.NVarChar(60), id)
        .input('report', sql.NVarChar(60), command.reportCode)
        .input('when', sql.DateTime2, command.nextRun ? new Date(command.nextRun) : null)
        .input('meta', sql.NVarChar(sql.MAX), JSON.stringify({
          name: command.name,
          frequency: command.frequency,
          recipients: command.recipients,
          category: command.category,
          lastResult: 'Scheduled',
        }))
        .query(`
INSERT INTO [finance].[ReportDistributions] ([DistributionId], [ReportId], [Channel], [RecipientsJson], [ScheduledFor], [Status])
VALUES (@id, @report, N'Email', @meta, @when, N'Scheduled');`);
      await audit(tx, actor, 'schedule.create', id, { name: command.name, frequency: command.frequency });
    } else if (command.kind === 'schedule-status') {
      await new sql.Request(tx)
        .input('id', sql.NVarChar(60), command.id)
        .input('status', sql.NVarChar(40), command.status)
        .query(`
UPDATE [finance].[ReportDistributions]
SET [Status] = @status,
    [DeliveredAt] = CASE WHEN @status = N'Completed' THEN SYSUTCDATETIME() ELSE [DeliveredAt] END
WHERE [DistributionId] = @id;`);
      await audit(tx, actor, 'schedule.update', command.id, { status: command.status });
    } else if (command.kind === 'schedule-edit') {
      await new sql.Request(tx)
        .input('id', sql.NVarChar(60), command.id)
        .input('when', sql.DateTime2, command.nextRun ? new Date(command.nextRun) : null)
        .input('meta', sql.NVarChar(sql.MAX), JSON.stringify({
          name: command.name,
          frequency: command.frequency,
          recipients: command.recipients,
          category: command.category,
          lastResult: 'Scheduled',
        }))
        .query(`
UPDATE [finance].[ReportDistributions]
SET [RecipientsJson] = @meta, [ScheduledFor] = @when
WHERE [DistributionId] = @id;`);
      await audit(tx, actor, 'schedule.edit', command.id, { name: command.name });
    }
    await tx.commit();
  } catch (error) {
    await tx.rollback().catch(() => undefined);
    throw error;
  }
};

export const isReportingTab = (value: string): value is ReportingTabId =>
  (REPORTING_TAB_IDS as readonly string[]).includes(value);

export const loadReportingTab = async (tab: ReportingTabId, input?: Partial<ReportingFilters>, now = new Date()) => {
  const filters = resolveReportingFilters(input, now);
  const pool = await ensureFinanceDb().catch(() => null);
  const facts = pool ? await loadFacts(pool, filters, now, tab).catch(() => emptyFacts(filters, now)) : emptyFacts(filters, now);
  return buildReportingTab(tab, facts);
};

export const applyReportingTabAction = async (input: {
  tab: ReportingTabId;
  action: string;
  id?: string;
  values?: Record<string, string>;
  filters?: Partial<ReportingFilters>;
  actor: { actorCode: string; actorName: string };
  now?: Date;
}) => {
  const now = input.now || new Date();
  const filters = resolveReportingFilters(input.filters, now);
  const pool = await ensureFinanceDb();
  if (!pool) throw new Error('The finance database is unavailable.');
  const facts = await loadFacts(pool, filters, now, input.tab);
  const command = planReportingTabAction({
    tab: input.tab,
    action: input.action,
    id: input.id,
    values: input.values,
    facts,
  });
  await applyCommand(pool, command, input.actor);
  const next = await loadFacts(pool, filters, now, input.tab);
  return buildReportingTab(input.tab, next);
};

export const exportReportingTabRow = async (id: string, format: ReportExportFormat, input?: Partial<ReportingFilters>, now = new Date()) => {
  const filters = resolveReportingFilters(input, now);
  const pool = await ensureFinanceDb();
  if (!pool) return null;
  const facts = await loadFacts(pool, filters, now, 'schedules');
  const catalogue = reportingTabCatalogue('schedules').find((item) => item.id === id);
  const pack = facts.packs.find((item) => item.id === id);
  const schedule = facts.schedules.find((item) => item.id === id);
  const stored = facts.reports.find((item) => item.code === id);
  const report: ReportingReport | null = catalogue ? {
    id: catalogue.id,
    name: catalogue.name,
    category: catalogue.category,
    period: `${filters.period} ${filters.year}`,
    status: stored?.status || 'Not generated',
    generated: stored?.lastGeneratedAt || '—',
    href: catalogue.href,
  } : pack ? {
    id: pack.id,
    name: pack.name,
    category: pack.type,
    period: pack.period,
    status: pack.status,
    generated: pack.updatedAt,
    href: '/finance/reporting/packs',
  } : schedule ? {
    id: schedule.id,
    name: schedule.name,
    category: schedule.category,
    period: `${filters.period} ${filters.year}`,
    status: schedule.status,
    generated: schedule.lastRun || '—',
    href: '/finance/distribution/scheduled',
  } : null;
  if (!report) return null;
  return { report, file: buildReportExport(report, format), fileName: reportFileName(report, format) };
};
