import test from 'node:test';
import assert from 'node:assert/strict';
import { reportDatesDue } from './schedule-clock.ts';

const at = (iso: string) => new Date(iso);

test('weekday morning reports the previous Lagos day', () => {
  assert.deepEqual(reportDatesDue(at('2026-12-02T09:00:00Z'), 7), ['2026-12-01']);
});

test('before the Lagos hour nothing is due', () => {
  assert.deepEqual(reportDatesDue(at('2026-12-02T05:00:00Z'), 7), []);
});

test('Monday covers Friday through Sunday and the weekend itself does not send', () => {
  assert.deepEqual(reportDatesDue(at('2026-12-07T09:00:00Z'), 7), ['2026-12-04', '2026-12-05', '2026-12-06']);
  assert.deepEqual(reportDatesDue(at('2026-12-06T09:00:00Z'), 7), []);
});
