/**
 * Grant Miss AUSTEN-PETERS (P0457 / tamilayo) full Tenders Management access
 * in users.json and publish the matching Access Control Centre assignment.
 */
const fs = require('node:fs');
const path = require('node:path');
const sql = require('mssql');

const repoRoot = process.cwd();
for (const file of [
  path.join(repoRoot, 'deployment', 'iis', 'site', '.env'),
  path.join(repoRoot, 'apps', 'dashboard', '.env.local'),
  path.join(repoRoot, 'apps', 'dashboard', '.env'),
]) {
  if (!fs.existsSync(file)) continue;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!m || process.env[m[1]]) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    process.env[m[1]] = v;
  }
}

const TENDERS_PERMS = [
  'view_sales_crm',
  'commercial.view',
  'commercial.create',
  'commercial.edit',
  'commercial.submit',
  'commercial.review',
  'commercial.approve',
  'commercial.reject',
  'commercial.export',
  'commercial.*',
  'page.commercial.tenders.view',
  'page.commercial.tenders.dashboard.view',
  'page.commercial.tenders.my-dashboard.view',
  'page.commercial.tenders.opportunities.view',
  'page.commercial.tenders.workspace.view',
  'page.commercial.tenders.bid-preparation.view',
  'page.commercial.tenders.evaluation.view',
  'page.commercial.tenders.approvals.view',
  'page.commercial.tenders.submission.view',
  'page.commercial.tenders.awards.view',
  'page.commercial.tenders.reports.view',
  'page.commercial.tenders.enquiries.view',
  'button.commercial.tenders.export.export',
];

const KEEP_BASE = [
  'enterprise.view',
  'hris.view',
  'employees.view',
  'workflow.approve',
  'leave.approve',
  'timesheet.approve',
];

const unique = (values) => Array.from(new Set(values.filter(Boolean))).sort();

async function main() {
  const usersPaths = [
    path.join(repoRoot, 'apps', 'dashboard', 'data', 'auth', 'users.json'),
    path.join(repoRoot, 'deployment', 'iis', 'site', 'apps', 'dashboard', 'data', 'auth', 'users.json'),
  ];
  let grantedName = '';
  for (const usersPath of usersPaths) {
    if (!fs.existsSync(usersPath)) continue;
    const users = JSON.parse(fs.readFileSync(usersPath, 'utf8'));
    const target = users.find((user) => String(user.employeeCode || '').toUpperCase() === 'P0457' && user.id === 'usr-P0457');
    if (!target) throw new Error(`usr-P0457 not found in ${usersPath}`);
    target.permissions = unique([...KEEP_BASE, ...TENDERS_PERMS, ...(Array.isArray(target.permissions) ? target.permissions : [])]);
    target.updatedAt = new Date().toISOString();
    fs.writeFileSync(usersPath, `${JSON.stringify(users, null, 2)}\n`);
    grantedName = target.fullName;
    console.log(`Updated ${usersPath} for ${target.fullName}: ${target.permissions.length} keys`);
  }
  if (!grantedName) throw new Error('usr-P0457 not found in any users.json');

  const bool = (value, fallback = true) => {
    if (value == null || value === '') return fallback;
    return !/^(0|false|no|off)$/i.test(String(value));
  };

  const pool = await sql.connect({
    server: process.env.DLE_ENTERPRISE_DB_HOST || process.env.MSSQL_HOST || 'localhost',
    database: process.env.DLE_ENTERPRISE_DB_NAME || process.env.MSSQL_DATABASE || 'DLE_Enterprise',
    user: process.env.DLE_ENTERPRISE_DB_USER || process.env.MSSQL_USER,
    password: process.env.DLE_ENTERPRISE_DB_PASSWORD || process.env.MSSQL_PASSWORD,
    port: Number(process.env.DLE_ENTERPRISE_DB_PORT || 1433),
    options: {
      encrypt: bool(process.env.DLE_ENTERPRISE_DB_ENCRYPT, true),
      trustServerCertificate: bool(process.env.DLE_ENTERPRISE_DB_TRUST_SERVER_CERTIFICATE, true),
      enableArithAbort: true,
    },
  });

  const userResult = await pool.request().query(`
SELECT [UserId], [Username], [EmployeeCode], [Email], [UserJson]
FROM [security].[AuthUsers]
WHERE [Deleted] = 0
  AND (
    UPPER(LTRIM(RTRIM([EmployeeCode]))) = N'P0457'
    OR UPPER(LTRIM(RTRIM([Username]))) = N'P0457'
    OR [UserId] = N'usr-P0457'
  )
`);
  if (!userResult.recordset.length) throw new Error('P0457 not found in security.AuthUsers');
  const row = userResult.recordset[0];
  const dbUser = JSON.parse(row.UserJson);
  const updated = {
    ...dbUser,
    permissions: unique([...(Array.isArray(dbUser.permissions) ? dbUser.permissions : []), ...KEEP_BASE, ...TENDERS_PERMS]),
    updatedAt: new Date().toISOString(),
  };

  await pool.request()
    .input('UserId', sql.NVarChar(80), updated.id || row.UserId)
    .input('Username', sql.NVarChar(120), updated.username || row.Username)
    .input('EmployeeCode', sql.NVarChar(40), updated.employeeCode || row.EmployeeCode)
    .input('EmployeeId', sql.NVarChar(40), updated.employeeId || updated.employeeCode || row.EmployeeCode)
    .input('Email', sql.NVarChar(200), updated.email || row.Email || '')
    .input('UserJson', sql.NVarChar(sql.MAX), JSON.stringify(updated))
    .input('Deleted', sql.Bit, 0)
    .query(`
MERGE [security].[AuthUsers] AS target
USING (SELECT @UserId AS [UserId]) AS source
ON target.[UserId] = source.[UserId]
WHEN MATCHED THEN UPDATE SET
  [Username] = @Username,
  [EmployeeCode] = @EmployeeCode,
  [EmployeeId] = @EmployeeId,
  [Email] = @Email,
  [UserJson] = @UserJson,
  [Deleted] = @Deleted,
  [UpdatedAt] = SYSUTCDATETIME()
WHEN NOT MATCHED THEN INSERT ([UserId], [Username], [EmployeeCode], [EmployeeId], [Email], [UserJson], [Deleted])
VALUES (@UserId, @Username, @EmployeeCode, @EmployeeId, @Email, @UserJson, @Deleted);
`);
  console.log(`Upserted AuthUsers for ${updated.fullName} with ${updated.permissions.length} permissions.`);

  const key = 'global-access-control-centre';
  const result = await pool.request()
    .input('StateKey', sql.NVarChar(120), key)
    .query(`SELECT [StateJson] FROM [security].[AccessControlState] WHERE [StateKey]=@StateKey`);

  const state = result.recordset[0]?.StateJson
    ? JSON.parse(result.recordset[0].StateJson)
    : { published: [], drafts: [], templates: [], audit: [] };

  const assignment = {
    subjectType: 'user',
    subjectId: 'usr-P0457',
    permissions: unique(TENDERS_PERMS),
    dataScope: 'Company',
    approvalLevel: 'L2 - Manager',
    status: 'published',
    reason: 'Grant Tenders Management access to Miss AUSTEN-PETERS (P0457 / tamilayo)',
    updatedAt: new Date().toISOString(),
    updatedBy: 'system-script',
  };

  state.published = Array.isArray(state.published) ? state.published : [];
  state.drafts = Array.isArray(state.drafts) ? state.drafts : [];
  state.published = state.published.filter((item) => !(item.subjectType === 'user' && ['usr-P0457', 'P0457'].includes(String(item.subjectId || ''))));
  state.drafts = state.drafts.filter((item) => !(item.subjectType === 'user' && ['usr-P0457', 'P0457'].includes(String(item.subjectId || ''))));
  state.published.unshift(assignment);

  await pool.request()
    .input('StateKey', sql.NVarChar(120), key)
    .input('StateJson', sql.NVarChar(sql.MAX), JSON.stringify(state))
    .query(`
MERGE [security].[AccessControlState] AS target
USING (SELECT @StateKey AS [StateKey]) AS source ON target.[StateKey]=source.[StateKey]
WHEN MATCHED THEN UPDATE SET [StateJson]=@StateJson,[UpdatedAt]=SYSUTCDATETIME()
WHEN NOT MATCHED THEN INSERT ([StateKey],[StateJson]) VALUES (@StateKey,@StateJson);`);

  console.log(`Published ACC user assignment for usr-P0457 (${assignment.permissions.length} permissions).`);
  await pool.close();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
