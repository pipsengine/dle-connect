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

const rows = (await pool.request()
  .input('StartDate', sql.NVarChar(10), startDate)
  .input('EndDate', sql.NVarChar(10), endDate)
  .query(`
    SELECT l.EmployeeCode AS code, l.EmployeeName AS name,
      CONVERT(varchar(10), t.WorkDate, 23) AS day,
      t.SupervisorName AS supervisor,
      t.LocationName AS sheet_location, t.WorkCenterName AS sheet_centre,
      l.LocationName AS line_location, l.WorkCenterName AS line_centre,
      l.OperationalStatus AS status
    FROM [tsmgmt].[Timesheets] t
    INNER JOIN [tsmgmt].[TimesheetEntryLines] l ON l.TimesheetId = t.Id
    WHERE CONVERT(varchar(10), t.WorkDate, 23) BETWEEN @StartDate AND @EndDate
      AND l.EmployeeCode LIKE N'C%'
  `)).recordset;

const isOffLoc = (value) => String(value || '').trim().toUpperCase() === 'OFFSHORE';
const isOffCentre = (value) => /^OFFSHORE(\s|$|[·\-–])/i.test(String(value || '').trim());

const people = new Map();
for (const row of rows) {
  const code = String(row.code || '').trim().toUpperCase();
  if (!people.has(code)) people.set(code, { code, name: row.name, days: new Set(), offDays: new Set(), sheetOnlyDays: new Set(), reasons: new Set() });
  const person = people.get(code);
  person.days.add(row.day);
  const lineOff = row.status === 'Mobilized Offshore' || isOffLoc(row.line_location) || isOffCentre(row.line_centre);
  const sheetOff = isOffLoc(row.sheet_location) || isOffCentre(row.sheet_centre);
  if (lineOff) {
    person.offDays.add(row.day);
    if (row.status === 'Mobilized Offshore') person.reasons.add('status');
    if (isOffLoc(row.line_location)) person.reasons.add('line-location');
    if (isOffCentre(row.line_centre)) person.reasons.add('line-centre');
  } else if (sheetOff) {
    person.sheetOnlyDays.add(row.day);
    person.reasons.add(`sheet-header (${row.sheet_location}/${row.sheet_centre}) by ${row.supervisor}`);
  }
}

const all = [...people.values()];
const flaggedByCurrentRule = all.filter((p) => p.offDays.size || p.sheetOnlyDays.size);
const sheetHeaderOnly = all.filter((p) => !p.offDays.size && p.sheetOnlyDays.size);
const fewDays = all.filter((p) => p.offDays.size && p.offDays.size < p.days.size / 2);

const sheetHeaders = (await pool.request()
  .input('StartDate', sql.NVarChar(10), startDate)
  .input('EndDate', sql.NVarChar(10), endDate)
  .query(`
    SELECT t.LocationName, t.WorkCenterName, COUNT(*) AS Sheets
    FROM [tsmgmt].[Timesheets] t
    WHERE CONVERT(varchar(10), t.WorkDate, 23) BETWEEN @StartDate AND @EndDate
    GROUP BY t.LocationName, t.WorkCenterName
    ORDER BY COUNT(*) DESC
  `)).recordset;

console.log(JSON.stringify({
  startDate,
  endDate,
  cCodesWithLines: all.length,
  flaggedOffshoreByCurrentRule: flaggedByCurrentRule.length,
  flaggedOnlyBecauseSheetHeaderOffshore: sheetHeaderOnly.length,
  sheetHeaderOnlySample: sheetHeaderOnly.slice(0, 40).map((p) => ({ code: p.code, name: p.name, sheetDays: p.sheetOnlyDays.size, reasons: [...p.reasons] })),
  offshoreMinorityOfDays: fewDays.slice(0, 40).map((p) => ({ code: p.code, name: p.name, offDays: p.offDays.size, totalDays: p.days.size })),
  sheetHeaders,
}, null, 2));

await pool.close();
