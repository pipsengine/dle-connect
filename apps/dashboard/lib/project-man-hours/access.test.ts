import test from 'node:test';
import assert from 'node:assert/strict';
import { canAdministerManHourMail, canSeeManHourCost, isOrgWideManHourViewer } from './access.ts';

test('a project manager can see cost for scoped work and cannot send the consolidated mail', () => {
  const session = { roles: ['Project Manager'], permissions: ['project.view'], sub: 'pm', isGlobalAdmin: false };
  assert.equal(canSeeManHourCost(session), true);
  assert.equal(canAdministerManHourMail(session), false);
  assert.equal(isOrgWideManHourViewer(session), false);
});

test('cost control sees every project and can send', () => {
  const session = { roles: ['Cost Control Officer'], permissions: ['operations.cost-control.view'], sub: 'cc', isGlobalAdmin: false };
  assert.equal(canSeeManHourCost(session), true);
  assert.equal(canAdministerManHourMail(session), true);
  assert.equal(isOrgWideManHourViewer(session), true);
});

test('a view-only user does not see labour cost', () => {
  const session = { roles: ['Engineer'], permissions: ['project.view'], sub: 'eng', isGlobalAdmin: false };
  assert.equal(canSeeManHourCost(session), false);
  assert.equal(canAdministerManHourMail(session), false);
});
