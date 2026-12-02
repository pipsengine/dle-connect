'use client';

import { ClipboardCheck, FilePlus2, Plus, Printer, Save, Search, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { fmtDate, formDate } from '@/lib/galvanizing/release-meta';
import type { GalvanizingMaterial, GalvanizingSnapshot, GalvanizingWorkOrder, GalvanizingWorkOrderLine } from '@/lib/galvanizing/types';
import { longDate, money, WORK_ORDER_CC, WORK_ORDER_REF, workOrderApproved } from '@/lib/galvanizing/work-order-meta';

type Draft = Omit<GalvanizingWorkOrder, 'id' | 'createdAt' | 'updatedAt'> & { id?: number };

const inputClass = 'h-11 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-900 outline-none transition focus:border-[#0b1f4a] focus:ring-4 focus:ring-[#0b1f4a]/10';
const labelClass = 'mb-1.5 block text-xs font-semibold text-slate-600';
const today = () => new Date().toISOString().slice(0, 10);
const isAmount = (value: string) => !value.trim() || /^\d+(\.\d{1,2})?$/.test(value.replace(/[,\s]/g, ''));

const blankLine = (): GalvanizingWorkOrderLine => ({
  materialId: 0,
  poNumber: '',
  jobNumber: '',
  client: '',
  jobDescription: '',
  quantity: '',
  amountNaira: '',
  amountUsd: '',
  startDate: '',
  finishDate: '',
  remark: '',
});

const blankOrder = (): Draft => ({
  workOrderDate: today(),
  lines: [blankLine()],
  preparedBy: '',
  preparedByDesignation: 'Sales Manager',
  preparedByDate: today(),
  approvedBy: '',
  approvedByDesignation: 'MD / CEO',
  approvedByDate: '',
});

const netKg = (material: GalvanizingMaterial) => {
  if (material.weighMethod === 'direct') return material.directNetWeight;
  if (material.grossWeight == null || material.emptyWeight == null || material.emptyWeight >= material.grossWeight) return null;
  return Math.round((material.grossWeight - material.emptyWeight) * 1000) / 1000;
};

const fromMaterial = (material: GalvanizingMaterial) => {
  const net = netKg(material);
  return {
    client: material.clientName,
    jobDescription: material.items,
    quantity: net == null ? '' : `${net} kg`,
    materialId: material.id,
  };
};

const nairaTotal = (order: { lines: GalvanizingWorkOrderLine[] }) => {
  const values = order.lines.map((line) => Number(line.amountNaira.replace(/[,\s]/g, ''))).filter((value) => Number.isFinite(value) && value > 0);
  return values.length ? `₦${money(String(values.reduce((sum, value) => sum + value, 0)))}` : '—';
};

function usePlant() {
  const [data, setData] = useState<GalvanizingSnapshot | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    fetch('/api/galvanizing', { cache: 'no-store' })
      .then((res) => res.json().then((json) => ({ ok: res.ok, json })))
      .then(({ ok, json }) => {
        if (!active) return;
        if (!ok) setError(json.error || 'Unable to load work orders.');
        else setData(json.data);
      })
      .catch(() => { if (active) setError('Unable to load work orders.'); });
    return () => { active = false; };
  }, []);
  const post = async (action: string, payload: Record<string, unknown>) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await fetch('/api/galvanizing', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...payload }) });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'The action was rejected.');
      setData(json.data);
      setNotice(json.notice || 'Saved.');
      return json.data as GalvanizingSnapshot;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The action was rejected.');
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { data, error, notice, busy, post };
}

export function WorkOrderRegister() {
  const plant = usePlant();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<Draft | null>(null);
  const [openKey, setOpenKey] = useState(0);
  const orders = plant.data?.workOrders || [];
  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return [...orders]
      .filter((order) => !needle || order.lines.some((line) => [line.jobNumber, line.client, line.jobDescription, line.poNumber].some((value) => value.toLowerCase().includes(needle))))
      .sort((a, b) => b.workOrderDate.localeCompare(a.workOrderDate) || b.updatedAt.localeCompare(a.updatedAt));
  }, [orders, query]);
  const canEdit = Boolean(plant.data && (plant.data.capabilities.intake || plant.data.capabilities.release));
  const show = (order: Draft | null) => {
    setOpen(order);
    setOpenKey((key) => key + 1);
  };
  const refreshOpen = (data: GalvanizingSnapshot, id: number) => {
    const next = data.workOrders.find((order) => order.id === id);
    if (next) show(next);
  };
  if (!plant.data && !plant.error) return <div className="rounded-2xl border border-slate-200 bg-white p-10 text-sm text-slate-500">Loading work orders…</div>;
  return (
    <div className="space-y-6">
      {plant.notice ? <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">{plant.notice}</div> : null}
      {plant.error && !open ? <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-800">{plant.error}</div> : null}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-500">Jobs and intake</div>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-slate-950">Work Order Approval</h1>
          <p className="mt-2 text-sm text-slate-600">Work orders prepared by Sales and approved by the MD / CEO (form {WORK_ORDER_REF.docNo}).</p>
        </div>
        <button type="button" disabled={!canEdit} onClick={() => show(blankOrder())} className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0b1f4a] px-4 text-sm font-semibold text-white disabled:opacity-40"><FilePlus2 className="h-4 w-4" /> New Work Order</button>
      </div>
      <label className="relative block rounded-2xl border border-slate-200 bg-white p-4">
        <Search className="pointer-events-none absolute left-7 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
        <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search job number, client, description, P.O. number…" className={`${inputClass} pl-10`} />
      </label>
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
        {rows.length === 0 ? (
          <div className="px-6 py-16 text-center">
            <ClipboardCheck className="mx-auto h-7 w-7 text-slate-400" />
            <h2 className="mt-3 text-base font-semibold text-slate-950">{query ? 'No work order matches your search' : 'No work orders yet'}</h2>
            <p className="mt-1 text-sm text-slate-500">{query ? 'Try a different search.' : 'Prepare the first work order approval.'}</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                  <th className="px-5 py-3">Date</th><th className="px-4 py-3">Job number</th><th className="px-4 py-3">Client</th><th className="px-4 py-3">Job description</th><th className="px-4 py-3 text-right">Amount</th><th className="px-4 py-3">Prepared by</th><th className="px-5 py-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((order) => (
                  <tr key={order.id} className="cursor-pointer align-top hover:bg-slate-50" onClick={() => canEdit && show(order)}>
                    <td className="whitespace-nowrap px-5 py-3 text-slate-600">{fmtDate(order.workOrderDate)}</td>
                    <td className="whitespace-nowrap px-4 py-3 font-mono text-xs font-semibold text-slate-800">{order.lines.map((line, index) => <span key={index} className="block">{line.jobNumber || '—'}</span>)}</td>
                    <td className="px-4 py-3 font-medium text-slate-900">{[...new Set(order.lines.map((line) => line.client))].join(', ')}</td>
                    <td className="max-w-[320px] px-4 py-3 text-slate-600"><span className="block truncate">{order.lines[0]?.jobDescription}</span>{order.lines.length > 1 ? <span className="text-xs text-slate-400">+{order.lines.length - 1} more row{order.lines.length > 2 ? 's' : ''}</span> : null}</td>
                    <td className="whitespace-nowrap px-4 py-3 text-right font-semibold tabular-nums text-slate-900">{nairaTotal(order)}</td>
                    <td className="px-4 py-3 text-slate-600">{order.preparedBy || '—'}</td>
                    <td className="px-5 py-3">{workOrderApproved(order) ? <span className="rounded-full bg-emerald-50 px-2 py-1 text-xs font-semibold text-emerald-700">Approved {fmtDate(order.approvedByDate)}</span> : <span className="rounded-full bg-amber-50 px-2 py-1 text-xs font-semibold text-amber-700">Awaiting approval</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {open && plant.data ? (
        <WorkOrderDialog
          key={openKey}
          initial={open}
          materials={plant.data.materials || []}
          canRelease={plant.data.capabilities.release}
          busy={plant.busy}
          serverError={plant.error}
          onClose={() => setOpen(null)}
          onSave={(draft) => plant.post('save-work-order', draft).then((saved) => Boolean(saved))}
          onDelete={open.id ? () => plant.post('delete-work-order', { id: open.id }).then((saved) => Boolean(saved)) : undefined}
          onApprove={open.id ? async () => { const saved = await plant.post('approve-work-order', { id: open.id }); if (saved) refreshOpen(saved, open.id!); } : undefined}
          onRevoke={open.id ? async () => { const saved = await plant.post('revoke-work-order', { id: open.id }); if (saved) refreshOpen(saved, open.id!); } : undefined}
        />
      ) : null}
    </div>
  );
}

function WorkOrderDialog({ initial, materials, canRelease, busy, serverError, onClose, onSave, onDelete, onApprove, onRevoke }: {
  initial: Draft;
  materials: GalvanizingMaterial[];
  canRelease: boolean;
  busy: boolean;
  serverError: string;
  onClose: () => void;
  onSave: (draft: Draft) => Promise<boolean>;
  onDelete?: () => Promise<boolean>;
  onApprove?: () => Promise<void>;
  onRevoke?: () => Promise<void>;
}) {
  const [start] = useState(initial);
  const [draft, setDraft] = useState<Draft>(initial);
  const [tab, setTab] = useState<'details' | 'preview'>('details');
  const [submitted, setSubmitted] = useState(false);
  const [confirm, setConfirm] = useState<'delete' | 'discard' | null>(null);
  const docRef = useRef<HTMLDivElement>(null);
  const jobs = useMemo(() => [...materials].sort((a, b) => b.jobNo.localeCompare(a.jobNo)), [materials]);
  const errors = validate(draft);
  const shown = submitted ? errors : {};
  const dirty = JSON.stringify(draft) !== JSON.stringify(start);
  const approved = workOrderApproved(draft);
  const requestClose = () => {
    if (confirm) { setConfirm(null); return; }
    if (dirty) setConfirm('discard');
    else onClose();
  };
  const setLine = (index: number, patch: Partial<GalvanizingWorkOrderLine>) => setDraft((current) => ({ ...current, lines: current.lines.map((line, lineIndex) => lineIndex === index ? { ...line, ...patch } : line) }));
  const setJobNumber = (index: number, value: string) => {
    const jobNumber = value.toUpperCase();
    const material = jobs.find((item) => item.jobNo.toUpperCase() === jobNumber.trim());
    setDraft((current) => ({
      ...current,
      lines: current.lines.map((line, lineIndex) => {
        if (lineIndex !== index) return line;
        if (!material || material.id === line.materialId) return { ...line, jobNumber };
        return { ...line, jobNumber: material.jobNo, ...fromMaterial(material) };
      }),
    }));
  };
  const save = async () => {
    setSubmitted(true);
    if (Object.keys(validate(draft)).length) { setTab('details'); return; }
    const clean: Draft = {
      ...draft,
      preparedBy: draft.preparedBy.trim(),
      preparedByDesignation: draft.preparedByDesignation.trim(),
      lines: draft.lines.map((line) => ({
        ...line,
        poNumber: line.poNumber.trim(),
        jobNumber: line.jobNumber.trim().toUpperCase(),
        client: line.client.trim(),
        jobDescription: line.jobDescription.trim(),
        quantity: line.quantity.trim(),
        amountNaira: line.amountNaira.trim(),
        amountUsd: line.amountUsd.trim(),
        remark: line.remark.trim(),
      })),
    };
    if (await onSave(clean)) onClose();
  };
  return (
    <Modal wide title={initial.id ? 'Work Order Approval' : 'New Work Order Approval'} text={`Form ${WORK_ORDER_REF.docNo}, Revision ${WORK_ORDER_REF.revision}`} onClose={requestClose} footer={(
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex gap-2">
          {onDelete ? <button type="button" onClick={() => setConfirm('delete')} className="inline-flex h-10 items-center gap-2 rounded-lg px-3 text-sm font-semibold text-rose-700 hover:bg-rose-50"><Trash2 className="h-4 w-4" /> Delete</button> : null}
          {canRelease && onApprove && !approved ? <button type="button" disabled={busy || dirty || !initial.id} onClick={() => void onApprove()} className="h-10 rounded-lg border border-slate-200 px-3 text-sm font-semibold disabled:opacity-40">Approve</button> : null}
          {canRelease && onRevoke && approved ? <button type="button" disabled={busy} onClick={() => void onRevoke()} className="h-10 rounded-lg border border-slate-200 px-3 text-sm font-semibold disabled:opacity-40">Withdraw approval</button> : null}
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={requestClose} className="h-10 rounded-lg px-4 text-sm font-semibold text-slate-600">Cancel</button>
          <button type="button" onClick={() => docRef.current && printOrder(docRef.current)} className="inline-flex h-10 items-center gap-2 rounded-lg border border-slate-200 px-3 text-sm font-semibold"><Printer className="h-4 w-4" /> Print / PDF</button>
          <button type="button" disabled={busy || (Boolean(initial.id) && !dirty)} onClick={() => void save()} className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#0b1f4a] px-4 text-sm font-semibold text-white disabled:opacity-40"><Save className="h-4 w-4" />{initial.id ? 'Save changes' : 'Save work order'}</button>
        </div>
      </div>
    )}>
      <div className="mb-5 flex gap-2" role="group" aria-label="View">
        {(['details', 'preview'] as const).map((item) => (
          <button key={item} type="button" onClick={() => setTab(item)} className={`h-10 rounded-lg px-4 text-sm font-semibold ${tab === item ? 'bg-[#0b1f4a] text-white' : 'bg-slate-100 text-slate-700'}`}>{item === 'details' ? 'Details' : 'Form preview'}</button>
        ))}
      </div>
      <div className={tab === 'details' ? 'space-y-6' : 'hidden'}>
        <div className="max-w-xs"><Field label="Date" type="date" value={draft.workOrderDate} onChange={(value) => setDraft((current) => ({ ...current, workOrderDate: value }))} required error={shown.workOrderDate} /></div>
        <datalist id="galv-job-numbers">{jobs.map((material) => <option key={material.id} value={material.jobNo}>{material.clientName} · {material.items}</option>)}</datalist>
        <div className="space-y-4">
          {draft.lines.map((line, index) => (
            <section key={index} aria-label={`S/N ${index + 1}`} className="rounded-xl border border-slate-200 p-4">
              <div className="mb-3 flex items-center justify-between">
                <h4 className="text-sm font-semibold text-slate-800">S/N {index + 1}</h4>
                {draft.lines.length > 1 ? <button type="button" onClick={() => setDraft((current) => ({ ...current, lines: current.lines.filter((_, lineIndex) => lineIndex !== index) }))} className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-slate-500 hover:bg-rose-50 hover:text-rose-600"><X className="h-3.5 w-3.5" /> Remove</button> : null}
              </div>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="Job number" value={line.jobNumber} onChange={(value) => setJobNumber(index, value)} required error={shown[`${index}.jobNumber`]} hint={line.materialId ? 'Filled from the material register' : 'Pick a registered job no. to fill the row'} list="galv-job-numbers" placeholder="DLPC/10025" />
                <Field label="P.O. number" value={line.poNumber} onChange={(value) => setLine(index, { poNumber: value })} />
                <Field label="Client" value={line.client} onChange={(value) => setLine(index, { client: value })} required error={shown[`${index}.client`]} className="sm:col-span-2" />
                <label className="block sm:col-span-2 lg:col-span-3"><span className={labelClass}>Job description *</span><textarea rows={2} value={line.jobDescription} placeholder="e.g. Galvanization of cable tray accessories" onChange={(event) => setLine(index, { jobDescription: event.target.value })} className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-[#0b1f4a]" />{shown[`${index}.jobDescription`] ? <span className="mt-1 block text-xs font-medium text-rose-700">{shown[`${index}.jobDescription`]}</span> : null}</label>
                <Field label="Quantity" value={line.quantity} onChange={(value) => setLine(index, { quantity: value })} required error={shown[`${index}.quantity`]} placeholder="e.g. 600PCS or 450kg" />
                <Field label="Amount (₦)" value={line.amountNaira} onChange={(value) => setLine(index, { amountNaira: value })} error={shown[`${index}.amountNaira`]} placeholder="0.00" />
                <Field label="Amount ($)" value={line.amountUsd} onChange={(value) => setLine(index, { amountUsd: value })} error={shown[`${index}.amountUsd`]} placeholder="0.00" />
                <Field label="Start date" type="date" value={line.startDate} onChange={(value) => setLine(index, { startDate: value })} />
                <Field label="Finish date" type="date" value={line.finishDate} onChange={(value) => setLine(index, { finishDate: value })} error={shown[`${index}.finishDate`]} />
                <Field label="Remark" value={line.remark} onChange={(value) => setLine(index, { remark: value })} placeholder="e.g. VAT Exclusive" className="sm:col-span-2 lg:col-span-4" />
              </div>
            </section>
          ))}
          <button type="button" onClick={() => setDraft((current) => ({ ...current, lines: [...current.lines, blankLine()] }))} className="inline-flex h-10 items-center gap-2 rounded-lg border border-slate-200 px-3 text-sm font-semibold"><Plus className="h-4 w-4" /> Add row</button>
        </div>
        <div className="space-y-4 border-t border-slate-100 pt-5">
          <h3 className="text-sm font-semibold text-slate-800">Prepared by</h3>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Name" value={draft.preparedBy} onChange={(value) => setDraft((current) => ({ ...current, preparedBy: value }))} required error={shown.preparedBy} />
            <Field label="Designation" value={draft.preparedByDesignation} onChange={(value) => setDraft((current) => ({ ...current, preparedByDesignation: value }))} />
            <Field label="Date" type="date" value={draft.preparedByDate} onChange={(value) => setDraft((current) => ({ ...current, preparedByDate: value }))} />
          </div>
        </div>
        <p className="text-xs text-slate-500">Approval is recorded by a user who can release galvanizing work. The signature line stays blank for signing on the printed form.{dirty && canRelease ? ' Save changes before approving.' : ''}</p>
        {serverError ? <p className="text-sm font-medium text-rose-700">{serverError}</p> : null}
      </div>
      <div className={tab === 'preview' ? 'overflow-x-auto rounded-xl bg-slate-100 p-2' : 'hidden'}>
        <div className="min-w-[920px] shadow-[0_2px_12px_rgba(15,23,42,0.12)]"><WorkOrderDocument sheetRef={docRef} order={draft} /></div>
      </div>
      {confirm ? (
        <Modal title={confirm === 'delete' ? 'Delete work order?' : 'Discard changes?'} text={confirm === 'delete' ? 'This work order approval will be deleted. The material records are kept.' : 'What you entered for this work order will be lost.'} onClose={() => setConfirm(null)} footer={(
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setConfirm(null)} className="h-10 rounded-lg px-4 text-sm font-semibold text-slate-600">Cancel</button>
            <button type="button" onClick={() => { if (confirm === 'discard') onClose(); else void onDelete?.().then((ok) => { if (ok) onClose(); }); }} className="h-10 rounded-lg bg-rose-700 px-4 text-sm font-semibold text-white">{confirm === 'delete' ? 'Delete' : 'Discard'}</button>
          </div>
        )}><span /></Modal>
      ) : null}
    </Modal>
  );
}

function validate(order: Draft) {
  const errors: Record<string, string> = {};
  if (!order.workOrderDate) errors.workOrderDate = 'Enter the work order date.';
  order.lines.forEach((line, index) => {
    const key = (field: string) => `${index}.${field}`;
    if (!line.jobNumber.trim()) errors[key('jobNumber')] = 'Enter the job number.';
    if (!line.client.trim()) errors[key('client')] = 'Enter the client.';
    if (!line.jobDescription.trim()) errors[key('jobDescription')] = 'Describe the job.';
    if (!line.quantity.trim()) errors[key('quantity')] = 'Enter the quantity.';
    if (!isAmount(line.amountNaira)) errors[key('amountNaira')] = 'Enter an amount, e.g. 798,187.50.';
    if (!isAmount(line.amountUsd)) errors[key('amountUsd')] = 'Enter an amount, e.g. 1,250.00.';
    if (line.startDate && line.finishDate && line.finishDate < line.startDate) errors[key('finishDate')] = 'Finish date must be on or after the start date.';
  });
  if (!order.preparedBy.trim()) errors.preparedBy = 'Enter who prepared the work order.';
  return errors;
}

function WorkOrderDocument({ order, sheetRef }: { order: Draft; sheetRef: RefObject<HTMLDivElement | null> }) {
  const rows = order.lines.length >= 2 ? order.lines : [...order.lines, blankLine()];
  const cell = 'border border-black px-1.5 py-2';
  return (
    <div ref={sheetRef} className="work-order-sheet mx-auto flex min-h-[760px] w-full max-w-[1123px] flex-col bg-white p-8 font-[Arial,Helvetica,sans-serif] text-[11px] leading-snug text-black">
      <div className="grid grid-cols-[35%_1fr] border-2 border-black">
        <div className="flex items-center border-r-2 border-black px-6 py-1.5"><img src="/brand/dorman-long-logo.png" alt="Dorman Long Engineering Limited" className="h-10 w-auto" /></div>
        <h2 className="flex items-center justify-center text-[17px] font-bold">WORK ORDER APPROVAL</h2>
      </div>
      <p className="mt-4 pr-16 text-right text-[12px] font-bold">DATE: {longDate(order.workOrderDate)}</p>
      <table className="mt-2 w-full table-fixed border-collapse border-2 border-black text-center">
        <thead className="font-bold">
          <tr>
            <th rowSpan={2} className={cell}>S/N</th><th rowSpan={2} className={cell}>P.O NUMBER</th><th rowSpan={2} className={cell}>JOB NUMBER</th><th rowSpan={2} className={cell}>CLIENTS</th><th rowSpan={2} className={cell}>JOB DESCRIPTION</th><th rowSpan={2} className={cell}>QUANTITY</th><th colSpan={2} className={cell}>AMOUNT</th><th rowSpan={2} className={cell}>START DATE</th><th rowSpan={2} className={cell}>FINISH DATE</th><th rowSpan={2} className={cell}>REMARK</th>
          </tr>
          <tr><th className={cell}>(N)</th><th className={cell}>($)</th></tr>
        </thead>
        <tbody className="text-[10.5px] font-bold">
          {rows.map((line, index) => {
            const filled = index < order.lines.length;
            return (
              <tr key={index} className="h-14">
                <td className={cell}>{filled ? index + 1 : ''}</td>
                <td className={cell}>{line.poNumber}</td>
                <td className={cell}>{line.jobNumber}</td>
                <td className={cell}>{line.client}</td>
                <td className={`${cell} whitespace-pre-wrap text-left`}>{line.jobDescription}</td>
                <td className={cell}>{line.quantity}</td>
                <td className={`${cell} text-right`}>{money(line.amountNaira)}</td>
                <td className={`${cell} text-right`}>{money(line.amountUsd)}</td>
                <td className={cell}>{formDate(line.startDate)}</td>
                <td className={cell}>{formDate(line.finishDate)}</td>
                <td className={`${cell} whitespace-pre-wrap`}>{line.remark}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="mt-14 grid grid-cols-2 gap-10 px-10">
        <Approval label="PREPARED BY:" name={order.preparedBy} designation={order.preparedByDesignation} date={order.preparedByDate} />
        <Approval label="APPROVED BY:" name={order.approvedBy} designation={order.approvedByDesignation} date={order.approvedByDate} />
      </div>
      <div className="mt-10 flex gap-3 text-[8.5px] font-bold leading-[1.9]"><span>CC:</span><ul>{WORK_ORDER_CC.map((role) => <li key={role}>{role}</li>)}</ul></div>
      <div className="mt-auto grid grid-cols-3 pt-8 text-[8.5px]"><span>{WORK_ORDER_REF.docNo}</span><span className="text-center">Revision {WORK_ORDER_REF.revision}</span><span className="text-right">Issue Date: {WORK_ORDER_REF.issueDate}</span></div>
    </div>
  );
}

function Approval({ label, name, designation, date }: { label: string; name: string; designation: string; date: string }) {
  return (
    <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 text-[12px]">
      <span className="font-bold">{label}</span>
      <span className="mb-1 w-44 self-end border-b border-dotted border-black" />
      <span />
      <span className="mt-1 font-bold">{name || '\u00a0'}</span>
      <span />
      <span className="font-bold">{designation || '\u00a0'}</span>
      <span />
      <span className="font-bold">DATE: <span className="text-[#0b2a6b]">{longDate(date)}</span></span>
    </div>
  );
}

function printOrder(element: HTMLElement) {
  const frame = document.createElement('iframe');
  Object.assign(frame.style, { position: 'fixed', right: '0', bottom: '0', width: '0', height: '0', border: '0' });
  document.body.appendChild(frame);
  const doc = frame.contentDocument;
  if (!doc || !frame.contentWindow) return;
  doc.open();
  doc.write(`<!doctype html><html><head><base href="${location.origin}/"><title>Work Order Approval</title><style>@page{size:A4 landscape;margin:8mm}body{margin:0;font-family:Arial,sans-serif}.work-order-sheet{max-width:none!important}</style></head><body>${element.outerHTML}</body></html>`);
  doc.close();
  setTimeout(() => { frame.contentWindow?.print(); setTimeout(() => frame.remove(), 1000); }, 300);
}

function Field({ label, value, onChange, type = 'text', required, error, hint, placeholder, className = '', list }: { label: string; value: string; onChange: (value: string) => void; type?: string; required?: boolean; error?: string; hint?: string; placeholder?: string; className?: string; list?: string }) {
  return (
    <label className={`block ${className}`}>
      <span className={labelClass}>{label}{required ? ' *' : ''}</span>
      <input type={type} list={list} value={value} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} className={inputClass} />
      {error ? <span className="mt-1 block text-xs font-medium text-rose-700">{error}</span> : hint ? <span className="mt-1 block text-xs text-slate-500">{hint}</span> : null}
    </label>
  );
}

function Modal({ title, text, wide, onClose, children, footer }: { title: string; text?: string; wide?: boolean; onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = previous; };
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[70] flex items-end justify-center p-3 sm:items-center sm:p-6">
      <button type="button" className="absolute inset-0 bg-slate-950/50" aria-label="Close dialog" onClick={onClose} />
      <div role="dialog" aria-modal="true" className={`relative flex max-h-[92vh] w-full flex-col overflow-hidden rounded-2xl bg-white shadow-2xl ${wide ? 'max-w-6xl' : 'max-w-3xl'}`}>
        <div className="flex items-start justify-between gap-4 border-b border-slate-100 px-6 py-5">
          <div><h2 className="text-lg font-semibold text-slate-950">{title}</h2>{text ? <p className="mt-1 text-sm text-slate-600">{text}</p> : null}</div>
          <button type="button" onClick={onClose} className="rounded-lg px-2 py-1 text-sm font-semibold text-slate-500 hover:bg-slate-100">Close</button>
        </div>
        <div className="overflow-y-auto px-6 py-5">{children}</div>
        {footer ? <div className="border-t border-slate-100 px-6 py-4">{footer}</div> : null}
      </div>
    </div>
  );
}
