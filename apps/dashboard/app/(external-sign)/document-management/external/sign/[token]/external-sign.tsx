'use client';

import { Check, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { SignAndApproveDialog } from '@/app/(document-management)/document-management/components/DecisionDialogs';
import { Button, TextArea } from '@/app/(document-management)/document-management/components/ui';
import { fmtDate } from '@/app/(document-management)/document-management/lib/meta';
import { stampImage } from '@/app/(document-management)/document-management/lib/pdf';
import type { SignatureInput } from '@/app/(document-management)/document-management/lib/store';
import type { ApprovalStep, DcDocument, DocVersion, Placement } from '@/app/(document-management)/document-management/lib/types';

type Brief = {
  ref: string;
  title: string;
  signerName: string;
  requireSignature: boolean;
  placement: Placement | null;
  expiresAt: string;
  fileName: string;
  canPreview: boolean;
};

const readError = async (res: Response) => {
  const body = await res.json().catch(() => null);
  return body?.error || 'The request could not be completed.';
};

async function loadExternalFile(token: string, code: string) {
  const res = await fetch(`/api/document-management/external/file/${encodeURIComponent(token)}`, {
    cache: 'no-store',
    headers: { 'x-external-code': code },
  });
  if (!res.ok) throw new Error(await readError(res));
  return res.blob();
}

function signingModel(brief: Brief): { doc: DcDocument; step: ApprovalStep } {
  const version: DocVersion = {
    id: 'working',
    number: 1,
    kind: 'converted',
    fileName: brief.fileName || 'document.pdf',
    mimeType: 'application/pdf',
    size: 0,
    createdAt: new Date().toISOString(),
    createdBy: 'external',
    round: 1,
  };
  const step: ApprovalStep = {
    id: 'step',
    stage: 1,
    approverId: '',
    requireSignature: brief.requireSignature,
    placement: brief.placement ?? undefined,
    decision: 'pending',
  };
  const doc: DcDocument = {
    id: 'external',
    ref: brief.ref,
    title: brief.title,
    description: '',
    category: '',
    department: '',
    ownerId: '',
    status: 'in_review',
    versions: [version],
    sourceVersionId: version.id,
    workflow: { type: 'sequential', round: 1, steps: [step] },
    createdAt: version.createdAt,
    updatedAt: version.createdAt,
  };
  return { doc, step };
}

export function ExternalSign({ token }: { token: string }) {
  const [code, setCode] = useState('');
  const [brief, setBrief] = useState<Brief | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [signing, setSigning] = useState(false);
  const [decline, setDecline] = useState<'reject' | 'changes' | null>(null);
  const [comment, setComment] = useState('');
  const [done, setDone] = useState('');

  const open = async () => {
    setError('');
    setBusy(true);
    try {
      const res = await fetch('/api/document-management/external', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, code, action: 'open' }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error || 'The link could not be opened.');
      setBrief(body.data as Brief);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The link could not be opened.');
    } finally {
      setBusy(false);
    }
  };

  const respond = async (action: 'approve' | 'reject' | 'changes', note: string) => {
    setError('');
    setBusy(true);
    try {
      const res = await fetch('/api/document-management/external', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, code, action, comment: note }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error || 'The response could not be recorded.');
      setDone(action === 'reject' ? 'The document has been rejected. The sender has been notified.' : action === 'changes' ? 'Your comments have been sent back to the sender.' : 'Your approval has been recorded. Thank you.');
      setDecline(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The response could not be recorded.');
    } finally {
      setBusy(false);
    }
  };

  const sign = async (note: string, signature: SignatureInput) => {
    setError('');
    const blob = await loadExternalFile(token, code);
    const signed = await stampImage(blob, signature.placement, signature.block);
    const form = new FormData();
    form.set('token', token);
    form.set('code', code);
    form.set('comment', note);
    form.set('method', signature.method);
    form.set('file', signed, 'signed.pdf');
    const res = await fetch('/api/document-management/external/sign', { method: 'POST', body: form });
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new Error(body?.error || 'The signature could not be recorded.');
    setDone(body?.outcome === 'completed' ? 'Your signature has been recorded and the document is complete. Thank you.' : 'Your signature has been recorded. Thank you.');
  };

  const model = brief ? signingModel(brief) : null;

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-3xl flex-col px-4 py-10">
      <header className="mb-8">
        <p className="text-sm font-semibold text-blue-700">DLE Connect</p>
        <h1 className="mt-1 text-2xl font-semibold text-slate-950">Document signing</h1>
        <p className="mt-2 text-sm text-slate-600">This page is only for the person named in the email. A DLE Connect account is not required.</p>
      </header>

      {done ? (
        <section className="rounded-2xl border border-emerald-200 bg-emerald-50 p-6 text-emerald-950">
          <p className="flex items-start gap-2 text-sm leading-6">
            <Check className="mt-0.5 h-4 w-4 shrink-0" />
            {done}
          </p>
        </section>
      ) : !brief ? (
        <form
          className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"
          onSubmit={(event) => {
            event.preventDefault();
            void open();
          }}
        >
          <label className="block text-sm font-medium text-slate-800" htmlFor="access-code">Access code</label>
          <p className="mt-1 text-sm text-slate-500">Enter the 6-digit code from the email.</p>
          <input
            id="access-code"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
            className="mt-4 w-full rounded-lg border border-slate-300 px-3 py-2 text-lg tracking-[0.3em] text-slate-950 outline-none focus:border-blue-500 focus:ring-4 focus:ring-blue-50"
          />
          {error ? <p className="mt-3 text-sm text-red-600">{error}</p> : null}
          <Button className="mt-5" type="submit" loading={busy} disabled={code.length !== 6}>
            Continue
          </Button>
        </form>
      ) : (
        <section className="space-y-5 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <div>
            <p className="text-sm text-slate-500">{brief.ref}</p>
            <h2 className="mt-1 text-xl font-semibold text-slate-950">{brief.title}</h2>
            <p className="mt-2 text-sm text-slate-600">
              Signing as <strong>{brief.signerName}</strong>
              {brief.expiresAt ? ` · link expires ${fmtDate(brief.expiresAt)}` : ''}
            </p>
          </div>
          <p className="flex gap-2 rounded-xl bg-slate-50 p-3 text-sm text-slate-600">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
            {brief.requireSignature
              ? 'Your signature is placed where the sender marked the document. The signed PDF is kept with the approval record.'
              : 'You can approve this document, reject it, or send it back with comments.'}
          </p>
          {!brief.canPreview && brief.requireSignature ? <p className="text-sm text-red-600">This document has no PDF to sign. Ask the sender to send it again.</p> : null}
          {error ? <p className="text-sm text-red-600">{error}</p> : null}
          {decline ? (
            <form
              className="space-y-3"
              onSubmit={(event) => {
                event.preventDefault();
                void respond(decline, comment);
              }}
            >
              <TextArea label={decline === 'reject' ? 'Reason for rejection' : 'What needs to change'} value={comment} onChange={setComment} rows={4} />
              <div className="flex flex-wrap gap-2">
                <Button type="submit" variant={decline === 'reject' ? 'danger' : 'primary'} loading={busy} disabled={!comment.trim()}>
                  {decline === 'reject' ? 'Reject' : 'Send comments'}
                </Button>
                <Button type="button" variant="secondary" onClick={() => setDecline(null)} disabled={busy}>
                  Back
                </Button>
              </div>
            </form>
          ) : (
            <div className="flex flex-wrap gap-2">
              {brief.requireSignature ? (
                <Button onClick={() => setSigning(true)} disabled={!brief.canPreview || busy}>
                  Sign
                </Button>
              ) : (
                <Button onClick={() => void respond('approve', comment)} loading={busy}>
                  Approve
                </Button>
              )}
              <Button variant="secondary" onClick={() => setDecline('changes')} disabled={busy}>
                Request changes
              </Button>
              <Button variant="danger" onClick={() => setDecline('reject')} disabled={busy}>
                Reject
              </Button>
            </div>
          )}
        </section>
      )}

      {brief && model && signing ? (
        <SignAndApproveDialog
          doc={model.doc}
          step={model.step}
          signer={{ name: brief.signerName, designation: '' }}
          loadFile={() => loadExternalFile(token, code)}
          notify={(message) => setError(message)}
          onClose={() => setSigning(false)}
          onApprove={sign}
        />
      ) : null}
    </main>
  );
}
