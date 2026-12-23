import sql from 'mssql';
import {
  buildCommandCentreView,
  emptyCommandCentre,
  type ActivityInput,
  type CommandCentreFacts,
  type ExpenseInput,
  type ProjectInput,
} from '@/lib/finance-intelligence/command-centre';
import { buildFinanceBadges, ensureFinanceDb } from '@/lib/finance-intelligence/store';
import { addLabourToActuals } from '@/lib/projects-engineering/project-labour-actuals';
import { loadProjectLabourActuals } from '@/lib/projects-engineering/project-labour-actuals-store';

const COMPANY = 'Dorman Long Engineering';

const lagosClock = (now = new Date()) => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Lagos',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now).map((part) => [part.type, part.value]),
  );
  const year = Number(parts.year);
  const month = String(parts.month);
  const asOf = new Date(`${parts.year}-${month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}+01:00`);
  const lyAsOf = new Date(asOf.getTime());
  lyAsOf.setFullYear(lyAsOf.getFullYear() - 1);
  return {
    year,
    periodLabel: asOf.toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'Africa/Lagos' }),
    asOf,
    lyAsOf,
    ytdStart: new Date(`${year}-01-01T00:00:00+01:00`),
    lyStart: new Date(`${year - 1}-01-01T00:00:00+01:00`),
    ytdPeriod: `${year}-01`,
    currentPeriod: `${year}-${month}`,
    lyPeriod: `${year - 1}-01`,
    lyCurrentPeriod: `${year - 1}-${month}`,
  };
};

const num = (value: unknown) => {
  const amount = Number(value ?? 0);
  return Number.isFinite(amount) ? amount : 0;
};

const LINE_CTE = `
WITH lines AS (
  SELECT
    COALESCE(NULLIF(TRY_CONVERT(decimal(19,4), JSON_VALUE([PayloadJson], '$.amountNgn')), 0), [NetAmount], 0) AS amt,
    COALESCE([PaidAt], [UpdatedAt]) AS paidDate,
    LOWER(LTRIM(RTRIM(ISNULL([Status], N'')))) AS statusKey,
    LOWER(LTRIM(RTRIM(ISNULL([PaymentType], N'')))) AS typeKey,
    LOWER(LTRIM(RTRIM(ISNULL([ProjectCode], N'')))) AS projectCode,
    COALESCE(NULLIF(LTRIM(RTRIM([ExpenseCode])), N''), NULLIF(LTRIM(RTRIM([PaymentType])), N''), N'Other') AS expenseCode,
    CASE WHEN [PaidAt] IS NOT NULL THEN 1 ELSE 0 END AS hasPaidAt
  FROM [finance].[PaymentRequests]
),
flags AS (
  SELECT
    amt,
    paidDate,
    projectCode,
    expenseCode,
    statusKey,
    typeKey,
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
    END AS isReady
  FROM lines
)
`;

const bindWindow = (request: sql.Request, clock: ReturnType<typeof lagosClock>) => {
  request.input('ytdStart', sql.DateTime2, clock.ytdStart);
  request.input('asOf', sql.DateTime2, clock.asOf);
  request.input('lyStart', sql.DateTime2, clock.lyStart);
  request.input('lyAsOf', sql.DateTime2, clock.lyAsOf);
  return request;
};

const readTotals = async (pool: sql.ConnectionPool, clock: ReturnType<typeof lagosClock>) => {
  const result = await bindWindow(pool.request(), clock).query(`
${LINE_CTE}
SELECT
  SUM(CASE WHEN isPaid = 1 AND paidDate >= @ytdStart AND paidDate < @asOf THEN amt ELSE 0 END) AS paidYtd,
  SUM(CASE WHEN isPaid = 1 AND paidDate >= @ytdStart AND paidDate < @asOf AND (
        typeKey <> N'cash advance payment' OR statusKey IN (N'retired', N'completed', N'closed')
      ) THEN amt ELSE 0 END) AS opexYtd,
  SUM(CASE WHEN isPaid = 1 AND paidDate >= @lyStart AND paidDate < @lyAsOf AND (
        typeKey <> N'cash advance payment' OR statusKey IN (N'retired', N'completed', N'closed')
      ) THEN amt ELSE 0 END) AS opexLy,
  SUM(CASE WHEN isCommitment = 1 THEN amt ELSE 0 END) AS commitments,
  SUM(CASE WHEN isReady = 1 THEN 1 ELSE 0 END) AS readyCount,
  SUM(CASE WHEN isReady = 1 THEN amt ELSE 0 END) AS readyValue
FROM flags
`);
  const row = result.recordset?.[0] || {};
  return {
    paidYtd: num(row.paidYtd),
    opexYtd: num(row.opexYtd),
    opexLy: num(row.opexLy),
    commitments: num(row.commitments),
    readyForTreasury: num(row.readyCount),
    readyForTreasuryValue: num(row.readyValue),
  };
};

const readExpenses = async (pool: sql.ConnectionPool, clock: ReturnType<typeof lagosClock>): Promise<ExpenseInput[]> => {
  const result = await bindWindow(pool.request(), clock).query(`
${LINE_CTE}
SELECT
  COALESCE(NULLIF(ec.[Description], N''), flags.expenseCode, N'Other') AS category,
  SUM(CASE WHEN flags.isPaid = 1 AND flags.paidDate >= @ytdStart AND flags.paidDate < @asOf AND (
        flags.typeKey <> N'cash advance payment' OR flags.statusKey IN (N'retired', N'completed', N'closed')
      ) THEN flags.amt ELSE 0 END) AS ytd,
  SUM(CASE WHEN flags.isPaid = 1 AND flags.paidDate >= @lyStart AND flags.paidDate < @lyAsOf AND (
        flags.typeKey <> N'cash advance payment' OR flags.statusKey IN (N'retired', N'completed', N'closed')
      ) THEN flags.amt ELSE 0 END) AS ly
FROM flags
LEFT JOIN [finance].[ExpenseCodes] ec ON ec.[ExpenseCode] = flags.expenseCode
GROUP BY COALESCE(NULLIF(ec.[Description], N''), flags.expenseCode, N'Other')
`);
  return (result.recordset || [])
    .map((row) => ({
      category: String(row.category || 'Other'),
      ytd: num(row.ytd),
      ly: num(row.ly),
    }))
    .filter((row) => row.ytd > 0 || row.ly > 0);
};

const readProjects = async (pool: sql.ConnectionPool): Promise<ProjectInput[]> => {
  const result = await pool.request().query(`
${LINE_CTE}
SELECT
  p.[ProjectCode] AS code,
  p.[ProjectName] AS name,
  p.[ContractValue] AS contractValue,
  p.[Currency] AS currency,
  p.[Health] AS health,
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
    health: String(row.health || ''),
    actualCost: num(row.actualCost),
    commitments: num(row.commitments),
  }));
};

const readActivities = async (pool: sql.ConnectionPool): Promise<ActivityInput[]> => {
  const result = await pool.request().query(`
SELECT TOP 8
  a.[ActionType] AS actionType,
  r.[BeneficiaryName] AS beneficiary,
  r.[RequestNumber] AS reference,
  a.[CreatedAt] AS at
FROM [finance].[PaymentRequestActions] a
INNER JOIN [finance].[PaymentRequests] r ON r.[RequestId] = a.[RequestId]
ORDER BY a.[CreatedAt] DESC
`);
  return (result.recordset || []).map((row) => ({
    actionType: String(row.actionType || ''),
    beneficiary: String(row.beneficiary || ''),
    reference: String(row.reference || ''),
    at: row.at ? new Date(row.at).toISOString() : new Date().toISOString(),
  }));
};

const readPayroll = async (pool: sql.ConnectionPool, clock: ReturnType<typeof lagosClock>): Promise<ExpenseInput | null> => {
  const exists = await pool.request().query(`SELECT OBJECT_ID(N'[hris].[PayrollJournals]', N'U') AS id`);
  if (!exists.recordset?.[0]?.id) return null;
  const result = await pool.request()
    .input('ytdPeriod', sql.Char(7), clock.ytdPeriod)
    .input('currentPeriod', sql.Char(7), clock.currentPeriod)
    .input('lyPeriod', sql.Char(7), clock.lyPeriod)
    .input('lyCurrentPeriod', sql.Char(7), clock.lyCurrentPeriod)
    .query(`
SELECT
  SUM(CASE WHEN [period_code] >= @ytdPeriod AND [period_code] <= @currentPeriod
      THEN COALESCE(TRY_CONVERT(decimal(19,4), JSON_VALUE([batch_json], '$.grossPay')), 0) ELSE 0 END) AS ytd,
  SUM(CASE WHEN [period_code] >= @lyPeriod AND [period_code] <= @lyCurrentPeriod
      THEN COALESCE(TRY_CONVERT(decimal(19,4), JSON_VALUE([batch_json], '$.grossPay')), 0) ELSE 0 END) AS ly
FROM [hris].[PayrollJournals]
WHERE [status] = N'Posted'
`);
  const row = result.recordset?.[0];
  const payroll = { category: 'Salaries & Wages', ytd: num(row?.ytd), ly: num(row?.ly) };
  return payroll.ytd > 0 || payroll.ly > 0 ? payroll : null;
};

const safe = async <T>(label: string, run: () => Promise<T>, fallback: T): Promise<T> => {
  try {
    return await run();
  } catch (error) {
    console.error(`[finance] command centre ${label} failed`, error);
    return fallback;
  }
};

export const buildFinanceCommandCentre = async () => {
  const clock = lagosClock();
  const now = new Date().toISOString();
  const pool = await ensureFinanceDb().catch(() => null);
  if (!pool) return emptyCommandCentre(now);

  const badges = await buildFinanceBadges().catch(() => emptyCommandCentre(now).badges);
  const [totals, expenses, projects, activities, payroll] = await Promise.all([
    safe('totals', () => readTotals(pool, clock), {
      paidYtd: 0,
      opexYtd: 0,
      opexLy: 0,
      commitments: 0,
      readyForTreasury: 0,
      readyForTreasuryValue: 0,
    }),
    safe('expenses', () => readExpenses(pool, clock), []),
    safe('projects', async () => {
      const rows = await readProjects(pool);
      const labour = await loadProjectLabourActuals().catch(() => []);
      return addLabourToActuals(rows, labour);
    }, []),
    safe('activities', () => readActivities(pool), []),
    safe('payroll', () => readPayroll(pool, clock), null),
  ]);

  const facts: CommandCentreFacts = {
    now,
    connected: true,
    company: COMPANY,
    fiscalYear: clock.year,
    periodLabel: clock.periodLabel,
    ...totals,
    payroll,
    expenses,
    projects,
    activities,
    overdueApprovals: badges.overdueApprovals,
    pendingApprovals: badges.paymentApprovals,
    exceptions: badges.exceptions,
    badges,
  };
  return buildCommandCentreView(facts);
};
