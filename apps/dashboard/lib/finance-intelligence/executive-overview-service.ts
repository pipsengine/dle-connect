import sql from 'mssql';
import { connectSageX3 } from '@/lib/sage-x3-suppliers';
import {
  buildExecutiveOverview,
  parseExecutiveFilters,
  type ExecutiveFacts,
  type ExecutiveFilters,
  type ExecutiveMonthFact,
  type ExecutiveProjectFact,
  type ResolvedExecutiveFilters,
} from '@/lib/finance-intelligence/executive-overview';
import { buildFinanceBadges, ensureFinanceDb } from '@/lib/finance-intelligence/store';
import { addLabourToActuals } from '@/lib/projects-engineering/project-labour-actuals';
import { loadProjectLabourActuals } from '@/lib/projects-engineering/project-labour-actuals-store';

const LINE_CTE = `
WITH lines AS (
  SELECT
    COALESCE(NULLIF(TRY_CONVERT(decimal(19,4), JSON_VALUE([PayloadJson], '$.amountNgn')), 0), [NetAmount], 0) AS amt,
    COALESCE([PaidAt], [UpdatedAt]) AS paidDate,
    LOWER(LTRIM(RTRIM(ISNULL([Status], N'')))) AS statusKey,
    LOWER(LTRIM(RTRIM(ISNULL([PaymentType], N'')))) AS typeKey,
    LOWER(LTRIM(RTRIM(ISNULL([ProjectCode], N'')))) AS projectCode,
    CASE WHEN [PaidAt] IS NOT NULL THEN 1 ELSE 0 END AS hasPaidAt
  FROM [finance].[PaymentRequests]
),
flags AS (
  SELECT
    amt,
    paidDate,
    projectCode,
    CASE
      WHEN hasPaidAt = 1 OR statusKey IN (
        N'paid', N'awaiting retirement', N'retirement submitted', N'treasury verification',
        N'finance verification', N'retired', N'completed', N'closed'
      ) THEN 1 ELSE 0
    END AS isPaid,
    CASE
      WHEN hasPaidAt = 0 AND statusKey IN (
        N'pending approval', N'submitted', N'finance review', N'approved',
        N'ready for treasury', N'payment scheduled', N'payment processing', N'partially paid'
      ) THEN 1 ELSE 0
    END AS isCommitment,
    CASE
      WHEN hasPaidAt = 0 AND statusKey IN (N'ready for treasury', N'approved', N'partially paid') THEN 1 ELSE 0
    END AS isReady,
    CASE
      WHEN typeKey <> N'cash advance payment' OR statusKey IN (N'retired', N'completed', N'closed') THEN 1 ELSE 0
    END AS countsAsOpex
  FROM lines
)
`;

const num = (value: unknown) => {
  const amount = Number(value ?? 0);
  return Number.isFinite(amount) ? amount : 0;
};

const windowFor = (filters: ResolvedExecutiveFilters) => {
  const month = String(filters.month).padStart(2, '0');
  const nextMonth = filters.month === 12 ? 1 : filters.month + 1;
  const nextYear = filters.month === 12 ? filters.yearNumber + 1 : filters.yearNumber;
  const asOf = new Date(`${nextYear}-${String(nextMonth).padStart(2, '0')}-01T00:00:00+01:00`);
  const lyAsOf = new Date(`${nextYear - 1}-${String(nextMonth).padStart(2, '0')}-01T00:00:00+01:00`);
  return {
    asOf,
    lyAsOf,
    ytdStart: new Date(`${filters.yearNumber}-01-01T00:00:00+01:00`),
    lyStart: new Date(`${filters.yearNumber - 1}-01-01T00:00:00+01:00`),
    ytdPeriod: `${filters.yearNumber}-01`,
    currentPeriod: `${filters.yearNumber}-${month}`,
    lyPeriod: `${filters.yearNumber - 1}-01`,
    lyCurrentPeriod: `${filters.yearNumber - 1}-${month}`,
  };
};

const safe = async <T>(label: string, run: () => Promise<T>, fallback: T): Promise<T> => {
  try {
    return await run();
  } catch (error) {
    console.error(`[finance] executive overview ${label} failed`, error);
    return fallback;
  }
};

let sageCache: { at: number; connected: boolean } | null = null;
let sageInflight: Promise<boolean> | null = null;

const probeSageLedger = async () => {
  if (sageCache && Date.now() - sageCache.at < 120_000) return sageCache.connected;
  if (!sageInflight) {
    sageInflight = (async () => {
      const pool = await connectSageX3();
      try {
        await pool.request().query('SELECT DB_NAME() AS name');
        return true;
      } finally {
        await pool.close().catch(() => undefined);
      }
    })()
      .catch(() => false)
      .then((connected) => {
        sageCache = { at: Date.now(), connected };
        sageInflight = null;
        return connected;
      });
  }
  return Promise.race([
    sageInflight,
    new Promise<boolean>((resolve) => setTimeout(() => resolve(sageCache?.connected ?? false), 2000)),
  ]);
};

const readPayments = async (pool: sql.ConnectionPool, filters: ResolvedExecutiveFilters) => {
  const clock = windowFor(filters);
  const result = await pool.request()
    .input('ytdStart', sql.DateTime2, clock.ytdStart)
    .input('asOf', sql.DateTime2, clock.asOf)
    .input('lyStart', sql.DateTime2, clock.lyStart)
    .input('lyAsOf', sql.DateTime2, clock.lyAsOf)
    .query(`
${LINE_CTE}
SELECT
  YEAR(paidDate) AS yr,
  MONTH(paidDate) AS mon,
  SUM(CASE WHEN countsAsOpex = 1 THEN amt ELSE 0 END) AS expense,
  SUM(amt) AS outflow
FROM flags
WHERE isPaid = 1
  AND paidDate IS NOT NULL
  AND (
    (paidDate >= @ytdStart AND paidDate < @asOf)
    OR (paidDate >= @lyStart AND paidDate < @lyAsOf)
  )
GROUP BY YEAR(paidDate), MONTH(paidDate)
`);
  let opexYtd = 0;
  let opexLy = 0;
  let paidYtd = 0;
  const months: ExecutiveMonthFact[] = [];
  for (const row of result.recordset || []) {
    const year = num(row.yr);
    const month = num(row.mon);
    if (year === filters.yearNumber) {
      opexYtd += num(row.expense);
      paidYtd += num(row.outflow);
      months.push({ month, expense: num(row.expense), outflow: num(row.outflow) });
    } else if (year === filters.yearNumber - 1) {
      opexLy += num(row.expense);
    }
  }
  return { opexYtd, opexLy, paidYtd, months };
};

const readReady = async (pool: sql.ConnectionPool) => {
  const result = await pool.request().query(`
${LINE_CTE}
SELECT SUM(CASE WHEN isReady = 1 THEN 1 ELSE 0 END) AS readyCount
FROM flags
`);
  return num(result.recordset?.[0]?.readyCount);
};

const readProjects = async (pool: sql.ConnectionPool): Promise<ExecutiveProjectFact[]> => {
  const result = await pool.request().query(`
${LINE_CTE}
SELECT
  p.[ProjectCode] AS code,
  p.[ProjectName] AS name,
  p.[ContractValue] AS contractValue,
  p.[Currency] AS currency,
  ISNULL(pay.actualCost, 0) AS actualCost,
  ISNULL(pay.commitments, 0) AS commitments
FROM [pm].[Projects] p
LEFT JOIN (
  SELECT
    projectCode,
    SUM(CASE WHEN isPaid = 1 THEN amt ELSE 0 END) AS actualCost,
    SUM(CASE WHEN isCommitment = 1 THEN amt ELSE 0 END) AS commitments
  FROM flags
  WHERE projectCode <> N''
  GROUP BY projectCode
) pay ON pay.projectCode = LOWER(LTRIM(RTRIM(p.[ProjectCode])))
WHERE p.[IsDeleted] = 0
  AND LOWER(LTRIM(RTRIM(ISNULL(p.[Status], N'')))) NOT IN (N'cancelled', N'draft')
`);
  return (result.recordset || []).map((row) => ({
    code: String(row.code || ''),
    name: String(row.name || ''),
    contractValue: num(row.contractValue),
    currency: String(row.currency || 'NGN'),
    actualCost: num(row.actualCost),
    commitments: num(row.commitments),
  }));
};

const readPayroll = async (pool: sql.ConnectionPool, filters: ResolvedExecutiveFilters) => {
  const exists = await pool.request().query(`SELECT OBJECT_ID(N'[hris].[PayrollJournals]', N'U') AS id`);
  if (!exists.recordset?.[0]?.id) return [] as Array<{ period: string; gross: number }>;
  const clock = windowFor(filters);
  const result = await pool.request()
    .input('lyPeriod', sql.Char(7), clock.lyPeriod)
    .input('currentPeriod', sql.Char(7), clock.currentPeriod)
    .query(`
SELECT [period_code] AS periodCode,
  SUM(COALESCE(TRY_CONVERT(decimal(19,4), JSON_VALUE([batch_json], '$.grossPay')), 0)) AS gross
FROM [hris].[PayrollJournals]
WHERE [status] = N'Posted'
  AND [period_code] >= @lyPeriod
  AND [period_code] <= @currentPeriod
GROUP BY [period_code]
`);
  return (result.recordset || []).map((row) => ({
    period: String(row.periodCode || ''),
    gross: num(row.gross),
  }));
};

const applyPayroll = (
  filters: ResolvedExecutiveFilters,
  payments: { opexYtd: number; opexLy: number; paidYtd: number; months: ExecutiveMonthFact[] },
  payroll: Array<{ period: string; gross: number }>,
) => {
  for (const row of payroll) {
    const match = /^(\d{4})-(\d{2})$/.exec(row.period);
    if (!match || row.gross <= 0) continue;
    const year = Number(match[1]);
    const month = Number(match[2]);
    if (year === filters.yearNumber && month <= filters.month) {
      payments.opexYtd += row.gross;
      const bucket = payments.months.find((item) => item.month === month);
      if (bucket) bucket.expense += row.gross;
      else payments.months.push({ month, expense: row.gross, outflow: 0 });
    } else if (year === filters.yearNumber - 1 && month <= filters.month) {
      payments.opexLy += row.gross;
    }
  }
  return payments;
};

export const buildFinanceExecutiveOverview = async (input?: Partial<ExecutiveFilters>, now = new Date()) => {
  const filters = parseExecutiveFilters(input, now);
  const generatedAt = now.toISOString();
  const pool = await ensureFinanceDb().catch(() => null);
  const ledgerConnected = await probeSageLedger();
  if (!pool) {
    return buildExecutiveOverview({
      now: generatedAt,
      connected: false,
      ledgerConnected,
      year: filters.yearNumber,
      month: filters.month,
      opexYtd: 0,
      opexLy: 0,
      paidYtd: 0,
      months: [],
      projects: [],
      pendingApprovals: 0,
      overdueApprovals: 0,
      readyForTreasury: 0,
      exceptions: 0,
    });
  }

  const [badges, payments, projects, payroll, readyForTreasury] = await Promise.all([
    safe('badges', () => buildFinanceBadges(), null),
    safe('payments', () => readPayments(pool, filters), { opexYtd: 0, opexLy: 0, paidYtd: 0, months: [] }),
    safe('projects', async () => {
      const rows = await readProjects(pool);
      const labour = await loadProjectLabourActuals().catch(() => []);
      return addLabourToActuals(rows, labour);
    }, []),
    safe('payroll', () => readPayroll(pool, filters), []),
    safe('treasury', () => readReady(pool), 0),
  ]);
  applyPayroll(filters, payments, payroll);
  const facts: ExecutiveFacts = {
    now: generatedAt,
    connected: true,
    ledgerConnected,
    year: filters.yearNumber,
    month: filters.month,
    opexYtd: payments.opexYtd,
    opexLy: payments.opexLy,
    paidYtd: payments.paidYtd,
    months: payments.months,
    projects,
    pendingApprovals: badges?.paymentApprovals || 0,
    overdueApprovals: badges?.overdueApprovals || 0,
    readyForTreasury,
    exceptions: badges?.exceptions || 0,
  };
  return buildExecutiveOverview(facts);
};
