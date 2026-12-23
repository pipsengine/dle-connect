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

const workDate = process.argv[2] || '2026-12-15';

const pool = await sql.connect({
  server: process.env.DLE_ENTERPRISE_DB_HOST || process.env.DLE_ENTERPRISE_DB_SERVER,
  port: Number(process.env.DLE_ENTERPRISE_DB_PORT || 1433),
  database: process.env.DLE_ENTERPRISE_DB_NAME,
  user: process.env.DLE_ENTERPRISE_DB_USER,
  password: process.env.DLE_ENTERPRISE_DB_PASSWORD,
  options: { encrypt: false, trustServerCertificate: true },
});

const result = await pool.request().input('WorkDate', sql.Date, workDate).query(`
  SELECT t.[SupervisorName], l.[EmployeeCode], l.[EmployeeName], l.[LocationName], l.[OperationalStatus],
    last_mob.[Status] AS LastMobStatus,
    CONVERT(char(10), last_mob.[ActualReturn], 23) AS ActualReturn,
    CONVERT(char(10), last_mob.[ExpectedReturn], 23) AS ExpectedReturn
  FROM [tsmgmt].[TimesheetEntryLines] l
  INNER JOIN [tsmgmt].[Timesheets] t ON t.[Id] = l.[TimesheetId]
  OUTER APPLY (
    SELECT TOP 1 e.[Status], e.[ActualReturn], ISNULL(e.[RevisedExpectedReturn], e.[ExpectedReturn]) AS ExpectedReturn
    FROM [tsmgmt].[MobilizationEmployees] e
    WHERE e.[EmployeeCode] = l.[EmployeeCode]
    ORDER BY e.[EffectiveFrom] DESC
  ) last_mob
  WHERE t.[WorkDate] = @WorkDate
    AND (l.[OperationalStatus] = N'Mobilized Offshore' OR l.[LocationName] LIKE N'%OFFSHORE%')
    AND NOT EXISTS (
      SELECT 1
      FROM [tsmgmt].[MobilizationEmployees] e
      WHERE e.[EmployeeCode] = l.[EmployeeCode]
        AND e.[Status] IN (N'Planned', N'Mobilized', N'Extended')
        AND e.[EffectiveFrom] <= @WorkDate
        AND (e.[ActualReturn] IS NULL OR e.[ActualReturn] >= @WorkDate)
        AND (e.[ActualDemobilization] IS NULL OR e.[ActualDemobilization] >= @WorkDate)
    )
  ORDER BY t.[SupervisorName], l.[EmployeeName]
`);

console.log(JSON.stringify({ workDate, count: result.recordset.length, rows: result.recordset }, null, 2));
await pool.close();
