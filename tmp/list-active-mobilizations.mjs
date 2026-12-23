import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sql from 'mssql';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const loadEnvFile = (filePath) => {
  if (!existsSync(filePath)) return;
  for (const line of readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
};
[
  '.env.local',
  '.env',
  'apps/dashboard/.env.local',
  'apps/dashboard/.env',
  'deployment/iis/site/.env',
  'deployment/iis/site/apps/dashboard/.env',
].forEach((file) => loadEnvFile(path.join(repo, file)));

const workDate = process.argv[2] || new Date().toISOString().slice(0, 10);

const pool = await sql.connect({
  server: process.env.DLE_ENTERPRISE_DB_HOST || process.env.DLE_ENTERPRISE_DB_SERVER,
  port: Number(process.env.DLE_ENTERPRISE_DB_PORT || 1433),
  database: process.env.DLE_ENTERPRISE_DB_NAME,
  user: process.env.DLE_ENTERPRISE_DB_USER,
  password: process.env.DLE_ENTERPRISE_DB_PASSWORD,
  options: { encrypt: false, trustServerCertificate: true },
});

const active = await pool.request().input('WorkDate', sql.Date, workDate).query(`
  SELECT e.[EmployeeCode], e.[EmployeeName], e.[Status],
    CONVERT(char(10), e.[EffectiveFrom], 23) AS EffectiveFrom,
    CONVERT(char(10), ISNULL(e.[RevisedExpectedReturn], e.[ExpectedReturn]), 23) AS ExpectedReturn,
    h.[MobilizationNo], h.[OffshoreSite], h.[OffshoreSupervisor], h.[ProjectCode]
  FROM [tsmgmt].[MobilizationEmployees] e
  INNER JOIN [tsmgmt].[Mobilizations] h ON h.[Id] = e.[MobilizationId]
  WHERE e.[Status] IN (N'Planned', N'Mobilized', N'Extended')
    AND e.[EffectiveFrom] <= @WorkDate
    AND (e.[ActualReturn] IS NULL OR e.[ActualReturn] >= @WorkDate)
    AND (e.[ActualDemobilization] IS NULL OR e.[ActualDemobilization] >= @WorkDate)
  ORDER BY h.[OffshoreSupervisor], e.[EmployeeName]
`);

const overdue = await pool.request().input('WorkDate', sql.Date, workDate).query(`
  SELECT COUNT(*) AS N
  FROM [tsmgmt].[MobilizationEmployees] e
  WHERE e.[Status] IN (N'Planned', N'Mobilized', N'Extended')
    AND e.[EffectiveFrom] <= @WorkDate
    AND (e.[ActualReturn] IS NULL OR e.[ActualReturn] >= @WorkDate)
    AND ISNULL(e.[RevisedExpectedReturn], e.[ExpectedReturn]) < @WorkDate
`);

const legacy = await pool.request().input('WorkDate', sql.Date, workDate).query(`
  SELECT COUNT(DISTINCT [EmployeeCode]) AS N
  FROM [tsmgmt].[Records]
  WHERE [Area] = N'offshore' AND [Status] = N'Active' AND [WorkDate] <= @WorkDate
    AND ([EffectiveTo] IS NULL OR [EffectiveTo] >= @WorkDate)
`).catch((error) => ({ recordset: [{ N: `error: ${error.message}` }] }));

const offshoreLines = await pool.request().input('WorkDate', sql.Date, workDate).query(`
  SELECT CONVERT(char(10), t.[WorkDate], 23) AS WorkDate, COUNT(*) AS Lines,
    COUNT(DISTINCT l.[EmployeeCode]) AS People,
    SUM(CASE WHEN l.[OperationalStatus] = N'Mobilized Offshore' THEN 1 ELSE 0 END) AS MarkedOffshore,
    SUM(CASE WHEN l.[LocationName] LIKE N'%OFFSHORE%' THEN 1 ELSE 0 END) AS AtOffshoreLocation
  FROM [tsmgmt].[TimesheetEntryLines] l
  INNER JOIN [tsmgmt].[Timesheets] t ON t.[Id] = l.[TimesheetId]
  WHERE t.[WorkDate] BETWEEN DATEADD(day, -7, @WorkDate) AND @WorkDate
  GROUP BY t.[WorkDate]
  ORDER BY t.[WorkDate] DESC
`);

console.log(JSON.stringify({
  workDate,
  activeCount: active.recordset.length,
  overdueStillOpen: overdue.recordset[0]?.N,
  legacyOffshoreRecords: legacy.recordset[0]?.N,
  active: active.recordset.map((row) => ({
    code: row.EmployeeCode,
    name: row.EmployeeName,
    supervisor: row.OffshoreSupervisor,
    site: row.OffshoreSite,
    from: row.EffectiveFrom,
    expectedReturn: row.ExpectedReturn,
    status: row.Status,
    mob: row.MobilizationNo,
    project: row.ProjectCode,
  })),
  recentLineSummary: offshoreLines.recordset,
}, null, 2));

await pool.close();
