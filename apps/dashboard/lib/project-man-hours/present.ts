import { loadManHourModel } from '@/lib/project-man-hours/repository';
import {
  availableHours,
  distinctOptions,
  searchRows,
  selectRows,
  type Allocation,
  type Filters,
  type Plan,
} from '@/lib/project-man-hours/report';
import type { ManHourAccess } from '@/lib/project-man-hours/access';

export type ManHourQuery = Filters & { groupBy: 'project' | 'supervisor' | 'location' };

export function filtersFrom(params: URLSearchParams): ManHourQuery {
  const groupBy = params.get('groupBy');
  return {
    from: params.get('from') || '',
    to: params.get('to') || '',
    project: params.get('project') || '',
    trade: params.get('trade') || '',
    supervisor: params.get('supervisor') || '',
    location: params.get('location') || '',
    workCenter: params.get('workCenter') || '',
    status: params.get('status') || '',
    basis: params.get('basis') === 'approved' ? 'approved' : 'booked',
    q: params.get('q') || '',
    includeReturned: params.get('includeReturned') === '1',
    groupBy: groupBy === 'supervisor' || groupBy === 'location' ? groupBy : 'project',
  };
}

const withoutCost = (row: Allocation): Allocation => {
  const next = { ...row };
  delete next.costKobo;
  return next;
};

const withoutPlanCost = (plan: Plan): Plan => ({
  project: plan.project,
  name: plan.name,
  manager: plan.manager,
  hours: plan.hours ?? null,
  progress: plan.progress ?? null,
});

export async function presentManHours(access: ManHourAccess, filters: ManHourQuery, fresh = false) {
  const model = await loadManHourModel({ from: filters.from, to: filters.to, fresh });
  const scoped = selectRows(model.rows, { from: filters.from, to: filters.to, basis: filters.basis, includeReturned: filters.includeReturned }, access.projects);
  const rows = searchRows(selectRows(scoped, filters, null), filters.q).map((row) => (access.cost ? row : withoutCost(row)));
  const plans = model.plans
    .filter((plan) => access.projects === null || access.projects.includes(plan.project))
    .map((plan) => (access.cost ? plan : withoutPlanCost(plan)));
  return {
    rows,
    plans,
    capacity: availableHours(scoped, filters.from, filters.to, model.holidays),
    costAccess: access.cost,
    canAdminister: access.administer,
    options: distinctOptions(scoped),
    holidays: model.holidays,
    months: model.months,
    generatedAt: new Date().toISOString(),
    basis: filters.basis,
  };
}
