'use client';

import { useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import type { BackupOffsiteBatch, BackupOffsiteConfirmation } from '@/lib/backup-disaster-recovery-types';

type PreviewPayload = {
  authenticated: boolean;
  authorized: boolean;
  requiresLogin: boolean;
  batch: BackupOffsiteBatch | null;
  records: BackupOffsiteConfirmation[];
  record: BackupOffsiteConfirmation | null;
};

type ApiResponse<T> = { status: 'success' | 'error'; data?: T; error?: string };

const formatTime = (value?: string) => (value ? new Date(value).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : 'Not recorded');

export default function BackupOffsiteConfirmClient() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const token = searchParams.get('token') || '';
  const [preview, setPreview] = useState<PreviewPayload | null>(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [posting, setPosting] = useState(false);

  useEffect(() => {
    if (!token) {
      setError('Confirmation token is missing from this link.');
      setLoading(false);
      return;
    }
    void (async () => {
      setLoading(true);
      setError('');
      try {
        const res = await fetch(`/api/admin/backup-offsite-confirm?token=${encodeURIComponent(token)}`, { cache: 'no-store' });
        const json = (await res.json()) as ApiResponse<PreviewPayload>;
        if (!res.ok || json.status !== 'success' || !json.data) throw new Error(json.error || 'Unable to load backup confirmation.');
        setPreview(json.data);
        if (json.data.requiresLogin) {
          const next = `/administration/backup-offsite-confirm?token=${encodeURIComponent(token)}`;
          router.replace(`/login?next=${encodeURIComponent(next)}`);
        }
      } catch (event) {
        setError(event instanceof Error ? event.message : 'Unable to load backup confirmation.');
      } finally {
        setLoading(false);
      }
    })();
  }, [token, router]);

  const confirm = async (takenOffServer: boolean) => {
    if (!token) return;
    setPosting(true);
    setError('');
    try {
      const res = await fetch('/api/admin/backup-offsite-confirm', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token, takenOffServer, note }),
      });
      const json = (await res.json()) as ApiResponse<{ batch: BackupOffsiteBatch | null; records: BackupOffsiteConfirmation[] }>;
      if (!res.ok || json.status !== 'success' || !json.data) throw new Error(json.error || 'Unable to save backup confirmation.');
      setPreview((current) => current ? {
        ...current,
        batch: json.data!.batch,
        records: json.data!.records,
        record: json.data!.records[0] || current.record,
      } : current);
      if (takenOffServer) {
        router.push('/administration/backup-disaster-recovery');
      }
    } catch (event) {
      setError(event instanceof Error ? event.message : 'Unable to save backup confirmation.');
    } finally {
      setPosting(false);
    }
  };

  const batch = preview?.batch || null;
  const record = preview?.record || preview?.records[0] || null;
  const zipPath = batch?.combinedZipPath || record?.zipPath || '';
  const completedAt = batch?.completedAt || record?.completedAt;
  const oneDrive = batch?.oneDriveDetail || batch?.oneDrivePath || record?.oneDriveDetail || record?.oneDriveStatus || '';
  const decidedValue = batch ? batch.takenOffServer : record?.takenOffServer;
  const decided = decidedValue !== null && decidedValue !== undefined;
  const confirmedBy = batch?.confirmedBy || record?.confirmedBy;
  const confirmedAt = batch?.confirmedAt || record?.confirmedAt;
  const ready = Boolean(zipPath);

  return (
    <main className="min-h-screen bg-slate-50 px-4 py-8">
      <div className="mx-auto max-w-2xl rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <p className="text-xs font-black uppercase tracking-wide text-blue-700">Backup & Disaster Recovery</p>
        <h1 className="mt-2 text-2xl font-black text-slate-950">Confirm backup off-server status</h1>
        <p className="mt-2 text-sm font-semibold text-slate-600">
          Record whether this combined database and application backup zip has been taken off the DLE Connect server.
        </p>

        {loading ? <p className="mt-6 text-sm font-bold text-slate-500">Loading confirmation details...</p> : null}
        {error ? <p className="mt-6 rounded-lg border border-red-200 bg-red-50 p-3 text-sm font-bold text-red-700">{error}</p> : null}

        {ready ? (
          <div className="mt-6 space-y-4">
            {batch ? (
              <p className="text-sm font-black text-slate-900">{batch.label}</p>
            ) : null}
            <dl className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm">
              <div>
                <dt className="text-xs font-black uppercase text-slate-500">Backup type</dt>
                <dd className="font-bold text-slate-900">Combined database and application backup</dd>
              </div>
              <div>
                <dt className="text-xs font-black uppercase text-slate-500">Completed</dt>
                <dd className="font-bold text-slate-900">{formatTime(completedAt)}</dd>
              </div>
              <div>
                <dt className="text-xs font-black uppercase text-slate-500">Zip file</dt>
                <dd className="break-all font-bold text-slate-900">{zipPath}</dd>
              </div>
              <div>
                <dt className="text-xs font-black uppercase text-slate-500">OneDrive</dt>
                <dd className="break-all font-bold text-slate-900">{oneDrive}</dd>
              </div>
            </dl>

            {preview && !preview.authorized ? (
              <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm font-bold text-amber-800">
                Sign in as P0146 to confirm this backup.
              </p>
            ) : null}

            {decided ? (
              <p className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm font-bold text-emerald-800">
                {decidedValue
                  ? `Confirmed taken off the server by ${confirmedBy || 'P0146'} on ${formatTime(confirmedAt)}.`
                  : `Confirmed still on the server by ${confirmedBy || 'P0146'} on ${formatTime(confirmedAt)}. Reminders will continue until it is taken off the server.`}
              </p>
            ) : null}

            {preview?.authorized && !decidedValue ? (
              <>
                <label className="block">
                  <span className="text-xs font-black uppercase text-slate-500">Note</span>
                  <textarea
                    value={note}
                    onChange={(event) => setNote(event.target.value)}
                    className="mt-2 min-h-24 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-900 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                    placeholder="Optional note, for example USB copied or OneDrive checked"
                  />
                </label>
                <div className="flex flex-wrap gap-3">
                  <button
                    disabled={posting}
                    onClick={() => void confirm(true)}
                    className="inline-flex h-11 items-center rounded-lg bg-emerald-600 px-4 text-sm font-black text-white disabled:opacity-60"
                  >
                    Yes, taken off the server
                  </button>
                  <button
                    disabled={posting}
                    onClick={() => void confirm(false)}
                    className="inline-flex h-11 items-center rounded-lg bg-amber-500 px-4 text-sm font-black text-white disabled:opacity-60"
                  >
                    No, still on the server
                  </button>
                </div>
              </>
            ) : null}
          </div>
        ) : null}
      </div>
    </main>
  );
}
