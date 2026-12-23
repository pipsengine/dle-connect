import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { DleEmployeeDirectoryRow } from '@/lib/dle-enterprise-db';
import { gmOperationsGoalSeekApplies } from '@/lib/gm-operations-goal-seek';
import { isPensionEligibleStaff } from '@/lib/payroll-employee-classification';
import { pensionablePayrollInputFromEmployee, resolvePayrollEarningProfile, type PayrollEarningsOptions } from '@/lib/payroll-earnings-engine';
import { seniorUsdHalfPackageApplies } from '@/lib/senior-usd-half-package';

export type PensionStatus = 'Draft' | 'Active' | 'Retired';
export type PensionRules = {
  employeeRate: number;
  employerRate: number;
  minimumCombinedRate: number;
  employerFullResponsibilityMinimumRate: number;
  voluntaryContributionRate: number;
  remittanceDueDays: number;
  basisComponents: string[];
  fallbackBasis: string;
  eligibleEmploymentTypes: string[];
  excludedEmploymentTypes: string[];
};
export type PensionVersion = {
  id: string;
  name: string;
  status: PensionStatus;
  effectiveFrom: string;
  effectiveTo: string | null;
  currency: string;
  basis: string;
  notes: string;
  rules: PensionRules;
  providers: Array<{ id: string; name: string; status: string; custodian: string }>;
  regulatoryChanges: Array<Record<string, unknown>>;
};
export type PensionConfig = {
  schemaVersion: number;
  country: string;
  jurisdiction: string;
  activeVersionId: string;
  versions: PensionVersion[];
  audit: Array<Record<string, unknown>>;
};
export type PensionInput = {
  employee: DleEmployeeDirectoryRow;
  monthlyBasePay: number;
  monthlyAllowances: number;
  voluntaryContributionMonthly?: number;
  providerId?: string;
  rsaPin?: string;
};

const resolveDashboardRoot = () => {
  const cwd = process.cwd();
  const dashboardSuffix = path.join('apps', 'dashboard');
  return cwd.endsWith(dashboardSuffix) ? cwd : path.join(cwd, dashboardSuffix);
};

const resolveConfigPath = () => {
  const candidates = [
    process.env.DLE_PAYROLL_PENSION_CONFIG_PATH,
    process.env.DLE_HRIS_DATA_DIR ? path.join(process.env.DLE_HRIS_DATA_DIR, 'payroll-pension-config.json') : null,
    path.join(resolveDashboardRoot(), 'data', 'hris', 'payroll-pension-config.json'),
    path.join(process.cwd(), 'apps', 'dashboard', 'data', 'hris', 'payroll-pension-config.json'),
    path.join(process.cwd(), 'data', 'hris', 'payroll-pension-config.json'),
  ].filter(Boolean) as string[];
  return candidates.find((candidate) => existsSync(candidate)) || candidates[0];
};
const CONFIG_PATH = resolveConfigPath();
const roundMoney = (value: number) => Math.round((Number.isFinite(value) ? value : 0) * 100) / 100;
const compact = (value: unknown) => String(value || '').trim();

export const readPayrollPensionConfig = async (): Promise<PensionConfig> => JSON.parse(await readFile(CONFIG_PATH, 'utf8')) as PensionConfig;

export const writePayrollPensionConfig = async (config: PensionConfig, actor: string) => {
  const next = {
    ...config,
    audit: [...(Array.isArray(config.audit) ? config.audit : []), { at: new Date().toISOString(), actor, action: 'Payroll pension configuration updated', versionId: config.activeVersionId }],
  };
  await mkdir(path.dirname(CONFIG_PATH), { recursive: true });
  await writeFile(CONFIG_PATH, JSON.stringify(next, null, 2), 'utf8');
  return next;
};

export const activePensionVersion = (config: PensionConfig, asOf = new Date().toISOString()) => {
  const asOfDate = asOf.slice(0, 10);
  return (
    config.versions.find((version) => version.id === config.activeVersionId) ||
    config.versions.filter((version) => version.status === 'Active' && version.effectiveFrom <= asOfDate && (!version.effectiveTo || version.effectiveTo >= asOfDate)).sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0]
  );
};

export const resolveAdditionalEmployeePensionMonthly = (employee: DleEmployeeDirectoryRow) => {
  const fromOption = Number(employee.additionalEmployeePensionMonthly);
  if (Number.isFinite(fromOption) && fromOption > 0) return roundMoney(fromOption);
  const packageLines = employee.sagePayrollDeductions?.lines || [];
  const fromPackage = packageLines
    .filter((line) => /^(PENSION_EE2|VOLPENS|PENSION_BONGA)$/i.test(String(line.code || '')))
    .reduce((sum, line) => sum + Number(line.amount || 0), 0);
  return fromPackage > 0 ? roundMoney(fromPackage) : 0;
};

/**
 * Dual-currency staff keep Nigerian pension on the naira package.
 * The dollar package is a second pay run and must not replace that basis.
 */
export const nairaPensionBasisEmployee = <T extends DleEmployeeDirectoryRow>(employee: T): T => {
  const localLines = employee.sageLocalPayrollEarnings || [];
  if (!employee.hasDualCurrencyPayroll || localLines.length === 0) return employee;
  return {
    ...employee,
    periodSalary: employee.localPeriodSalary ?? employee.periodSalary,
    sagePayrollEarnings: localLines,
  };
};

const GENERIC_PFA_TOKENS = new Set([
  'pension', 'pensions', 'pfa', 'limited', 'ltd', 'managers', 'manager', 'fund',
  'administrator', 'administrators', 'the', 'and', 'nigeria', 'nigerian',
]);

/** Match a stored PFA label to a configured provider. PenCom codes win over loose words such as "Pension". */
export const matchPensionProviderId = (
  labels: Array<string | null | undefined>,
  providers: Array<{ id: string; name: string }>,
) => {
  const blob = labels.map(compact).filter(Boolean).join(' ').toLowerCase();
  if (!blob) return '';
  const active = (providers || []).filter((provider) => provider.id !== 'unassigned' && compact(provider.name));
  const codeMatch = blob.match(/\b0*(\d{2})\b/);
  if (codeMatch) {
    const code = codeMatch[1];
    const byCode = active.find((provider) => provider.id.replace(/\D/g, '').replace(/^0+/, '') === code.replace(/^0+/, ''));
    if (byCode) return byCode.id;
  }
  const exact = active.find((provider) => {
    const name = provider.name.toLowerCase();
    return blob === name || blob.includes(name);
  });
  if (exact) return exact.id;
  const tokens = blob.split(/[^a-z0-9]+/).filter((token) => token.length > 2 && !GENERIC_PFA_TOKENS.has(token));
  const scored = active
    .map((provider) => ({
      id: provider.id,
      name: provider.name.toLowerCase(),
      hits: tokens.filter((token) => provider.name.toLowerCase().includes(token)).length,
    }))
    .filter((provider) => provider.hits > 0)
    .sort((a, b) => b.hits - a.hits || a.name.length - b.name.length);
  if (!scored.length) return '';
  if (scored.length > 1 && scored[0].hits === scored[1].hits) {
    const starter = scored.find((provider) => tokens.some((token) => provider.name.startsWith(token)));
    return starter?.id || '';
  }
  return scored[0].id;
};

/**
 * Nkeiru/Mamora and GM Operations are paid 50% USD and 50% NGN.
 * Payroll deducts pension on the naira half only. The PenCom schedule remits both halves.
 */
export const pensionRemittanceCoversBothCurrencyLegs = (
  employee: {
    employeeCode?: string | null;
    employeeId?: string | null;
    fullName?: string | null;
  },
  period?: string | null,
) => seniorUsdHalfPackageApplies(employee, period) || gmOperationsGoalSeekApplies(employee, period);

/** A naira payroll row always wins over a dollar row for the same employee. */
export const shouldUsePensionSnapshot = (
  existing: { usdPayroll: boolean; rank: number } | undefined,
  next: { usdPayroll: boolean; rank: number },
) => {
  if (!existing) return true;
  if (!existing.usdPayroll && next.usdPayroll) return false;
  if (existing.usdPayroll && !next.usdPayroll) return true;
  return next.rank >= existing.rank;
};

export const pensionInputFromEmployee = (employee: DleEmployeeDirectoryRow, options?: PayrollEarningsOptions): PensionInput => {
  const earnings = pensionablePayrollInputFromEmployee(nairaPensionBasisEmployee(employee), options);
  return {
    employee,
    monthlyBasePay: earnings.monthlyBasePay,
    monthlyAllowances: earnings.monthlyAllowances,
    voluntaryContributionMonthly: resolveAdditionalEmployeePensionMonthly(employee),
  };
};

export const calculatePension = (input: PensionInput, version: PensionVersion) => {
  const type = compact(input.employee.employmentType || input.employee.staffCategory || input.employee.employeeCategory);
  const typeLower = type.toLowerCase();
  const profileId = resolvePayrollEarningProfile(input.employee);
  const codeEligible = isPensionEligibleStaff(input.employee);
  const configEligible =
    codeEligible &&
    !String(profileId).startsWith('contract-') &&
    !version.rules.excludedEmploymentTypes.some((item) => typeLower.includes(item.toLowerCase()));
  const pensionableEmolument = roundMoney(Math.max(0, Number(input.monthlyBasePay || 0) + Number(input.monthlyAllowances || 0)));
  const eligible = configEligible;
  const employeeRate = Number(version.rules.employeeRate || 0);
  const unroundedEmployeeContribution = configEligible ? pensionableEmolument * employeeRate : 0;
  const employeeContribution = configEligible ? roundMoney(unroundedEmployeeContribution) : 0;
  const employerContribution = configEligible ? roundMoney(pensionableEmolument * Number(version.rules.employerRate || 0)) : 0;
  const configuredVoluntary = Number(input.voluntaryContributionMonthly || 0);
  const rateVoluntary = pensionableEmolument * Number(version.rules.voluntaryContributionRate || 0);
  const voluntaryContribution = eligible
    ? roundMoney(Number.isFinite(configuredVoluntary) && configuredVoluntary > 0 ? configuredVoluntary : rateVoluntary)
    : 0;
  const totalContribution = roundMoney(employeeContribution + employerContribution + voluntaryContribution);
  const combinedRate = pensionableEmolument ? roundMoney((employeeContribution + employerContribution) / pensionableEmolument) : 0;
  const issues: string[] = [];
  if (!codeEligible) issues.push('Employee code is not a permanent (P) staff code');
  else if (!eligible) issues.push('Employment type is not eligible under active pension configuration');
  if (eligible && pensionableEmolument <= 0) issues.push('Pensionable emolument is missing');
  if (eligible && combinedRate < version.rules.minimumCombinedRate) issues.push('Combined pension rate is below configured minimum');
  if (eligible && !compact(input.rsaPin)) issues.push('RSA PIN is not on file');
  if (eligible && !compact(input.providerId)) issues.push('PFA provider is not assigned');
  if (compact(input.employee.status).toLowerCase().match(/terminated|resigned|retired|inactive/)) issues.push('Employee is not payroll active');
  return {
    eligible,
    pensionableEmolument,
    /** 8% of pensionable pay before the kobo round. The net uses this so it matches a 2-decimal schedule. */
    unroundedEmployeeContribution,
    employeeContribution,
    employerContribution,
    voluntaryContribution,
    totalContribution,
    combinedRate,
    monthlyRemittance: totalContribution,
    annualEmployeeContribution: roundMoney(employeeContribution * 12),
    annualEmployerContribution: roundMoney(employerContribution * 12),
    annualTotalContribution: roundMoney(totalContribution * 12),
    issues,
    status: issues.some((issue) => issue.includes('missing') || issue.includes('not payroll active')) ? 'Blocked' : issues.length ? 'Review' : 'Ready',
  };
};
