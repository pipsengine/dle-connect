"use client";

import { Info, Lock, Save, Send } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { DetailsFields, PacketPicker, routeFor, usePacketUpload, validateDetails } from '../components/DocumentForm';
import { PlacementEditor } from '../components/Placement';
import { emptyRoute, RouteEditor } from '../components/RouteEditor';
import { Button, Card, EmptyState, PageHeader, PageSkeleton } from '../components/ui';
import { MAX_FILE_MB } from '../lib/meta';
import { useDocumentControl, type DetailsInput, type RouteInput } from '../lib/store';
import { canUpload, routeProblem } from '../lib/workflow';

const titleFromFile = (name: string) =>
  name
    .replace(/\.[^.]+$/, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export default function UploadPage() {
  const { state, user, access, createDocument, toast } = useDocumentControl();
  const router = useRouter();
  const packet = usePacketUpload();
  /** The title last filled in from a file name, replaced when the first file changes. */
  const [autoTitle, setAutoTitle] = useState('');
  const [details, setDetails] = useState<DetailsInput>({ title: '', description: '', category: '', department: '' });
  const [route, setRoute] = useState<RouteInput>(emptyRoute);
  const [tried, setTried] = useState<'draft' | 'submit' | null>(null);
  const [busy, setBusy] = useState<'draft' | 'submit' | null>(null);
  const orderRef = useRef('');

  const firstName = packet.items[0]?.file.name ?? '';
  useEffect(() => {
    if (!firstName) return;
    const next = titleFromFile(firstName);
    setDetails((d) => (!d.title.trim() || d.title === autoTitle ? { ...d, title: next } : d));
    setAutoTitle(next);
  }, [firstName, autoTitle]);

  useEffect(() => {
    if (orderRef.current && orderRef.current !== packet.orderKey) {
      setRoute((r) => ({ ...r, steps: r.steps.map((s) => ({ ...s, placement: undefined })) }));
    }
    orderRef.current = packet.orderKey;
  }, [packet.orderKey]);

  if (!state) return <PageSkeleton />;

  const header = <PageHeader title="Upload Document" description="Add one or more files. Several files are combined into a single PDF and sent for approval." breadcrumb={[{ label: 'Document Management', href: '/document-management/dashboard' }, { label: 'Upload Document' }]} />;
  if (!canUpload(user) || (access && !access.upload))
    return (
      <div className="space-y-6">
        {header}
        <Card>
          <EmptyState icon={<Lock className="h-6 w-6" />} title="You cannot upload documents" description={`${user.name}'s role does not include uploading documents.`} />
        </Card>
      </div>
    );

  const department = details.department || user.department;
  const signPdf = packet.signPdf;
  // Until the files are checked, assume they can be signed so the route editor does not flicker.
  const pdf = packet.items.length === 0 || packet.busy || !!signPdf;
  const detailErrors = tried ? validateDetails({ ...details, department }) : {};
  const routeIsBlank = route.steps.every((s) => !s.approverId && !s.external);
  const showPositions = !!signPdf && route.steps.some((s) => s.requireSignature);
  const routeError = tried === 'submit' || (tried === 'draft' && !routeIsBlank) ? routeProblem(route.steps, user.id) : null;
  const fileError = tried && packet.items.length === 0 ? 'Choose at least one file.' : null;

  const save = async (mode: 'draft' | 'submit') => {
    setTried(mode);
    const d = { ...details, department, title: details.title.trim(), description: details.description.trim() };
    const upload = packet.toUpload(d.title);
    const routeNeeded = mode === 'submit' || !routeIsBlank;
    if (!upload || Object.keys(validateDetails(d)).length || (routeNeeded && routeProblem(route.steps, user.id))) {
      toast('Please correct the highlighted fields.', 'error');
      return;
    }
    setBusy(mode);
    try {
      const doc = await createDocument(d, upload, routeNeeded ? routeFor(route, !!signPdf) : null, mode === 'submit');
      toast(mode === 'submit' ? `${doc.ref} submitted for approval.` : `${doc.ref} saved as a draft.`);
      router.push(`/document-management/documents/${doc.id}`);
    } catch {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-6">
      {header}
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_320px]">
        <div className="space-y-6">
          <Card className="space-y-4 p-5 sm:p-6">
            <h2 className="font-semibold text-slate-900">1. Files</h2>
            <PacketPicker
              packet={packet}
              error={fileError}
              preview={!showPositions}
              onRotated={() => setRoute((r) => ({ ...r, steps: r.steps.map((s) => ({ ...s, placement: undefined })) }))}
            />
          </Card>
          <Card className="space-y-4 p-5 sm:p-6">
            <h2 className="font-semibold text-slate-900">2. Details</h2>
            <DetailsFields value={{ ...details, department }} onChange={setDetails} errors={detailErrors} />
          </Card>
          <Card className="space-y-4 p-5 sm:p-6">
            <div>
              <h2 className="font-semibold text-slate-900">3. Approval route</h2>
              <p className="mt-0.5 text-sm text-slate-500">Required to submit. A draft can be saved without one.</p>
            </div>
            <RouteEditor value={route} onChange={setRoute} ownerId={user.id} pdf={pdf} error={routeError} />
          </Card>
          {showPositions && (
            <Card className="space-y-4 p-5 sm:p-6">
              <div>
                <h2 className="font-semibold text-slate-900">4. Signature positions</h2>
                <p className="mt-0.5 text-sm text-slate-500">{packet.items.length > 1 ? 'Set where each approver signs on the combined PDF. They sign at exactly this spot.' : 'Set where each approver signs. They sign at exactly this spot.'}</p>
              </div>
              <PlacementEditor
                blob={signPdf}
                route={route}
                onChange={setRoute}
                onRotate={async (page, delta, allPages) => {
                  await packet.rotateSignPdf(page, delta, allPages);
                  setRoute((r) => ({ ...r, steps: r.steps.map((s) => ({ ...s, placement: undefined })) }));
                }}
              />
            </Card>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="secondary" icon={<Save className="h-4 w-4" />} onClick={() => void save('draft')} loading={busy === 'draft'} disabled={!!busy || packet.busy}>
              Save as draft
            </Button>
            <Button icon={<Send className="h-4 w-4" />} onClick={() => void save('submit')} loading={busy === 'submit'} disabled={!!busy || packet.busy}>
              Submit for approval
            </Button>
          </div>
        </div>

        <Card className="h-fit space-y-3 p-5 text-sm text-slate-600">
          <h3 className="flex items-center gap-2 font-semibold text-slate-900">
            <Info className="h-4 w-4 text-blue-600" /> Before you upload
          </h3>
          <ul className="list-disc space-y-1.5 pl-5">
            <li>Accepted: PDF, DOC/DOCX, XLS/XLSX. Each file can be up to {MAX_FILE_MB} MB, and the combined PDF must stay within that size too.</li>
            <li>You can choose several files. They are joined, in the order you set, into one PDF. That PDF is what reviewers open, sign, and receive when approval is complete. Each original file is kept.</li>
            <li>PDF, Word (.docx) and Excel (.xlsx, .xls) files can be previewed and signed. Word and Excel files are converted to PDF first.</li>
            <li>Older Word .doc files and password-protected PDFs cannot be included with other files. A single .doc file can still be submitted, and it is approved without a signature.</li>
            <li>You set where each approver signs, on the combined PDF.</li>
            <li>Approvers are notified in the app and by email when it is their turn.</li>
            <li>People outside the company can approve: choose “External person” and enter their email. They get a private link and access code.</li>
          </ul>
        </Card>
      </div>
    </div>
  );
}
