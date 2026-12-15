import fs from 'node:fs';
import path from 'node:path';
import sql from 'mssql';

const loadEnvFile = (filePath: string) => {
  if (!fs.existsSync(filePath)) return;
  for (const line of fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = value;
  }
};

const root = 'F:/Dorman-Long/dle-connect';
for (const rel of [
  'deployment/iis/site/.env',
  'deployment/iis/site/apps/dashboard/.env',
  'apps/dashboard/.env.local',
  'apps/dashboard/.env',
  '.env',
]) loadEnvFile(path.join(root, rel));

const { getDleEnterpriseDbPool } = await import('../apps/dashboard/lib/dle-enterprise-db');
const pool = await getDleEnterpriseDbPool();
if (!pool) throw new Error('DB unavailable');

// Find timesheet-related tables
const tables = await pool.request().query(`
SELECT TABLE_SCHEMA, TABLE_NAME
FROM INFORMATION_SCHEMA.TABLES
WHERE TABLE_NAME LIKE N'%Timesheet%'
   OR TABLE_NAME LIKE N'%Attendance%'
   OR TABLE_NAME LIKE N'%TimeEntry%'
ORDER BY TABLE_SCHEMA, TABLE_NAME;
`);

console.log(JSON.stringify({ tables: tables.recordset }, null, 2));

const candidates = tables.recordset as Array<{ TABLE_SCHEMA: string; TABLE_NAME: string }>;
for (const table of candidates.slice(0, 8)) {
  const cols = await pool.request().query(`
SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
WHERE TABLE_SCHEMA = N'${table.TABLE_SCHEMA}' AND TABLE_NAME = N'${table.TABLE_NAME}'
ORDER BY ORDINAL_POSITION;
`);
  console.log(JSON.stringify({
    table: `${table.TABLE_SCHEMA}.${table.TABLE_NAME}`,
    columns: cols.recordset.map((row: any) => row.COLUMN_NAME),
  }, null, 2));
}

process.exit(0);
