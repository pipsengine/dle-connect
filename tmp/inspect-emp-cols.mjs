import fs from 'node:fs';
import sql from 'mssql';

const loadEnvFile = (filePath) => {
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

for (const rel of [
  'F:/Dorman-Long/dle-connect/apps/dashboard/.env.local',
  'F:/Dorman-Long/dle-connect/apps/dashboard/.env',
  'F:/Dorman-Long/dle-connect/.env',
]) loadEnvFile(rel);

const pool = await sql.connect({
  server: process.env.DLE_ENTERPRISE_SQL_SERVER || process.env.MSSQL_SERVER,
  database: process.env.DLE_ENTERPRISE_SQL_DATABASE || process.env.MSSQL_DATABASE,
  user: process.env.DLE_ENTERPRISE_SQL_USER || process.env.MSSQL_USER,
  password: process.env.DLE_ENTERPRISE_SQL_PASSWORD || process.env.MSSQL_PASSWORD,
  options: { encrypt: false, trustServerCertificate: true },
});

const cols = await pool.request().query(`
SELECT TABLE_NAME, COLUMN_NAME
FROM INFORMATION_SCHEMA.COLUMNS
WHERE TABLE_SCHEMA = N'hris'
  AND TABLE_NAME IN (N'Employees', N'EmployeeEmploymentInfo', N'EmployeePayrollInfo', N'EmployeeJobInfo')
  AND (
    COLUMN_NAME LIKE N'%categor%'
    OR COLUMN_NAME LIKE N'%type%'
    OR COLUMN_NAME LIKE N'%payroll%'
    OR COLUMN_NAME IN (N'employment_status', N'gender', N'staff_category', N'employee_category', N'employment_type')
  )
ORDER BY TABLE_NAME, COLUMN_NAME;`);
console.log(cols.recordset);

const sample = await pool.request().query(`
SELECT TOP 5
  e.employee_code,
  e.employment_type,
  e.employment_status,
  e.gender,
  emp.staff_category,
  emp.employee_category,
  payroll.payroll_group
FROM [hris].[Employees] e
LEFT JOIN [hris].[EmployeeEmploymentInfo] emp ON emp.employee_id = e.employee_id
LEFT JOIN [hris].[EmployeePayrollInfo] payroll ON payroll.employee_id = e.employee_id
WHERE e.employee_code LIKE N'C%'
ORDER BY e.employee_code;`);
console.log(sample.recordset);

await pool.close();
