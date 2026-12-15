import assert from 'node:assert/strict';
import {
  COLUMN_FILTER_NONE,
  clearVisibleColumnValues,
  columnSelectionList,
  selectVisibleColumnValues,
  toggleColumnSelection,
} from './payment-column-filter.ts';

const departments = ['FINANCE', 'PROCUREMENT', 'PRODUCTION'];

assert.deepEqual(columnSelectionList(null, departments), departments);
assert.deepEqual(toggleColumnSelection(null, departments, 'PRODUCTION'), ['FINANCE', 'PROCUREMENT']);
assert.deepEqual(selectVisibleColumnValues(departments, ['PROCUREMENT', 'PRODUCTION']), ['PROCUREMENT', 'PRODUCTION']);
assert.equal(selectVisibleColumnValues(departments, departments), null);
assert.deepEqual(clearVisibleColumnValues(null, departments, departments), [COLUMN_FILTER_NONE]);
assert.deepEqual(
  clearVisibleColumnValues(null, departments, ['PROCUREMENT']),
  ['FINANCE', 'PRODUCTION'],
);
assert.deepEqual(toggleColumnSelection(['PROCUREMENT'], departments, 'PROCUREMENT'), [COLUMN_FILTER_NONE]);
assert.deepEqual(toggleColumnSelection([COLUMN_FILTER_NONE], departments, 'FINANCE'), ['FINANCE']);

console.log('payment-column-filter.test.ts: ok');
