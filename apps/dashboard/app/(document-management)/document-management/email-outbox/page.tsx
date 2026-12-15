"use client";

import { ExternalLink, Inbox, Mail, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Card, cx, EmptyState, inputClass, PageHeader, PageSkeleton } from '../components/ui';
import { fmtDateTime, timeAgo } from '../lib/meta';
import { useDocumentControl } from '../lib/store';

const DELIVERY: Record<string, string> = {
  sent: 'bg-emerald-50 text-emerald-700',
  failed: 'bg-red-50 text-red-700',
  queued: 'bg-amber-50 text-amber-700',
};

/**
 * Approval, reminder and decision emails. Each one is sent with the DLE Connect template and listed here with its delivery result.
 */
export default function EmailOutboxPage() {
  const { state } = useDocumentControl();
  const [q, setQ] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);

  const rows = useMemo(() => {
    const term = q.trim().toLowerCase();
    return (state?.emails ?? []).filter((e) => !term || [e.to, e.toName, e.subject, e.body].some((v) => v.toLowerCase().includes(term)));
  }, [state, q]);

  if (!state) return <PageSkeleton />;
  const open = rows.find((e) => e.id === openId) ?? rows[0];

  return (
    <div className="space-y-6">
      <PageHeader title="Email Outbox" description="Approval requests, reminders and decision emails recorded for delivery." breadcrumb={[{ label: 'Document Management', href: '/document-management/dashboard' }, { label: 'Email Outbox' }]} />

      <Card className="overflow-hidden">
        <div className="border-b border-slate-100 p-4">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search recipient, subject or message…" className={cx(inputClass, 'pl-10')} aria-label="Search emails" />
          </div>
        </div>
        {rows.length === 0 ? (
          <EmptyState icon={<Inbox className="h-6 w-6" />} title="No emails" />
        ) : (
          <div className="grid min-h-[480px] lg:grid-cols-[minmax(0,380px)_minmax(0,1fr)]">
            <ul className="max-h-[640px] divide-y divide-slate-100 overflow-y-auto border-b border-slate-100 lg:border-b-0 lg:border-r">
              {rows.map((e) => (
                <li key={e.id}>
                  <button type="button" onClick={() => setOpenId(e.id)} className={cx('w-full px-4 py-3 text-left hover:bg-slate-50', open?.id === e.id && 'bg-blue-50/60')}>
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="truncate text-sm font-semibold text-slate-900">{e.toName}</span>
                      <span className="shrink-0 text-xs text-slate-400">{timeAgo(e.at)}</span>
                    </div>
                    {e.delivery && <span className={`mt-1 inline-flex rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${DELIVERY[e.delivery] || DELIVERY.queued}`}>{e.delivery === 'failed' ? 'Not sent' : e.delivery}</span>}
                    <p className="truncate text-sm text-slate-700">{e.subject}</p>
                    <p className="truncate text-xs text-slate-500">{e.to}</p>
                  </button>
                </li>
              ))}
            </ul>
            {open && (
              <article className="min-w-0 p-5 sm:p-6" aria-label="Email">
                <h2 className="text-lg font-semibold text-slate-900">{open.subject}</h2>
                <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
                  <dt className="text-slate-500">To</dt>
                  <dd className="break-words text-slate-800">
                    {open.toName} &lt;{open.to}&gt;
                  </dd>
                  <dt className="text-slate-500">From</dt>
                  <dd className="text-slate-800">DLE Connect — Document Management</dd>
                  <dt className="text-slate-500">Sent</dt>
                  <dd className="text-slate-800">{fmtDateTime(open.at)}</dd>
                  <dt className="text-slate-500">Delivery</dt>
                  <dd className="text-slate-800">{open.delivery === 'sent' ? 'Sent' : open.delivery === 'failed' ? 'Not sent' : open.delivery === 'queued' ? 'Queued' : 'Recorded'}</dd>
                </dl>
                {open.delivery === 'failed' && open.deliveryError && <p className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{open.deliveryError}</p>}
                {open.statusBadge && <p className="mt-4 text-xs font-bold uppercase tracking-wide text-slate-500">{open.statusBadge}</p>}
                <div className="mt-3 whitespace-pre-wrap rounded-xl border border-slate-200 bg-slate-50/60 p-4 text-sm leading-relaxed text-slate-800">{open.intro || open.body}</div>
                {!!open.details?.length && (
                  <dl className="mt-4 divide-y divide-slate-100 rounded-xl border border-slate-200">
                    {open.details.map((row) => (
                      <div key={row.label} className="grid grid-cols-[140px_minmax(0,1fr)] gap-3 px-4 py-2 text-sm">
                        <dt className="font-semibold text-slate-500">{row.label}</dt>
                        <dd className="text-slate-800">{row.value}</dd>
                      </div>
                    ))}
                  </dl>
                )}
                {open.note && <p className="mt-3 text-sm text-amber-800">{open.note}</p>}
                {open.attachmentVersionId && <p className="mt-2 text-sm font-medium text-slate-700">The final document was attached to this email.</p>}
                {open.link && (
                  <a href={open.link} target="_blank" rel="noopener noreferrer" className="mt-4 inline-flex items-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-blue-700">
                    <Mail className="h-4 w-4" />
                    {open.link.includes('/external/sign/') ? 'Open approval link' : 'Open document'}
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
                {open.link && <p className="mt-2 break-all text-xs text-slate-400">{open.link}</p>}
              </article>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}
