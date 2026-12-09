"use client";

import { Info, Lock, Save, Send } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { checkUpload, DetailsFields, FileDrop, routeFor, validateDetails, type UploadCheck } from '../components/DocumentForm';
import { PlacementEditor } from '../components/Placement';
import { emptyRoute, RouteEditor } from '../components/RouteEditor';
import { Button, Card, EmptyState, PageHeader, PageSkeleton } from '../components/ui';
import { isPdfName, MAX_FILE_MB } from '../lib/meta';
import { useDocumentControl, type DetailsInput, type RouteInput } from '../lib/store';
import { canUpload, routeProblem } from '../lib/workflow';

const titleFromFile = (name: string) =>
  name
    .replace(/\.[^.]+$/, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

export default function UploadPage() {
  const { state, user, createDocument, toast } = useDocumentControl();
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [check, setCheck] = useState<UploadCheck | null>(null);
  /** The title last filled in from a file name, replaced when another file is chosen. */
  const [autoTitle, setAutoTitle] = useState('');
  const [checking, setChecking] = useState(false);
  const [details, setDetails] = useState<DetailsInput>({ title: '', description: '', category: '', department: '' });
  const [route, setRoute] = useState<RouteInput>(emptyRoute);
  const [tried, setTried] = useState<'draft' | 'submit' | null>(null);
  const [busy, setBusy] = useState<'draft' | 'submit' | null>(null);

  if (!state) return <PageSkeleton />;

  const header = <PageHeader title="Upload Document" description="Add a document to the repository and send it for approval." breadcrumb={[{ label: 'Document Management', href: '/document-management/dashboard' }, { label: 'Upload Document' }]} />;
  if (!canUpload(user))
    return (
      <div className="space-y-6">
        {header}
        <Card>
          <EmptyState icon={<Lock className="h-6 w-6" />} title="You cannot upload documents" description={`${user.name}'s role does not include uploading documents.`} />
        </Card>
      </div>
    );

  const department = details.department || user.department;
  const fileProblem = check?.problem ?? null;
  /** The PDF that is previewed and signed: the file itself, or its conversion. */
  const signPdf: Blob | null = file && !checking && !fileProblem ? (isPdfName(file.name) ? file : (check?.converted ?? null)) : null;
  // Until the file is checked, assume it can be signed so the route editor does not flicker.
  const pdf = !file || checking || !!signPdf;
  const detailErrors = tried ? validateDetails({ ...details, department }) : {};
  const routeIsBlank = route.steps.every((s) => !s.approverId && !s.external);
  const showPositions = !!signPdf && route.steps.some((s) => s.requireSignature);
  const routeError = tried === 'submit' || (tried === 'draft' && !routeIsBlank) ? routeProblem(route.steps, user.id) : null;
  const fileError = tried && !file ? 'Choose a file to upload.' : fileProblem;

  const pick = async (f: File | null) => {
    setFile(f);
    setCheck(null);
    // Positions belong to the previous file's pages.
    setRoute((r) => ({ ...r, steps: r.steps.map((s) => ({ ...s, placement: undefined })) }));
    if (!f) return;
    // Fill the title from the file name unless the user has typed their own.
    if (!details.title.trim() || details.title === autoTitle) {
      setDetails((d) => ({ ...d, title: titleFromFile(f.name) }));
      setAutoTitle(titleFromFile(f.name));
    }
    setChecking(true);
    setCheck(await checkUpload(f));
    setChecking(false);
  };

  const save = async (mode: 'draft' | 'submit') => {
    setTried(mode);
    const d = { ...details, department, title: details.title.trim(), description: details.description.trim() };
    const routeNeeded = mode === 'submit' || !routeIsBlank;
    if (!file || fileProblem || checking || Object.keys(validateDetails(d)).length || (routeNeeded && routeProblem(route.steps, user.id))) {
      toast('Please correct the highlighted fields.', 'error');
      return;
    }
    setBusy(mode);
    try {
      const doc = await createDocument(d, file, routeNeeded ? routeFor(route, !!signPdf) : null, mode === 'submit', isPdfName(file.name) ? null : check?.converted);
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
            <h2 className="font-semibold text-slate-900">1. File</h2>
            <FileDrop file={file} onFile={(f) => void pick(f)} checking={checking} error={fileError} note={check?.note} />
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
                <p className="mt-0.5 text-sm text-slate-500">Set where each approver signs. They sign at exactly this spot.</p>
              </div>
              <PlacementEditor blob={signPdf} route={route} onChange={setRoute} />
            </Card>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="secondary" icon={<Save className="h-4 w-4" />} onClick={() => void save('draft')} loading={busy === 'draft'} disabled={!!busy}>
              Save as draft
            </Button>
            <Button icon={<Send className="h-4 w-4" />} onClick={() => void save('submit')} loading={busy === 'submit'} disabled={!!busy}>
              Submit for approval
            </Button>
          </div>
        </div>

        <Card className="h-fit space-y-3 p-5 text-sm text-slate-600">
          <h3 className="flex items-center gap-2 font-semibold text-slate-900">
            <Info className="h-4 w-4 text-blue-600" /> Before you upload
          </h3>
          <ul className="list-disc space-y-1.5 pl-5">
            <li>Accepted: PDF, DOC/DOCX, XLS/XLSX up to {MAX_FILE_MB} MB.</li>
            <li>PDF, Word (.docx) and Excel (.xlsx, .xls) files can be previewed and signed. Word and Excel files are converted to PDF for this; the original file is kept.</li>
            <li>Older Word .doc files are approved without a preview or signature — save them as .docx or PDF first.</li>
            <li>Password-protected PDFs are not accepted.</li>
            <li>Your original file is kept unchanged; signatures are applied to separate signed versions.</li>
            <li>You set where each approver signs.</li>
            <li>Approvers are notified in the app and by email when it is their turn.</li>
            <li>People outside the company can approve: choose “External person” and enter their email. They get a private link and access code.</li>
          </ul>
        </Card>
      </div>
    </div>
  );
}
