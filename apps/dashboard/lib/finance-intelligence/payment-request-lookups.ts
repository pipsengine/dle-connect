import { ensureFinanceDb } from '@/lib/finance-intelligence/store';
import { readDirectoryEmployees } from '@/lib/payroll-employee-source';
import { listSuppliers } from '@/lib/procurement-store';
import { readProjects } from '@/lib/timesheet-entry-store';
import { readSystemDepartmentsFromOrganizationDb } from '@/lib/organization-departments-store';
import { PAYMENT_REQUEST_CANONICAL_DEPARTMENTS } from '@/lib/finance-intelligence/payment-request-departments';

export type PaymentSite = {
  siteCode: string;
  siteName: string;
};

export type ExpenseCodeOption = {
  expenseCode: string;
  description: string;
  label: string;
};

export type PaymentEmployeeOption = {
  employeeCode: string;
  fullName: string;
  department: string;
  location: string;
  jobTitle: string;
  projectCode: string;
  reportingManager: string;
};

export type PaymentSupplierOption = {
  supplierId: string;
  code: string;
  sageCode: string;
  name: string;
  currency: string;
};

export type PaymentRequestLookups = {
  paymentSites: PaymentSite[];
  expenseCodes: ExpenseCodeOption[];
  departments: string[];
  locations: string[];
  projects: Array<{ code: string; name: string; label: string; projectManager: string }>;
  employees: PaymentEmployeeOption[];
  suppliers: PaymentSupplierOption[];
};

const compact = (value: unknown) => String(value ?? '').trim();
const uniqueSorted = (values: string[]) =>
  Array.from(new Set(values.map(compact).filter(Boolean))).sort((a, b) => a.localeCompare(b));

export { PAYMENT_REQUEST_CANONICAL_DEPARTMENTS, preferredPaymentDepartment } from '@/lib/finance-intelligence/payment-request-departments';

export const FALLBACK_SITES: PaymentSite[] = [
  { siteCode: 'DLE', siteName: 'Dorman Long Engineering Limited' },
  { siteCode: 'DLPC', siteName: 'Dorman Long Protective Coatings' },
];

/** Normalize legacy site codes (DLENG/DLPCG) to the short codes Finance uses. */
export const normalizePaymentSiteCode = (value?: string | null) => {
  const code = compact(value).toUpperCase();
  if (code === 'DLENG' || code === 'DLE') return 'DLE';
  if (code === 'DLPCG' || code === 'DLPC') return 'DLPC';
  return code;
};

export const FALLBACK_EXPENSE_CODES: ExpenseCodeOption[] = [
  ['COE', 'Corporate Office Expenses'],
  ['DEM', 'Demurrage payment'],
  ['DPR', 'Department of Petroleum Resources'],
  ['DUTY', 'Duty Payment'],
  ['ENT', 'Entertainment Expense'],
  ['EXP', 'Expatriate Expenses'],
  ['FLD', 'Petrol and Diesel'],
  ['FLT', 'Float'],
  ['GAS', 'Maintenance'],
  ['HTA', 'Hotel Accommodation'],
  ['INT', 'Internet Expense'],
  ['LOG', 'Logistics cost of project'],
  ['LTP', 'Local Transportation'],
  ['MDE', 'Medical Expenses'],
  ['MIS', 'Miscellaneous'],
  ['MKT', 'Marketing Expense'],
  ['MOE', 'Maintenance of equipment'],
  ['MTN', 'Maintenance'],
  ['NWS', 'Newspapers and Subscriptions'],
  ['OFFS', 'Office Stationaries'],
  ['OFS', 'Office Supply'],
  ['ORE', 'Office Running Expenses'],
  ['PRE', 'Project Expense'],
  ['PRT', 'Printing and Stationery'],
  ['PTC', 'Postage and Courier'],
  ['SND', 'Sundry Admin Expenses'],
  ['SPG', 'Safety and Protective Gear'],
  ['TLE', 'Telephone Expenses'],
  ['SUB', 'Subscription'],
  ['CERT', 'Certification & License'],
  ['ITE', 'IT Expense'],
  ['PCF', 'Professional & Consultancy Fee'],
].map(([expenseCode, description]) => ({
  expenseCode,
  description,
  label: `${expenseCode} – ${description}`,
}));

const mergeExpenseCodes = (rows: ExpenseCodeOption[]): ExpenseCodeOption[] => {
  const byCode = new Map<string, ExpenseCodeOption>();
  for (const row of rows) {
    const expenseCode = compact(row.expenseCode);
    if (!expenseCode) continue;
    byCode.set(expenseCode.toUpperCase(), {
      expenseCode,
      description: compact(row.description),
      label: compact(row.label) || `${expenseCode} – ${compact(row.description)}`,
    });
  }
  for (const fallback of FALLBACK_EXPENSE_CODES) {
    byCode.set(fallback.expenseCode.toUpperCase(), fallback);
  }
  return Array.from(byCode.values());
};

let canonicalExpenseCodesReady = false;

const persistCanonicalExpenseCodes = async (pool: NonNullable<Awaited<ReturnType<typeof ensureFinanceDb>>>) => {
  if (canonicalExpenseCodesReady) return;
  const values = FALLBACK_EXPENSE_CODES.map((item, index) => {
    const code = item.expenseCode.replace(/'/g, "''");
    const description = item.description.replace(/'/g, "''");
    return `(N'${code}', N'${description}', ${index + 1})`;
  }).join(',\n  ');
  await pool.request().query(`
MERGE [finance].[ExpenseCodes] AS target
USING (VALUES
  ${values}
) AS source ([ExpenseCode], [Description], [SortOrder])
ON target.[ExpenseCode] = source.[ExpenseCode]
WHEN MATCHED THEN UPDATE SET
  [Description] = source.[Description],
  [SortOrder] = source.[SortOrder],
  [IsActive] = 1,
  [UpdatedAt] = SYSUTCDATETIME()
WHEN NOT MATCHED THEN INSERT ([ExpenseCode], [Description], [SortOrder], [IsActive])
VALUES (source.[ExpenseCode], source.[Description], source.[SortOrder], 1);
`);
  canonicalExpenseCodesReady = true;
};

export const listPaymentSites = async (): Promise<PaymentSite[]> => {
  const pool = await ensureFinanceDb().catch(() => null);
  const normalizeRows = (rows: PaymentSite[]) => {
    const mapped = rows.map((row) => ({
      siteCode: normalizePaymentSiteCode(row.siteCode),
      siteName: row.siteName
        || (normalizePaymentSiteCode(row.siteCode) === 'DLPC'
          ? 'Dorman Long Protective Coatings'
          : 'Dorman Long Engineering Limited'),
    }));
    const byCode = new Map<string, PaymentSite>();
    for (const row of mapped) {
      if (!row.siteCode) continue;
      if (!byCode.has(row.siteCode)) byCode.set(row.siteCode, row);
    }
    // Always expose canonical short codes.
    for (const fallback of FALLBACK_SITES) {
      if (!byCode.has(fallback.siteCode)) byCode.set(fallback.siteCode, fallback);
    }
    return Array.from(byCode.values()).sort((a, b) => a.siteCode.localeCompare(b.siteCode));
  };

  if (!pool) return FALLBACK_SITES;
  try {
    const result = await pool.request().query(`
SELECT [SiteCode], [SiteName]
FROM [finance].[PaymentSites]
WHERE [IsActive] = 1
ORDER BY [SortOrder], [SiteCode]
`);
    const rows = (result.recordset || []).map((row: Record<string, unknown>) => ({
      siteCode: compact(row.SiteCode),
      siteName: compact(row.SiteName),
    })).filter((row) => row.siteCode);
    return rows.length ? normalizeRows(rows) : FALLBACK_SITES;
  } catch {
    return FALLBACK_SITES;
  }
};

export const listExpenseCodes = async (): Promise<ExpenseCodeOption[]> => {
  const pool = await ensureFinanceDb().catch(() => null);
  if (!pool) return FALLBACK_EXPENSE_CODES;
  try {
    await persistCanonicalExpenseCodes(pool).catch(() => {
      canonicalExpenseCodesReady = false;
    });
    const result = await pool.request().query(`
SELECT [ExpenseCode], [Description]
FROM [finance].[ExpenseCodes]
WHERE [IsActive] = 1
ORDER BY [SortOrder], [ExpenseCode]
`);
    const rows = (result.recordset || []).map((row: Record<string, unknown>) => {
      const expenseCode = compact(row.ExpenseCode);
      const description = compact(row.Description);
      return {
        expenseCode,
        description,
        label: `${expenseCode} – ${description}`,
      };
    }).filter((row) => row.expenseCode);
    return rows.length ? mergeExpenseCodes(rows) : FALLBACK_EXPENSE_CODES;
  } catch {
    return FALLBACK_EXPENSE_CODES;
  }
};

export const buildPaymentRequestLookups = async (): Promise<PaymentRequestLookups> => {
  const [paymentSites, expenseCodes, directory, projects, organizationDepartments, supplierRows] = await Promise.all([
    listPaymentSites(),
    listExpenseCodes(),
    readDirectoryEmployees().catch(() => ({ employees: [] as Awaited<ReturnType<typeof readDirectoryEmployees>>['employees'] })),
    readProjects().catch(() => []),
    readSystemDepartmentsFromOrganizationDb()
      .then((payload) => (payload.departments || []).map((department) => compact(department.name)).filter(Boolean))
      .catch(() => [] as string[]),
    listSuppliers().catch(() => [] as Awaited<ReturnType<typeof listSuppliers>>),
  ]);

  const employees: PaymentEmployeeOption[] = (directory.employees || [])
    .map((employee) => ({
      employeeCode: compact(employee.employeeCode || employee.employeeId),
      fullName: compact(employee.fullName),
      department: compact(employee.department || employee.businessUnit),
      location: compact(employee.workLocation || employee.location || employee.officeLocation || employee.projectSite),
      jobTitle: compact(employee.jobTitle || employee.designation),
      projectCode: '',
      reportingManager: compact(employee.managerName),
    }))
    .filter((employee) => employee.employeeCode && employee.fullName)
    .sort((a, b) => a.fullName.localeCompare(b.fullName));

  const departments = uniqueSorted([
    ...PAYMENT_REQUEST_CANONICAL_DEPARTMENTS,
    ...organizationDepartments,
    ...employees.map((employee) => employee.department),
  ]);

  const suppliers: PaymentSupplierOption[] = (supplierRows || [])
    .filter((row) => row.isActive !== false && row.isBlacklisted !== true)
    .map((row) => ({
      supplierId: compact(row.supplierId),
      code: compact(row.code || row.sageCode || row.supplierId),
      sageCode: compact(row.sageCode),
      name: compact(row.name),
      currency: compact(row.currency),
    }))
    .filter((row) => row.name && row.code)
    .sort((a, b) => a.name.localeCompare(b.name));

  return {
    paymentSites,
    expenseCodes,
    departments,
    locations: uniqueSorted(employees.map((employee) => employee.location)),
    projects: projects
      .filter((project) => compact(project.code))
      .map((project) => ({
        code: compact(project.code),
        name: compact(project.name),
        label: `${compact(project.code)} – ${compact(project.name)}`,
        projectManager: compact(project.projectManager),
      }))
      .sort((a, b) => a.code.localeCompare(b.code)),
    employees,
    suppliers,
  };
};

