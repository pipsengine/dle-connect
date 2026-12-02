import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchDaily, type DispatchRepository, type ManHourMail, type ReportRecipient } from './dispatch.ts';
import type { Allocation } from './report.ts';

const rows: Allocation[] = [
  { id: '1', person: 'a', employee: 'Ada', project: 'P1', trade: 'Welder', date: '2026-12-01', period: '2026-12', supervisor: 'Sam', location: 'Yard', wbs: 'W1', reg: 3, ovt: 2, night: 2, costKobo: 500000, status: 'HR Approved' },
  { id: '2', person: 'b', employee: 'Bo', project: 'P2', trade: 'Fitter', date: '2026-12-01', period: '2026-12', supervisor: 'Sam', location: 'Yard', wbs: 'W2', reg: 5, ovt: 0, night: 0, costKobo: 900000, status: 'Submitted' },
];

const recipients: ReportRecipient[] = [
  { id: 'pm-1~PM', email: 'pm@example.com', active: true, role: 'PM', projects: ['P1'] },
  { id: 'pm-2~PM', email: 'other@example.com', active: false, role: 'PM', projects: ['P2'] },
  { id: 'cc-1~CC', email: 'cost@example.com', active: true, role: 'COST_CONTROL', projects: null },
  { id: 'stranger', email: 'nope@example.com', active: true, role: 'GUEST', projects: null },
];

const memoryRepo = (): DispatchRepository & { claims: Map<string, string> } => {
  const claims = new Map<string, string>();
  return {
    claims,
    allocations: async () => rows,
    reportRecipients: async () => recipients,
    claimDelivery: async (key) => {
      const current = claims.get(key);
      if (current === 'sent' || current === 'claimed') return false;
      claims.set(key, 'claimed');
      return true;
    },
    finishDelivery: async (key, status) => {
      claims.set(key, status);
    },
  };
};

test('project mail is scoped, consolidated mail is complete, and a second run does not send', async () => {
  const repo = memoryRepo();
  const sent: ManHourMail[] = [];
  const mailer = { send: async (message: ManHourMail) => { sent.push(message); } };
  const first = await dispatchDaily({ date: '2026-12-01', revision: '1', basis: 'booked', repo, mailer });
  assert.deepEqual(first.map((row) => row.status), ['sent', 'sent']);
  const pm = sent.find((message) => message.to === 'pm@example.com');
  const cost = sent.find((message) => message.to === 'cost@example.com');
  assert.ok(pm);
  assert.ok(cost);
  assert.match(pm.text, /PERS \| REG \| OVT \| MH/);
  assert.match(pm.text, /1 \| 3 \| 2 \| 5/);
  assert.match(pm.text, /Projects: P1/);
  assert.equal(/P2/.test(pm.text), false);
  assert.match(cost.text, /2 \| 8 \| 2 \| 10/);
  assert.match(cost.text, /All projects/);
  assert.equal(sent.some((message) => /salary|₦|kobo|500000|900000/i.test(`${message.text}\n${message.html}`)), false);
  assert.equal(sent.some((message) => message.to === 'other@example.com' || message.to === 'nope@example.com'), false);
  const second = await dispatchDaily({ date: '2026-12-01', revision: '1', basis: 'booked', repo, mailer });
  assert.equal(sent.length, 2);
  assert.ok(second.every((row) => row.status === 'skipped'));
});

test('a failed send can be claimed again', async () => {
  const repo = memoryRepo();
  let fail = true;
  const mailer = {
    send: async () => {
      if (fail) throw new Error('mailbox rejected');
    },
  };
  const failed = await dispatchDaily({ date: '2026-12-01', revision: '1', basis: 'approved', repo, mailer });
  assert.ok(failed.some((row) => row.status === 'failed'));
  fail = false;
  const retried = await dispatchDaily({ date: '2026-12-01', revision: '1', basis: 'approved', repo, mailer });
  assert.ok(retried.some((row) => row.status === 'sent'));
});
