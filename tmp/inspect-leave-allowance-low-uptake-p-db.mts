import fs from 'node:fs';
import path from 'node:path';
import sql from 'mssql';
import { getDleEnterpriseDbPool, loadWorkspaceEnv } from '../apps/dashboard/lib/dle-enterprise-db';

loadWorkspaceEnv();

const CODES = [
  'P0457', 'P0413', 'P0000', 'P0380', 'P0468', 'P0464', 'P0463',
  'P0469', 'P0458', 'P0364', 'P0467', 'P0445', 'P0385',
];

const pool = await getDleEnterpriseDbPool();
if (!pool) throw new Error('DB unavailable');

const cols = await pool.request().query(`
SELECT COLUMN_NAME, DATA_TYPE
FROM INFORMATION_SCHEMA.COLUMNS
WHERE TABLE_SCHEMA = N'hris' AND TABLE_NAME = N'PayrollLeaveAllowanceEvents'
ORDER BY ORDINAL_POSITION;
`);
console.log('COLUMNS', JSON.stringify(cols.recordset, null, 2));

const request = pool.request();
CODES.forEach((code, index) => request.input(`c${index}`, sql.NVarChar(40), code));
const inList = CODES.map((_, index) => `@c${index}`).join(', ');

const rows = await request.query(`
SELECT *
FROM [hris].[PayrollLeaveAllowanceEvents]
WHERE (
  [EmployeeId] IN (${inList})
  OR [EmployeeCode] IN (${inList})
  OR REPLACE([EmployeeId], N'P', N'') IN (${CODES.map((c) => `N'${c.replace(/^P/, '')}'`).join(', ')})
  OR REPLACE([EmployeeCode], N'P', N'') IN (${CODES.map((c) => `N'${c.replace(/^P/, '')}'`).join(', ')})
)
AND (
  [LeaveYear] = 2026
  OR [Period] LIKE N'2026-%'
  OR CONVERT(varchar(10), [CreatedAt], 23) LIKE N'2026%'
)
ORDER BY [EmployeeCode], [Period], [CreatedAt];
`);

console.log('DB_EVENTS', JSON.stringify(rows.recordset, null, 2));
console.log('DB_EVENT_COUNT', rows.recordset.length);

// Also scan Sage payroll DB for leave allowance lines if configured
const sageHost = process.env.SAGE_PAYROLL_DB_HOST || '192.168.5.8';
const sageDb = process.env.SAGE_PAYROLL_DB_NAME || 'DLE_JUNE';
const sageUser = process.env.SAGE_PAYROLL_DB_USER || 'sa';
const sagePassword = process.env.SAGE_PAYROLL_DB_PASSWORD || '';
const sageInstance = process.env.SAGE_PAYROLL_DB_INSTANCE || 'MSSQLSERVERPEOPL';

if (sagePassword) {
  try {
    const sage = await sql.connect({
      server: sageHost,
      port: Number(process.env.SAGE_PAYROLL_DB_PORT || 1433),
      database: sageDb,
      user: sageUser,
      password: sagePassword,
      options: {
        encrypt: false,
        trustServerCertificate: true,
        instanceName: sageInstance,
      },
      connectionTimeout: 15000,
      requestTimeout: 60000,
    });

    const objects = await sage.request().query(`
SELECT TOP 40 TABLE_SCHEMA, TABLE_NAME
FROM INFORMATION_SCHEMA.TABLES
WHERE TABLE_NAME LIKE N'%Earn%'
   OR TABLE_NAME LIKE N'%Allow%'
   OR TABLE_NAME LIKE N'%Payslip%'
   OR TABLE_NAME LIKE N'%PayTran%'
ORDER BY TABLE_NAME;
`);
    console.log('SAGE_TABLES', JSON.stringify(objects.recordset, null, 2));

    // Try common leave allowance code search in period earnings if a known view/table exists
    const candidate = objects.recordset.find((row: any) =>
      /PayTran|Payslip|EmployeeEarning|PeriodEarning/i.test(String(row.TABLE_NAME || '')),
    );
    if (candidate) {
      console.log('SAGE_CANDIDATE', candidate);
    }
    await sage.close();
  } catch (error) {
    console.log('SAGE_ERROR', String(error instanceof Error ? error.message : error));
  }
} else {
  console.log('SAGE_SKIPPED', 'no password');
}

process.exit(0);
