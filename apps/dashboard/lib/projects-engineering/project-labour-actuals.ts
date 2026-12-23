import { isCorporateOrPlaceholderProjectCode } from '@/lib/finance-intelligence/payment-request-departments';
import { isIdleTimeProjectCode } from '@/lib/timesheet-entry-shared';
import type { ProjectLabourActual } from '@/lib/projects-engineering/payment-cost';

const PAYROLL_FINAL = new Set(['Payroll Ready', 'Payroll Posted']);

export type LabourActualLine = {
  projectCode: string;
  employeeCode: string;
  workDate: string;
  approval: string;
  uniqueHours: number;
  totalCostKobo: number | null;
};

/** Payroll periods close on the 15th, matching the timesheet payroll window. */
export const payrollPeriodEnd = (period: string) => {
  const token = String(period || '').trim().slice(0, 7);
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(token) ? `${token}-15` : '';
};

export const postedThroughFromPeriods = (periods: Iterable<string>) => {
  let through = '';
  for (const period of periods) {
    const end = payrollPeriodEnd(period);
    if (end > through) through = end;
  }
  return through;
};

/**
 * A timesheet hour is project actual labour once payroll has been generated for its period,
 * or once the timesheet itself is payroll ready / posted.
 */
export const countsTowardProjectLabourActual = (line: LabourActualLine, postedThrough: string) => {
  const code = String(line.projectCode || '').trim().toUpperCase();
  if (!code || isIdleTimeProjectCode(code) || isCorporateOrPlaceholderProjectCode(code)) return false;
  if (line.approval === 'Returned') return false;
  if (line.totalCostKobo == null || line.totalCostKobo <= 0) return false;
  if (PAYROLL_FINAL.has(line.approval)) return true;
  const workDate = String(line.workDate || '').slice(0, 10);
  return Boolean(postedThrough && workDate && workDate <= postedThrough);
};

export const summarizeProjectLabourActuals = (lines: LabourActualLine[], postedThrough: string): ProjectLabourActual[] => {
  const grouped = new Map<string, { kobo: number; hours: number; employees: Set<string> }>();
  for (const line of lines) {
    if (!countsTowardProjectLabourActual(line, postedThrough)) continue;
    const code = String(line.projectCode || '').trim().toUpperCase();
    const current = grouped.get(code) || { kobo: 0, hours: 0, employees: new Set<string>() };
    current.kobo += line.totalCostKobo || 0;
    current.hours += Number(line.uniqueHours || 0);
    if (line.employeeCode) current.employees.add(line.employeeCode.toUpperCase());
    grouped.set(code, current);
  }
  return [...grouped.entries()]
    .map(([projectCode, row]) => ({
      projectCode,
      amountNgn: Math.round(row.kobo) / 100,
      hours: Math.round(row.hours * 100) / 100,
      employees: row.employees.size,
    }))
    .filter((row) => row.amountNgn > 0);
};

export const addLabourToActuals = <T extends { code: string; actualCost: number }>(
  projects: T[],
  labour: ProjectLabourActual[],
): T[] => {
  const amounts = new Map<string, number>();
  for (const row of labour) {
    const code = row.projectCode.toUpperCase();
    amounts.set(code, (amounts.get(code) || 0) + row.amountNgn);
  }
  return projects.map((project) => {
    const extra = amounts.get(String(project.code || '').toUpperCase()) || 0;
    if (!extra) return project;
    return { ...project, actualCost: Math.round((project.actualCost + extra) * 100) / 100 };
  });
};
