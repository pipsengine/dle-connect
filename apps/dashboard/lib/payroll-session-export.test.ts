/**
 * Accountant payroll Excel export must match Finance Manager export access
 * without granting stage approval.
 * Run: npx tsx --tsconfig apps/dashboard/tsconfig.json apps/dashboard/lib/payroll-session-export.test.ts
 */
import assert from 'node:assert/strict';
import { canAccessHrisPath } from './access/route-access.ts';
import { permissionsForRoles } from './auth/rbac.ts';
import { managementPermissions, roleFromSession } from './payroll-session.ts';

const accountantRole = roleFromSession({
  sub: 'usr-P0385',
  username: 'P0385',
  fullName: 'Ifeanyi Emesiana',
  roles: ['Accountant'],
  permissions: ['enterprise.view', 'finance.view', 'finance.create', 'finance.edit'],
  status: 'Active',
  firstLoginRequired: false,
  passwordResetRequired: false,
  iat: 0,
  exp: 0,
});

const financeManagerRole = roleFromSession({
  sub: 'usr-P0429',
  username: 'P0429',
  fullName: 'Rapheal Iyanda',
  roles: ['Accountant', 'Finance Manager'],
  permissions: [],
  status: 'Active',
  firstLoginRequired: false,
  passwordResetRequired: false,
  iat: 0,
  exp: 0,
});

assert.equal(accountantRole, 'Employee');
assert.equal(financeManagerRole, 'Finance Manager');

const accountantPack = permissionsForRoles(['Accountant']);
const accountant = managementPermissions(accountantRole, { permissions: accountantPack });
const financeManager = managementPermissions(financeManagerRole, { permissions: permissionsForRoles(['Finance Manager']) });
const plainEmployee = managementPermissions('Employee', { permissions: ['enterprise.view'] });

assert.equal(accountant.canExport, true);
assert.equal(accountant.canViewMoney, true);
assert.equal(accountant.canPost, true);
assert.equal(financeManager.canExport, true);
assert.equal(financeManager.canViewMoney, true);
assert.equal(plainEmployee.canExport, false);
assert.equal(plainEmployee.canViewMoney, false);
assert.equal(plainEmployee.canPost, false);
assert.equal(accountant.canApprove, false);
assert.equal(financeManager.canApprove, true);
assert.equal(canAccessHrisPath({
  roles: ['Accountant'],
  permissions: accountantPack,
  department: 'FINANCE AND ACCOUNT',
  unit: 'DLE',
}, '/hris/payroll-management/bank-finance'), true);

console.log('payroll-session-export.test.ts OK');
