'use client';
import React, { useEffect, useMemo, useState } from 'react';
import { Badge, Button, Field } from '../components/UI';
import { usePortalData } from '../portal-data';

const CATEGORIES = [
  ['weekdayOvertime', 'Outstanding Weekday Overtime'],
  ['mealAllowance', 'Outstanding Meal Allowance'],
  ['saturdayHours', 'Outstanding Saturday Work Hours'],
  ['sundayHours', 'Outstanding Sunday Work Hours'],
  ['leaveAllowance', 'Outstanding Leave Allowance'],
  ['nightAllowance', 'Outstanding Night Allowance'],
  ['publicHoliday', 'Outstanding Public Holiday'],
  ['siteAllowance', 'Outstanding Site Allowance'],
];

const blankValues = () => Object.fromEntries(CATEGORIES.map(([key]) => [key, '']));
const normalizedValues = (payload = {}) => Object.fromEntries(CATEGORIES.map(([key]) => [key, String(payload[key] || '')]));
const hasValue = (values) => CATEGORIES.some(([key]) => Number(values?.[key] || 0) !== 0);

export default function TimesheetArrears() {
  const { snapshot, loading, error, notice, setNotice, save } = usePortalData();
  const periods = useMemo(() => snapshot.periods || [], [snapshot.periods]);
  const employees = useMemo(() => snapshot.directory?.employees || [], [snapshot.directory?.employees]);
  const [periodId, setPeriodId] = useState('');
  const [query, setQuery] = useState('');
  const [drafts, setDrafts] = useState({});
  const [changed, setChanged] = useState(() => new Set());
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');

  useEffect(() => {
    if (!periodId && periods.length) setPeriodId(periods.find((period) => period.status === 'Open')?.id || periods[0].id);
  }, [periodId, periods]);

  const latestByEmployee = useMemo(() => {
    const records = (snapshot.records || [])
      .filter((record) => record.area === 'arrears' && record.tab === 'Timesheet Arrears' && record.periodId === periodId)
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    const latest = new Map();
    records.forEach((record) => {
      const code = String(record.employeeCode || '').toUpperCase();
      if (code && !latest.has(code)) latest.set(code, record);
    });
    return latest;
  }, [snapshot.records, periodId]);

  useEffect(() => {
    const next = {};
    employees.forEach((employee) => {
      next[employee.code] = normalizedValues(latestByEmployee.get(employee.code.toUpperCase())?.payload || blankValues());
    });
    setDrafts(next);
    setChanged(new Set());
  }, [employees, latestByEmployee]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return employees;
    return employees.filter((employee) => `${employee.code} ${employee.name}`.toLowerCase().includes(needle));
  }, [employees, query]);

  const savedCount = [...latestByEmployee.values()].filter((record) => hasValue(record.payload)).length;
  const categoryCount = CATEGORIES.filter(([key]) => [...latestByEmployee.values()].some((record) => Number(record.payload?.[key] || 0) !== 0)).length;
  const setCell = (employeeCode, key, value) => {
    if (value !== '' && (!Number.isFinite(Number(value)) || Number(value) < 0)) return;
    setDrafts((current) => ({ ...current, [employeeCode]: { ...(current[employeeCode] || blankValues()), [key]: value } }));
    setChanged((current) => new Set(current).add(employeeCode));
  };
  const saveChanges = async () => {
    if (!periodId || !changed.size) return;
    setSaving(true);
    setFormError('');
    try {
      const rows = [...changed].map((employeeCode) => {
        const employee = employees.find((item) => item.code === employeeCode);
        return {
          employeeCode,
          employeeName: employee?.name || employeeCode,
          supervisor: employee?.supervisor || '',
          location: employee?.location || '',
          workCenter: employee?.workCenter || '',
          payload: normalizedValues(drafts[employeeCode] || blankValues()),
        };
      });
      await save({ action: 'save-arrears', periodId, rows });
      setNotice(`${rows.length} timesheet arrears record${rows.length === 1 ? '' : 's'} saved.`);
      setChanged(new Set());
    } catch (saveError) {
      setFormError(saveError.message);
    } finally {
      setSaving(false);
    }
  };

  return <>
    <div className="pageTitle">
      <div><span className="eyebrow">TIMESHEET MANAGEMENT</span><h1>Timesheet Arrears</h1><p>Capture outstanding timesheet hours and allowances by employee and period. Every save creates an auditable history record.</p></div>
      <div className="actions"><Button disabled={saving || !changed.size || !periodId} onClick={saveChanges}>{saving ? 'Saving…' : `Save Changes${changed.size ? ` (${changed.size})` : ''}`}</Button></div>
    </div>
    {(error || formError) && <div className="success" style={{ background: '#fef2f2', color: '#991b1b' }}>{error || formError}</div>}
    {notice && <div className="success">{notice} <button type="button" onClick={() => setNotice('')}>×</button></div>}
    <section className="metricGrid">
      <div className="metric"><span>Employees With Arrears</span><b>{savedCount}</b><small>In the selected period</small></div>
      <div className="metric"><span>Arrears Categories</span><b>{categoryCount}</b><small>Categories containing values</small></div>
      <div className="metric"><span>Unsaved Employees</span><b>{changed.size}</b><small>Rows changed on this page</small></div>
      <div className="metric"><span>Active Employees</span><b>{employees.length}</b><small>Available for arrears capture</small></div>
    </section>
    <section className="panel">
      <div className="panelHead">
        <div><h3>Employee arrears matrix</h3><p>Enter hours or allowance values in the applicable columns.</p></div>
        <input className="searchInput" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search employee code or name" />
      </div>
      <div className="filterRow">
        <Field label="Timesheet Period"><select value={periodId} onChange={(event) => setPeriodId(event.target.value)}><option value="">Select period...</option>{periods.map((period) => <option key={period.id} value={period.id}>{period.name} · {period.status}</option>)}</select></Field>
      </div>
      <div className="tableWrap bookingMatrix">
        <table>
          <thead><tr><th>S/No</th><th>Employee</th>{CATEGORIES.map(([key, label]) => <th key={key}><span className="hourHead">{label}</span></th>)}<th>Status</th></tr></thead>
          <tbody>
            {visible.map((employee, index) => {
              const values = drafts[employee.code] || blankValues();
              const dirty = changed.has(employee.code);
              return <tr key={employee.code}>
                <td>{index + 1}</td>
                <td><b>{employee.name}</b><small className="block">{employee.code}</small></td>
                {CATEGORIES.map(([key, label]) => <td key={key}><input type="number" min="0" step="0.5" inputMode="decimal" aria-label={`${label} for ${employee.name}`} value={values[key] || ''} onChange={(event) => setCell(employee.code, key, event.target.value)} /></td>)}
                <td><Badge tone={dirty ? 'amber' : hasValue(values) ? 'green' : 'slate'}>{dirty ? 'Unsaved' : hasValue(values) ? 'Saved' : 'No arrears'}</Badge></td>
              </tr>;
            })}
            {!loading && !visible.length && <tr><td colSpan={11}>No active employee matches this search.</td></tr>}
            {loading && <tr><td colSpan={11}>Loading employees and arrears…</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  </>;
}
