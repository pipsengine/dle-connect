import { listAllProjects } from '@/lib/projects-engineering/project-store';
import { isCorporateOrPlaceholderProjectCode } from '@/lib/finance-intelligence/payment-request-departments';

const compact = (value: unknown) => String(value ?? '').trim();

let cache: { at: number; names: Map<string, string> } | null = null;

const loadNames = async () => {
  const now = Date.now();
  if (cache && now - cache.at < 60_000) return cache.names;
  const projects = await listAllProjects().catch(() => []);
  const names = new Map<string, string>();
  for (const project of projects) {
    const code = compact(project.code).toUpperCase();
    const name = compact(project.name);
    if (code && name) names.set(code, name);
  }
  cache = { at: now, names };
  return names;
};

export const lookupPaymentProjectName = async (projectCode?: string | null) => {
  const code = compact(projectCode);
  if (!code || isCorporateOrPlaceholderProjectCode(code)) return '';
  const names = await loadNames();
  return names.get(code.toUpperCase()) || '';
};
