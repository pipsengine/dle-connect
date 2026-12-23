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

const startDate = process.argv[2] || '2026-11-16';
const endDate = process.argv[3] || '2026-12-15';

const pool = await sql.connect({
  server: process.env.DLE_ENTERPRISE_DB_HOST || process.env.DLE_ENTERPRISE_DB_SERVER,
  port: Number(process.env.DLE_ENTERPRISE_DB_PORT || 1433),
  database: process.env.DLE_ENTERPRISE_DB_NAME,
  user: process.env.DLE_ENTERPRISE_DB_USER,
  password: process.env.DLE_ENTERPRISE_DB_PASSWORD,
  options: { encrypt: false, trustServerCertificate: true },
});

const statuses = (await pool.request().query(`
  SELECT [Status], COUNT(*) AS N FROM [tsmgmt].[MobilizationEmployees] GROUP BY [Status] ORDER BY COUNT(*) DESC
`)).recordset;

const offshoreFilter = `
  (
    t.LocationName LIKE N'%OFFSHORE%'
    OR t.WorkCenterName LIKE N'%OFFSHORE%'
    OR l.LocationName LIKE N'%OFFSHORE%'
    OR l.WorkCenterName LIKE N'%OFFSHORE%'
    OR l.OperationalStatus = N'Mobilized Offshore'
  )
`;

const before = (await pool.request()
  .input('StartDate', sql.NVarChar(10), startDate)
  .input('EndDate', sql.NVarChar(10), endDate)
  .query(`
    SELECT DISTINCT l.EmployeeCode AS code, l.EmployeeName AS name
    FROM [tsmgmt].[Timesheets] t
    INNER JOIN [tsmgmt].[TimesheetEntryLines] l ON l.TimesheetId = t.Id
    WHERE CONVERT(varchar(10), t.WorkDate, 23) BETWEEN @StartDate AND @EndDate
      AND ${offshoreFilter}
  `)).recordset;

const after = (await pool.request()
  .input('StartDate', sql.NVarChar(10), startDate)
  .input('EndDate', sql.NVarChar(10), endDate)
  .query(`
    SELECT DISTINCT l.EmployeeCode AS code, l.EmployeeName AS name
    FROM [tsmgmt].[Timesheets] t
    INNER JOIN [tsmgmt].[TimesheetEntryLines] l ON l.TimesheetId = t.Id
    WHERE CONVERT(varchar(10), t.WorkDate, 23) BETWEEN @StartDate AND @EndDate
      AND ${offshoreFilter}
      AND EXISTS (
        SELECT 1
        FROM [tsmgmt].[MobilizationEmployees] e
        WHERE e.[EmployeeCode] = l.[EmployeeCode]
          AND e.[Status] IN (N'Planned', N'Mobilized', N'Extended', N'Returned', N'Demobilized')
          AND e.[EffectiveFrom] <= t.[WorkDate]
          AND (e.[ActualReturn] IS NULL OR e.[ActualReturn] >= t.[WorkDate])
          AND (e.[ActualDemobilization] IS NULL OR e.[ActualDemobilization] >= t.[WorkDate])
      )
    ORDER BY l.EmployeeName
  `)).recordset;

const afterCodes = new Set(after.map((row) => String(row.code).toUpperCase()));
const removed = before.filter((row) => !afterCodes.has(String(row.code).toUpperCase()));

console.log(JSON.stringify({
  startDate,
  endDate,
  mobilizationStatuses: statuses,
  offshoreBefore: before.length,
  offshoreAfter: after.length,
  nowOnshore: removed.length,
  offshoreAfterList: after.map((row) => `${row.code} ${row.name}`),
  nowOnshoreSample: removed.slice(0, 15).map((row) => `${row.code} ${row.name}`),
}, null, 2));

await pool.close();
