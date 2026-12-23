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

const codes = (process.argv[2] || 'C2052,C0585,C2225,C1245').split(',');

const pool = await sql.connect({
  server: process.env.DLE_ENTERPRISE_DB_HOST || process.env.DLE_ENTERPRISE_DB_SERVER,
  port: Number(process.env.DLE_ENTERPRISE_DB_PORT || 1433),
  database: process.env.DLE_ENTERPRISE_DB_NAME,
  user: process.env.DLE_ENTERPRISE_DB_USER,
  password: process.env.DLE_ENTERPRISE_DB_PASSWORD,
  options: { encrypt: false, trustServerCertificate: true },
});

const request = pool.request();
codes.forEach((code, index) => request.input(`C${index}`, sql.NVarChar(40), code));
const rows = (await request.query(`
  SELECT l.EmployeeCode AS code, CONVERT(varchar(10), t.WorkDate, 23) AS day, DATENAME(weekday, t.WorkDate) AS dow,
    t.SupervisorName AS supervisor, t.LocationName AS sheetLoc, t.ShiftLabel AS shift, t.Status AS sheetStatus,
    l.LocationName AS lineLoc, l.WorkCenterName AS lineCentre, l.OperationalStatus AS status,
    CONVERT(varchar(19), l.UpdatedAt, 120) AS updatedAt
  FROM [tsmgmt].[Timesheets] t
  INNER JOIN [tsmgmt].[TimesheetEntryLines] l ON l.TimesheetId = t.Id
  WHERE CONVERT(varchar(10), t.WorkDate, 23) BETWEEN '2026-11-16' AND '2026-12-15'
    AND l.EmployeeCode IN (${codes.map((_, index) => `@C${index}`).join(', ')})
    AND (l.OperationalStatus = N'Mobilized Offshore' OR l.LocationName LIKE N'%OFFSHORE%' OR l.WorkCenterName LIKE N'OFFSHORE%')
  ORDER BY l.EmployeeCode, t.WorkDate
`).catch(async (error) => {
  if (!/UpdatedAt/.test(error.message)) throw error;
  const retry = pool.request();
  codes.forEach((code, index) => retry.input(`C${index}`, sql.NVarChar(40), code));
  return retry.query(`
    SELECT l.EmployeeCode AS code, CONVERT(varchar(10), t.WorkDate, 23) AS day, DATENAME(weekday, t.WorkDate) AS dow,
      t.SupervisorName AS supervisor, t.LocationName AS sheetLoc, t.ShiftLabel AS shift, t.Status AS sheetStatus,
      l.LocationName AS lineLoc, l.WorkCenterName AS lineCentre, l.OperationalStatus AS status
    FROM [tsmgmt].[Timesheets] t
    INNER JOIN [tsmgmt].[TimesheetEntryLines] l ON l.TimesheetId = t.Id
    WHERE CONVERT(varchar(10), t.WorkDate, 23) BETWEEN '2026-11-16' AND '2026-12-15'
      AND l.EmployeeCode IN (${codes.map((_, index) => `@C${index}`).join(', ')})
      AND (l.OperationalStatus = N'Mobilized Offshore' OR l.LocationName LIKE N'%OFFSHORE%' OR l.WorkCenterName LIKE N'OFFSHORE%')
    ORDER BY l.EmployeeCode, t.WorkDate
  `);
})).recordset;

console.log(JSON.stringify(rows, null, 2));
await pool.close();
