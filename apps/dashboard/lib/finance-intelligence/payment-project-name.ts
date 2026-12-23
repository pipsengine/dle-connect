import { listAllProjects } from '@/lib/projects-engineering/project-store';
import { isCorporateOrPlaceholderProjectCode } from '@/lib/finance-intelligence/payment-request-departments';

const compact = (value: unknown) => String(value ?? '').trim();

type ProjectMeta = {
  name: string;
  client: string;
  budgetedValue: number;
  currency: string;
  contractValue: number;
  contractValueUsd?: number;
  contractValueNgn?: number;
  budgetValueUsd?: number;
  budgetValueNgn?: number;
  budgetRate?: number | null;
  budgetRateDate?: string | null;
  dualCurrencySet?: boolean;
};

let cache: { at: number; byCode: Map<string, ProjectMeta> } | null = null;

const normalizeClient = (value: unknown) => {
  const client = compact(value);
  if (!client || /^client\s*tbd$/i.test(client)) return '';
  return client;
};

const emptyMeta = (): ProjectMeta => ({ name: '', client: '', budgetedValue: 0, currency: 'NGN', contractValue: 0 });

const loadMeta = async () => {
  const now = Date.now();
  if (cache && now - cache.at < 60_000) return cache.byCode;
  const projects = await listAllProjects().catch(() => []);
  const byCode = new Map<string, ProjectMeta>();
  for (const project of projects) {
    const code = compact(project.code).toUpperCase();
    if (!code) continue;
    byCode.set(code, {
      name: compact(project.name),
      client: normalizeClient(project.client),
      budgetedValue: Number(project.budgetedValue || 0),
      currency: project.currency || 'NGN',
      contractValue: Number(project.contractValue || 0),
      contractValueUsd: project.contractValueUsd,
      contractValueNgn: project.contractValueNgn,
      budgetValueUsd: project.budgetValueUsd,
      budgetValueNgn: project.budgetValueNgn,
      budgetRate: project.budgetRate,
      budgetRateDate: project.budgetRateDate,
      dualCurrencySet: project.dualCurrencySet,
    });
  }
  cache = { at: now, byCode };
  return byCode;
};

export const lookupPaymentProjectMeta = async (projectCode?: string | null): Promise<ProjectMeta> => {
  const code = compact(projectCode);
  if (!code || isCorporateOrPlaceholderProjectCode(code)) return emptyMeta();
  const byCode = await loadMeta();
  return byCode.get(code.toUpperCase()) || emptyMeta();
};

export const lookupPaymentProjectName = async (projectCode?: string | null) =>
  (await lookupPaymentProjectMeta(projectCode)).name;

export const lookupPaymentProjectClient = async (projectCode?: string | null) =>
  (await lookupPaymentProjectMeta(projectCode)).client;
