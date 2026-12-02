import assert from 'node:assert/strict';
import {
  ageingBins,
  buildPeriodSlice,
  compareDelta,
  dashboardStatusOf,
  inPeriodBounds,
  localDate,
  periodBounds,
  previousPeriodBounds,
  statusAtCutoff,
  withinPeriod,
  type DashboardTender,
} from './tender-dashboard-analytics';

const sample = (overrides: Partial<DashboardTender> = {}): DashboardTender => ({
  id: 'DLE-T-2026-100',
  opportunityId: 'opp-100',
  title: 'Process Facility Upgrade',
  client: 'NewcrossEP',
  sector: 'Oil & Gas',
  unit: 'Projects',
  type: 'RFQ',
  priority: 'High',
  received: '2026-11-05',
  internal: '2026-11-20',
  external: '2026-11-25',
  status: 'Awaiting GM Commercial Review',
  ownerName: 'Nkechi',
  ownerEmployeeCode: 'P0051',
  createdBy: 'Nkechi',
  stageSince: '2026-11-10T09:00:00Z',
  approvedAt: '2026-11-12T10:00:00Z',
  history: [
    { at: '2026-11-05T08:00:00Z', status: 'Awaiting Proposal Review' },
    { at: '2026-11-10T09:00:00Z', status: 'Awaiting GM Commercial Review' },
  ],
  ...overrides,
});

const november = periodBounds('Month', '2026-11', '', '', new Date('2026-12-01T12:00:00Z'));
assert.equal(november.label, 'November 2026');
assert.equal(localDate(november.start), '2026-11-01');
assert.equal(localDate(new Date(november.end.getTime() - 1)), '2026-11-30');

const prior = previousPeriodBounds('Month', '2026-11', '', '', new Date('2026-12-01T12:00:00Z'));
assert.equal(prior.label, 'October 2026');

const quarter = periodBounds('Quarter', '2026-11', '', '', new Date('2026-12-01T12:00:00Z'));
assert.match(quarter.label, /01 Oct 2026/);

const ytd = periodBounds('YTD', '2026-11', '', '', new Date('2026-12-01T12:00:00Z'));
assert.equal(localDate(ytd.start), '2026-01-01');

const historical = sample();
assert.equal(statusAtCutoff(historical, new Date('2026-11-08T00:00:00Z').getTime(), true), 'Awaiting Proposal Review');
assert.equal(statusAtCutoff(historical, new Date('2026-11-11T00:00:00Z').getTime(), true), 'Awaiting GM Commercial Review');

const slice = buildPeriodSlice([
  sample(),
  sample({
    id: 'DLE-T-2026-101',
    opportunityId: 'opp-101',
    received: '2026-10-04',
    status: 'In Progress',
    history: [{ at: '2026-10-04T08:00:00Z', status: 'In Progress' }],
  }),
], {}, november, new Date('2026-12-01T12:00:00Z'));
assert.equal(slice.rows.length, 1);
assert.equal(slice.rows[0].status, 'Awaiting GM Commercial Review');
assert.equal(slice.cards.find((card) => card.name === 'Awaiting GM Commercial Review')?.value, 1);
assert.equal(slice.cards.find((card) => card.name === 'Total Opportunities')?.value, 1);

const ageing = ageingBins(slice.rows, 'Awaiting GM Commercial Review', november.cutoff);
assert.ok(ageing.group.length === 1);
assert.ok(ageing.bins.some((count) => count === 1));

const delta = compareDelta(41, 36);
assert.equal(delta.delta, 5);
assert.equal(delta.tone, 'up');

assert.equal(
  dashboardStatusOf(
    {
      id: '1',
      awardedToDle: 'Yes',
      bidDecision: 'Bid',
      status: 'Open',
      stage: 'Award',
    } as never,
    new Set(),
  ),
  'Awarded to DLE',
);

const midMonth = new Date('2026-12-02T12:00:00Z');
const december = periodBounds('Month', '2026-12', '', '', midMonth);
assert.equal(inPeriodBounds('2026-12-20', december.start, december.end), true);
assert.equal(withinPeriod('2026-12-20', december.start, december.end, midMonth), false);

const withHistorical = buildPeriodSlice([
  sample({ id: 'H-1', opportunityId: 'h-1', received: '2026-11-02', status: 'Historical', history: [{ at: '2026-11-02', status: 'Historical' }] }),
  sample(),
], {}, november, new Date('2026-12-01T12:00:00Z'));
assert.equal(withHistorical.cards.find((card) => card.name === 'Total Opportunities')?.value, 2);

console.log('tender-dashboard-analytics.test.ts: ok');
