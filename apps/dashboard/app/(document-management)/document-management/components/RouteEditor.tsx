"use client";

import { ArrowDown, ArrowUp, Mail, Plus, Search, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { approvers, jobTitleOf, WORKFLOW_TYPES } from '../lib/meta';
import type { RouteInput, RouteStepInput } from '../lib/store';
import type { DcUser, WorkflowType } from '../lib/types';
import { cx, inputClass } from './ui';

export const emptyRoute = (): RouteInput => ({ type: 'individual', steps: [{ approverId: '', requireSignature: true }] });

function ApproverSearch({ people, selectedId, takenIds, onSelect, onExternal }: { people: DcUser[]; selectedId: string; takenIds: Set<string>; onSelect: (id: string) => void; onExternal: () => void }) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const selected = people.find((person) => person.id === selectedId);
  const term = query.trim().toLowerCase();
  const matches = useMemo(() => {
    const available = people.filter((person) => person.id === selectedId || !takenIds.has(person.id));
    if (!term) return available.slice(0, 8);
    return available.filter((person) => `${person.name} ${person.jobTitle || ''} ${person.designation} ${person.department}`.toLowerCase().includes(term)).slice(0, 12);
  }, [people, selectedId, takenIds, term]);
  const selectedTitle = jobTitleOf(selected);
  const shown = open || !selected ? query : `${selected.name}${selectedTitle ? ` — ${selectedTitle}` : ''}`;

  return (
    <div className="relative min-w-[220px] flex-1" onBlur={() => setOpen(false)}>
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
      <input
        value={shown}
        onChange={(event) => {
          setQuery(event.target.value);
          setOpen(true);
        }}
        onFocus={() => {
          setQuery('');
          setOpen(true);
        }}
        placeholder="Search employee by name"
        aria-label="Search approver by name"
        aria-expanded={open}
        aria-autocomplete="list"
        className={cx(inputClass, 'py-2 pl-9')}
      />
      {open && (
        <ul className="absolute z-30 mt-1 max-h-64 w-full overflow-auto rounded-xl border border-slate-200 bg-white py-1 shadow-lg" role="listbox">
          {matches.map((person) => (
            <li key={person.id}>
              <button
                type="button"
                role="option"
                aria-selected={person.id === selectedId}
                className="flex w-full flex-col px-3 py-2 text-left hover:bg-blue-50"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  onSelect(person.id);
                  setQuery('');
                  setOpen(false);
                }}
              >
                <span className="text-sm font-medium text-slate-900">{person.name}</span>
                <span className="text-xs text-slate-500">{[jobTitleOf(person), person.department].filter(Boolean).join(' · ')}</span>
              </button>
            </li>
          ))}
          {term && matches.length === 0 && <li className="px-3 py-2 text-sm text-slate-500">No employee matches “{query.trim()}”.</li>}
          {!term && <li className="px-3 py-2 text-xs text-slate-400">Type a name. {people.length} employees can be chosen.</li>}
          <li className="border-t border-slate-100">
            <button type="button" className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm font-medium text-blue-700 hover:bg-blue-50" onMouseDown={(event) => event.preventDefault()} onClick={onExternal}>
              <Mail className="h-4 w-4" /> External person (by email)
            </button>
          </li>
        </ul>
      )}
    </div>
  );
}

/**
 * Builds an individual, sequential or parallel approval route. An approver is a staff member, or an
 * external person (name and email) who is sent a private link to review and sign.
 */
export function RouteEditor({ value, onChange, ownerId, pdf, error }: { value: RouteInput; onChange: (r: RouteInput) => void; ownerId: string; pdf: boolean; error?: string | null }) {
  const people = approvers().filter((u) => u.id !== ownerId);
  const blank = (): RouteStepInput => ({ approverId: '', requireSignature: pdf });
  const setType = (type: WorkflowType) => {
    const steps = type === 'individual' ? value.steps.slice(0, 1) : value.steps.length < 2 ? [...value.steps, blank()] : value.steps;
    onChange({ type, steps });
  };
  const setStep = (i: number, patch: Partial<RouteStepInput>) => onChange({ ...value, steps: value.steps.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  const move = (i: number, by: number) => {
    const steps = [...value.steps];
    [steps[i], steps[i + by]] = [steps[i + by], steps[i]];
    onChange({ ...value, steps });
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Workflow type">
        {WORKFLOW_TYPES.map((t) => (
          <button
            key={t.value}
            type="button"
            role="radio"
            aria-checked={value.type === t.value}
            onClick={() => setType(t.value)}
            className={cx('rounded-xl border p-3 text-left transition', value.type === t.value ? 'border-blue-500 bg-blue-50/60 ring-1 ring-blue-500' : 'border-slate-200 hover:border-slate-300')}
          >
            <span className={cx('block text-sm font-semibold', value.type === t.value ? 'text-blue-700' : 'text-slate-800')}>{t.label}</span>
            <span className="mt-0.5 block text-xs text-slate-500">{t.description}</span>
          </button>
        ))}
      </div>

      <ol className="space-y-2">
        {value.steps.map((s, i) => (
          <li key={i} className="space-y-2 rounded-xl border border-slate-200 bg-white p-2.5">
            <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
              <span className="flex h-7 min-w-7 items-center justify-center rounded-full bg-slate-900 px-2 text-xs font-bold text-white">{value.type === 'parallel' ? '∥' : i + 1}</span>
              {s.external ? (
                <p className="min-w-[220px] flex-1 truncate text-sm font-medium text-slate-700">External approver</p>
              ) : (
                <ApproverSearch
                  people={people}
                  selectedId={s.approverId}
                  takenIds={new Set(value.steps.filter((step, j) => j !== i && !step.external).map((step) => step.approverId))}
                  onSelect={(id) => setStep(i, { approverId: id, external: undefined })}
                  onExternal={() => setStep(i, { approverId: '', external: s.external ?? { name: '', email: '' } })}
                />
              )}
              <label className={cx('flex items-center gap-2 whitespace-nowrap rounded-lg px-2 py-1.5 text-sm', pdf ? 'text-slate-700' : 'text-slate-400')} title={pdf ? undefined : 'This file cannot be signed'}>
                <input type="checkbox" checked={pdf && s.requireSignature} disabled={!pdf} onChange={(e) => setStep(i, { requireSignature: e.target.checked })} className="h-4 w-4 accent-blue-600" />
                Signs
              </label>
              {value.type === 'sequential' && (
                <span className="flex">
                  <button type="button" onClick={() => move(i, -1)} disabled={i === 0} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 disabled:opacity-30" aria-label={`Move approver ${i + 1} up`}>
                    <ArrowUp className="h-4 w-4" />
                  </button>
                  <button type="button" onClick={() => move(i, 1)} disabled={i === value.steps.length - 1} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 disabled:opacity-30" aria-label={`Move approver ${i + 1} down`}>
                    <ArrowDown className="h-4 w-4" />
                  </button>
                </span>
              )}
              {value.type !== 'individual' && value.steps.length > 1 && (
                <button type="button" onClick={() => onChange({ ...value, steps: value.steps.filter((_, j) => j !== i) })} className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600" aria-label={`Remove approver ${i + 1}`}>
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
            {s.external && (
              <div className="grid gap-2 pl-9 sm:grid-cols-2">
                <input value={s.external.name} onChange={(e) => setStep(i, { external: { ...s.external!, name: e.target.value } })} placeholder="Full name" aria-label={`External approver ${i + 1} name`} className={cx(inputClass, 'py-2')} />
                <div className="relative">
                  <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input type="email" value={s.external.email} onChange={(e) => setStep(i, { external: { ...s.external!, email: e.target.value } })} placeholder="name@company.com" aria-label={`External approver ${i + 1} email`} className={cx(inputClass, 'py-2 pl-9')} />
                </div>
                <p className="text-xs text-slate-500 sm:col-span-2">
                  They are emailed a private link and an access code to review{s.requireSignature && pdf ? ' and sign' : ''}. No account is needed.{' '}
                  <button type="button" className="font-medium text-blue-600 hover:underline" onClick={() => setStep(i, { external: undefined, approverId: '' })}>
                    Search staff instead
                  </button>
                </p>
              </div>
            )}
          </li>
        ))}
      </ol>
      {value.type !== 'individual' && (
        <button type="button" onClick={() => onChange({ ...value, steps: [...value.steps, blank()] })} className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-sm font-medium text-blue-600 hover:bg-blue-50">
          <Plus className="h-4 w-4" /> Add approver
        </button>
      )}
      <p className="text-xs text-slate-500">Each approver is notified by email when it is their turn.{!pdf && ' This file cannot be shown as a PDF, so it is approved without signatures. Upload a PDF, .docx or Excel file to collect signatures.'}</p>
      {error && <p className="text-sm text-red-600">{error}</p>}
    </div>
  );
}
