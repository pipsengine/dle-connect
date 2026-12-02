import test from 'node:test';
import assert from 'node:assert/strict';
import { availableHours, matrix, performance, searchRows, selectRows, totals, type Allocation } from './report.ts';
import { matrixSheetRows, reportPdf, workbook } from './export-pack.ts';

const rows: Allocation[] = [
  { id: '1', person: 'a', employee: 'Ada', project: 'P1', trade: 'Welder', date: '2026-12-01', period: '2026-12', supervisor: 'Sam', location: 'Yard', wbs: 'W1', reg: 3, ovt: 2, night: 2, costKobo: 100, status: 'HR Approved' },
  { id: '2', person: 'a', employee: 'Ada', project: 'P2', trade: 'Welder', date: '2026-12-01', period: '2026-12', supervisor: 'Sam', location: 'Yard', wbs: 'W2', reg: 5, ovt: 0, night: 0, costKobo: 200, status: 'Submitted' },
];

test('unique headcount, hours and cost', () => {
  const summary = matrix(rows);
  assert.equal(summary.grand.pers, 1);
  assert.equal(summary.grand.mh, 10);
  assert.equal(summary.grand.cost, 300);
  assert.equal(summary.grand.night, 2);
});

test('scope and approval', () => {
  assert.equal(selectRows(rows, { basis: 'approved' }, ['P1']).length, 1);
  assert.equal(selectRows(rows, {}, []).length, 0);
  assert.equal(selectRows(rows, { basis: 'booked' }).length, 2);
});

test('missing budget and cost', () => {
  assert.equal(performance(rows)[0].budget, null);
  assert.equal(totals([{ ...rows[0], costKobo: null }]).cost, null);
  assert.equal(totals([rows[0], { ...rows[1], id: '3', costKobo: null }]).cost, 100);
});

test('duplicate rejection', () => {
  assert.throws(() => totals([rows[0], rows[0]]));
});

test('search matches employee, project and wbs', () => {
  assert.equal(searchRows(rows, 'w2').length, 1);
  assert.equal(searchRows(rows, 'ada').length, 2);
});

test('available hours use working days only', () => {
  assert.equal(availableHours(rows, '2026-12-01', '2026-12-01', []), 8);
  assert.equal(availableHours(rows, '', '2026-12-01'), null);
});

test('workbook is PERS REG OVT MH and contains no salary', () => {
  const sheet = matrixSheetRows(matrix(rows));
  const flat = sheet.flat().map((value) => String(value));
  assert.ok(flat.includes('PERS'));
  assert.ok(flat.includes('REG'));
  assert.ok(flat.includes('OVT'));
  assert.ok(flat.includes('MH'));
  assert.equal(flat.some((value) => /salary|rate|kobo/i.test(value)), false);
  assert.equal(workbook(matrix(rows)).subarray(0, 2).toString(), 'PK');
  assert.equal(reportPdf(['PERS | REG | OVT | MH', '1 | 8 | 2 | 10']).subarray(0, 5).toString(), '%PDF-');
});
