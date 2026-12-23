"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { deleteFiles, getFile, putFile, saveBlob } from './files';
import type { DocumentAccess } from '@/lib/auth/document-portal-access';
import { EXTERNAL_LINK_DAYS, combinedFileName, externalActor, externalId, fmtDate, isExternalId, isPdfName, setDirectory, userById, userName } from './meta';
import { rotatePdf, stampImage } from './pdf';
import type { ApprovalStep, AuditEvent, DcDocument, DcNotification, DcState, DcUser, DocVersion, OutboxEmail, Placement, SignMethod, UserSignature, WorkflowType } from './types';
import { convertedFileName } from './convert';
import { PACKET_PART_NOTE, canEdit, canView, findByToken, isPdfDoc, linkProblem, outstandingSteps, pdfBase, pendingStepFor, routeProblem, sourceVersion, workingVersion } from './workflow';

/**
 * Document Management store. Workflow rules stay in the browser; every document, file, audit entry,
 * notification, signature and outbox email is read from and written to DLE_Enterprise.
 * Approval emails are stored in the outbox and delivered with the DLE Connect email template.
 */

export type Toast = { id: number; message: string; tone: 'success' | 'error' | 'info' };

export interface RouteStepInput {
  approverId: string;
  requireSignature: boolean;
  /** Set by the submitter: where this approver signs. */
  placement?: Placement;
  /** An approver outside the system, reached by email. */
  external?: { name: string; email: string };
}

export interface RouteInput {
  type: WorkflowType;
  steps: RouteStepInput[];
}

export interface DetailsInput {
  title: string;
  description: string;
  category: string;
  department: string;
}

export interface SignatureInput {
  /** The composed signature block (signature + name, designation, date) as a PNG data URL. */
  block: string;
  placement: Placement;
  method: SignMethod;
}

/** Who is acting on a step: a signed-in employee or an external approver using their link. */
interface Actor {
  /** Audit actor id: a user id, or "ext:Name <email>". */
  id: string;
  name: string;
}

interface Store {
  state: DcState | null;
  loadError: string;
  user: DcUser;
  /** Pages and actions granted in Access Control. Null until the workspace has loaded. */
  access: DocumentAccess | null;
  setUser: (id: string) => void;
  /** Documents within the current user's permitted scope. */
  visible: DcDocument[];

  toasts: Toast[];
  toast: (message: string, tone?: Toast['tone']) => void;
  dismissToast: (id: number) => void;

  /** One file is stored as today. Several files are stored individually and joined into one PDF, which becomes the file that is previewed and signed. */
  createDocument: (details: DetailsInput, packet: PacketUpload, route: RouteInput | null, submit: boolean) => Promise<DcDocument>;
  updateDocument: (id: string, details: DetailsInput, route: RouteInput | null) => void;
  submitDocument: (id: string) => string | null;
  withdrawDocument: (id: string) => void;
  deleteDraft: (id: string) => void;
  uploadRevision: (id: string, packet: PacketUpload, note: string) => Promise<void>;
  /** Saves a turned copy of the PDF that is previewed and signed. Signature positions are cleared. */
  rotateDocument: (id: string, page: number, delta: 90 | -90, allPages: boolean) => Promise<string>;

  approve: (id: string, comment: string, signature?: SignatureInput) => Promise<void>;
  reject: (id: string, comment: string) => void;
  requestChanges: (id: string, comment: string) => void;
  remind: (id: string) => Promise<string[]>;

  /** External approvers, identified by the token in their emailed link. */
  externalAccess: (token: string, code: string) => string | null;
  externalApprove: (token: string, comment: string, signature?: SignatureInput) => Promise<void>;
  externalDecline: (token: string, kind: 'reject' | 'changes', comment: string) => void;

  loadFile: (versionId: string) => Promise<Blob | undefined>;
  download: (doc: DcDocument, version: DocVersion, actorId?: string) => Promise<void>;
  logView: (id: string) => void;
  logAuditExport: (doc: DcDocument | null) => void;

  saveSignature: (dataUrl: string, method: UserSignature['method']) => Promise<void>;
  removeSignature: () => void;

  markRead: (notificationId: string) => void;
  markAllRead: () => void;
}

const Ctx = createContext<Store | null>(null);

const now = () => new Date().toISOString();
const uid = (p: string) => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
/** Unguessable link token. */
const token = () => Array.from(crypto.getRandomValues(new Uint8Array(18)), (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 28);
const accessCode = () => String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, '0');
const origin = () => (typeof window === 'undefined' ? '' : window.location.origin);
export const docLink = (docId: string) => `${origin()}/document-management/documents/${docId}`;
export const externalLink = (t: string) => `${origin()}/document-management/external/sign/${t}`;

function buildSteps(route: RouteInput): ApprovalStep[] {
  return route.steps.map((s, i) => ({
    id: uid('s'),
    stage: route.type === 'parallel' ? 1 : i + 1,
    approverId: s.external ? externalId(s.external.email) : s.approverId,
    external: s.external ? { name: s.external.name.trim(), email: s.external.email.trim().toLowerCase() } : undefined,
    placement: s.requireSignature ? s.placement : undefined,
    requireSignature: s.requireSignature,
    decision: 'pending',
  }));
}

/** A fresh round: decisions cleared and any external links invalidated. */
const resetSteps = (steps: ApprovalStep[]): ApprovalStep[] =>
  steps.map((s) => ({
    id: s.id,
    stage: s.stage,
    approverId: s.approverId,
    external: s.external ? { name: s.external.name, email: s.external.email } : undefined,
    placement: s.placement,
    requireSignature: s.requireSignature,
    decision: 'pending',
  }));

/** The route as the editor sees it (for editing an existing document). */
export const routeInputOf = (d: DcDocument): RouteInput | null =>
  d.workflow
    ? {
        type: d.workflow.type,
        steps: [...d.workflow.steps]
          .sort((a, b) => a.stage - b.stage)
          .map((s) => ({ approverId: s.external ? '' : s.approverId, requireSignature: s.requireSignature, placement: s.placement, external: s.external ? { name: s.external.name, email: s.external.email } : undefined })),
      }
    : null;

/** Files chosen together. `combined` is set only when more than one file is included. */
export interface PacketUpload {
  files: File[];
  /** A PDF for each file, in the same order. Null when that file has no PDF. */
  pdfs: (Blob | null)[];
  combined: Blob | null;
  /** Used as the combined PDF's file name. */
  title: string;
}

function packetVersions(packet: PacketUpload, startNumber: number, actorId: string, stamp: string, round: number, changeNote: string | undefined, kind: 'original' | 'revision') {
  const versions: DocVersion[] = [];
  const uploads: { id: string; blob: Blob; name: string }[] = [];
  let number = startNumber;
  const multiple = packet.files.length > 1 && !!packet.combined;
  for (let i = 0; i < packet.files.length; i++) {
    const file = packet.files[i];
    const version: DocVersion = {
      id: uid('v'),
      number: number++,
      kind,
      fileName: file.name,
      mimeType: file.type || 'application/octet-stream',
      size: file.size,
      createdAt: stamp,
      createdBy: actorId,
      round,
      note: multiple ? `${PACKET_PART_NOTE} (${i + 1} of ${packet.files.length}).` : changeNote,
    };
    versions.push(version);
    uploads.push({ id: version.id, blob: file, name: version.fileName });
    const pdf = packet.pdfs[i];
    if (!multiple && pdf && !isPdfName(file.name)) {
      const converted = convertedVersion(version, pdf, number++);
      versions.push(converted);
      uploads.push({ id: converted.id, blob: pdf, name: converted.fileName });
    }
  }
  let sourceId = versions[0]?.id ?? '';
  if (multiple && packet.combined) {
    const note = [changeNote, `Combined from ${packet.files.length} files.`].filter(Boolean).join(' ').slice(0, 500);
    const combined: DocVersion = {
      id: uid('v'),
      number: number++,
      kind: 'combined',
      fileName: combinedFileName(packet.title),
      mimeType: 'application/pdf',
      size: packet.combined.size,
      createdAt: stamp,
      createdBy: actorId,
      round,
      basedOn: versions[0].number,
      note,
    };
    versions.push(combined);
    uploads.push({ id: combined.id, blob: packet.combined, name: combined.fileName });
    sourceId = combined.id;
  }
  return { versions, uploads, sourceId };
}

function convertedVersion(of: DocVersion, pdf: Blob, number: number): DocVersion {
  return { id: uid('v'), number, kind: 'converted', fileName: convertedFileName(of.fileName), mimeType: 'application/pdf', size: pdf.size, createdAt: of.createdAt, createdBy: of.createdBy, round: of.round, basedOn: of.number };
}

/** Older saved data predates the email outbox. */
const normalise = (s: DcState): DcState => ({ ...s, emails: s.emails ?? [], signatures: s.signatures ?? {}, notifications: s.notifications ?? [], audit: s.audit ?? [], documents: s.documents ?? [] });

type Delta = {
  documents: DcDocument[];
  removedDocumentIds: string[];
  audit: AuditEvent[];
  notifications: DcNotification[];
  emails: OutboxEmail[];
  signatures: UserSignature[];
  removedSignatureUserIds: string[];
};

function diffState(prev: DcState, next: DcState): Delta {
  const prevDocs = new Map(prev.documents.map((d) => [d.id, JSON.stringify(d)]));
  const nextIds = new Set(next.documents.map((d) => d.id));
  const prevAudit = new Set(prev.audit.map((a) => a.id));
  const prevNotes = new Map(prev.notifications.map((n) => [n.id, n.read]));
  const prevEmails = new Set(prev.emails.map((e) => e.id));
  return {
    documents: next.documents.filter((d) => prevDocs.get(d.id) !== JSON.stringify(d)),
    removedDocumentIds: [...prevDocs.keys()].filter((id) => !nextIds.has(id)),
    audit: next.audit.filter((a) => !prevAudit.has(a.id)),
    notifications: next.notifications.filter((n) => !prevNotes.has(n.id) || prevNotes.get(n.id) !== n.read),
    emails: next.emails.filter((e) => !prevEmails.has(e.id)),
    signatures: Object.values(next.signatures).filter((s) => JSON.stringify(prev.signatures[s.userId]) !== JSON.stringify(s)),
    removedSignatureUserIds: Object.keys(prev.signatures).filter((id) => !next.signatures[id]),
  };
}

const deltaEmpty = (delta: Delta) =>
  !delta.documents.length && !delta.removedDocumentIds.length && !delta.audit.length && !delta.notifications.length && !delta.emails.length && !delta.signatures.length && !delta.removedSignatureUserIds.length;

type EmailDelivery = { id: string; delivery: 'sent' | 'failed'; deliveryError?: string };

async function postDelta(delta: Delta): Promise<{ deliveries: EmailDelivery[]; refs: Record<string, string> }> {
  if (deltaEmpty(delta)) return { deliveries: [], refs: {} };
  const res = await fetch('/api/document-management', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(delta),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.error || 'Could not save to DLE Enterprise.');
  const refs = body?.refs && typeof body.refs === 'object' ? body.refs as Record<string, string> : {};
  return { deliveries: Array.isArray(body?.deliveries) ? body.deliveries : [], refs };
}

function applyAssignedRefs(state: DcState, refs: Record<string, string>): DcState {
  const previous = new Map(state.documents.filter((doc) => refs[doc.id] && refs[doc.id] !== doc.ref).map((doc) => [doc.id, doc.ref]));
  if (!previous.size) return state;
  const swap = (docId: string | undefined, value: string) => {
    const from = docId ? previous.get(docId) : undefined;
    const to = docId ? refs[docId] : undefined;
    return from && to && value.includes(from) ? value.split(from).join(to) : value;
  };
  return {
    ...state,
    documents: state.documents.map((doc) => (refs[doc.id] ? { ...doc, ref: refs[doc.id] } : doc)),
    audit: state.audit.map((event) => (event.docId && refs[event.docId] ? { ...event, docRef: refs[event.docId], detail: swap(event.docId, event.detail) } : event)),
    emails: state.emails.map((email) => (email.docId && refs[email.docId] ? {
      ...email,
      subject: swap(email.docId, email.subject),
      body: swap(email.docId, email.body),
      details: email.details?.map((item) => ({ ...item, value: swap(email.docId, item.value) })),
    } : email)),
  };
}

type Boot = { state: DcState; me: DcUser; directory: DcUser[]; access?: DocumentAccess };

async function loadBoot(): Promise<Boot> {
  const res = await fetch('/api/document-management', { cache: 'no-store', credentials: 'same-origin' });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body?.data) throw new Error(body?.error || 'Document Management could not be loaded from DLE Enterprise.');
  return body.data as Boot;
}

const EMPTY_USER: DcUser = { id: '', name: 'DLE user', designation: '', department: '', email: '', roles: [] };

export function DocumentControlProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<DcState | null>(null);
  const [userId, setUserId] = useState('');
  const [access, setAccess] = useState<DocumentAccess | null>(null);
  const [loadError, setLoadError] = useState('');
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastId = useRef(0);
  const stateRef = useRef<DcState | null>(null);
  const tail = useRef(Promise.resolve());

  const toast = useCallback((message: string, tone: Toast['tone'] = 'success') => {
    const id = ++toastId.current;
    setToasts((t) => [...t, { id, message, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4500);
  }, []);
  const dismissToast = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);

  const applyBoot = useCallback((boot: Boot) => {
    setDirectory(boot.directory);
    setUserId(boot.me.id);
    setAccess(boot.access ?? null);
    const next = normalise(boot.state);
    stateRef.current = next;
    setState(next);
    setLoadError('');
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const boot = await loadBoot();
        if (!cancelled) applyBoot(boot);
      } catch (error) {
        if (!cancelled) setLoadError(error instanceof Error ? error.message : 'Document Management could not be loaded from DLE Enterprise.');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [applyBoot]);

  const update = useCallback((fn: (s: DcState) => DcState) => {
    const prev = stateRef.current;
    if (!prev) return Promise.resolve();
    const next = fn(prev);
    stateRef.current = next;
    setState(next);
    const delta = diffState(prev, next);
    const task = tail.current.then(async () => {
      const saved = await postDelta(delta);
      if (!stateRef.current) return;
      let merged = applyAssignedRefs(stateRef.current, saved.refs);
      if (saved.deliveries.length) {
        const byId = new Map(saved.deliveries.map((item) => [item.id, item]));
        merged = {
          ...merged,
          emails: merged.emails.map((email) => {
            const result = byId.get(email.id);
            return result ? { ...email, delivery: result.delivery, deliveryError: result.deliveryError } : email;
          }),
        };
      }
      if (merged !== stateRef.current) {
        stateRef.current = merged;
        setState(merged);
      }
      const failed = saved.deliveries.find((item) => item.delivery === 'failed');
      if (failed) toast(failed.deliveryError || 'The approval email could not be sent.', 'error');
    });
    tail.current = task.then(
      () => undefined,
      async (error: unknown) => {
        toast(error instanceof Error ? error.message : 'Could not save to DLE Enterprise.', 'error');
        try {
          applyBoot(await loadBoot());
        } catch {
          /* reload is best-effort after a failed write */
        }
      },
    );
    return task;
  }, [applyBoot, toast]);

  const value = useMemo<Store>(() => {
    const user = userById(userId) ?? { ...EMPTY_USER, id: userId };
    const me: Actor = { id: user.id, name: user.name };
    const visible = (state?.documents ?? []).filter((d) => canView(d, user));

    type Out = { events: AuditEvent[]; notes: DcNotification[]; emails: OutboxEmail[] };
    const out = (): Out => ({ events: [], notes: [], emails: [] });

    const event = (actor: Actor, e: Omit<AuditEvent, 'id' | 'at' | 'actorId'>): AuditEvent => ({ id: uid('a'), at: now(), actorId: actor.id, ...e });
    const docEvent = (actor: Actor, d: DcDocument, action: AuditEvent['action'], detail: string, versionNumber?: number) => event(actor, { action, docId: d.id, docRef: d.ref, detail, versionNumber });
    /** In-app notifications go to staff only (never to the person acting). */
    const note = (o: Out, actor: Actor, userIds: string[], d: DcDocument, message: string) =>
      o.notes.push(...[...new Set(userIds)].filter((u) => u !== actor.id && !isExternalId(u) && userById(u)).map((u) => ({ id: uid('n'), userId: u, at: now(), docId: d.id, message, read: false })));
    const docDetails = (d: DcDocument, extra: { label: string; value: string }[] = []) => [
      { label: 'Document', value: d.title },
      { label: 'Reference', value: d.ref },
      { label: 'Department', value: d.department || '—' },
      { label: 'Category', value: d.category || '—' },
      ...extra,
    ];
    const mail = (
      o: Out,
      input: {
        to: string;
        toName: string;
        recipientId?: string;
        d: DcDocument;
        subject: string;
        body: string;
        link?: string;
        headline: string;
        intro: string;
        tone: NonNullable<OutboxEmail['tone']>;
        statusBadge: string;
        details?: { label: string; value: string }[];
        note?: string;
        actionLabel?: string;
        attachmentVersionId?: string;
      },
    ) => {
      const to = input.to.trim();
      if (!to && !input.recipientId) return;
      o.emails.push({
        id: uid('e'),
        at: now(),
        to,
        toName: input.toName,
        recipientId: input.recipientId,
        subject: input.subject,
        body: input.body,
        link: input.link,
        docId: input.d.id,
        headline: input.headline,
        intro: input.intro,
        tone: input.tone,
        statusBadge: input.statusBadge,
        details: input.details ?? docDetails(input.d),
        note: input.note,
        actionLabel: input.actionLabel,
        attachmentVersionId: input.attachmentVersionId,
        delivery: 'queued',
      });
    };
    /** Completion notice, with the final file attached, to the submitter and every approver. */
    const mailCompleted = (o: Out, actor: Actor, d: DcDocument, final: DocVersion) => {
      const candidate = isPdfName(final.fileName) ? final : pdfBase(d);
      const pdf = candidate && isPdfName(candidate.fileName) ? candidate : null;
      const signed = isPdfDoc(d);
      const intro = pdf
        ? `All approvals are complete. The final PDF is attached to this email.`
        : `All approvals are complete.`;
      const recipients: { to: string; toName: string; recipientId?: string }[] = [];
      const owner = userById(d.ownerId);
      if (owner) recipients.push({ to: owner.email, toName: owner.name, recipientId: owner.id });
      for (const step of d.workflow?.steps || []) {
        if (step.external?.email) recipients.push({ to: step.external.email, toName: step.external.name || step.external.email });
        else {
          const approver = userById(step.approverId);
          if (approver) recipients.push({ to: approver.email, toName: approver.name, recipientId: approver.id });
        }
      }
      const seen = new Set<string>();
      for (const person of recipients) {
        const key = (person.recipientId || person.to).trim().toLowerCase();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        mail(o, {
          to: person.to,
          toName: person.toName,
          recipientId: person.recipientId,
          d,
          subject: `${signed ? 'Completed' : 'Approved'}: ${d.title}`,
          body: `Dear ${person.toName},\n\n${intro}\n\nReference: ${d.ref}${pdf ? `\n\nFile: ${pdf.fileName}` : ''}`,
          link: person.recipientId ? docLink(d.id) : undefined,
          headline: signed ? 'Document approval completed' : 'Document approved',
          intro,
          tone: 'success',
          statusBadge: signed ? 'Completed' : 'Approved',
          details: docDetails(d, [
            { label: 'Completed by', value: actor.name },
            ...(pdf ? [{ label: 'Attached file', value: pdf.fileName }] : []),
          ]),
          note: pdf ? 'The final PDF is attached to this email.' : undefined,
          actionLabel: person.recipientId ? 'Open document' : undefined,
          attachmentVersionId: pdf?.id,
        });
        o.events.push(docEvent(actor, d, 'email_sent', `Completion email${pdf ? ` with ${pdf.fileName}` : ''} sent to ${person.toName}${person.to ? ` <${person.to}>` : ''}.`));
      }
    };
    /** Emails the document owner about a decision, using the DLE Connect template. */
    const mailOwner = (o: Out, actor: Actor, d: DcDocument, input: { subject: string; headline: string; intro: string; tone: NonNullable<OutboxEmail['tone']>; statusBadge: string; comment?: string }) => {
      const owner = userById(d.ownerId);
      if (!owner || owner.id === actor.id) return;
      const comment = input.comment?.trim();
      mail(o, {
        to: owner.email,
        toName: owner.name,
        recipientId: owner.id,
        d,
        subject: `${input.subject}: ${d.title}`,
        body: `Dear ${owner.name},\n\n${input.intro}\n\nReference: ${d.ref}${comment ? `\n\nComment: ${comment}` : ''}`,
        link: docLink(d.id),
        headline: input.headline,
        intro: input.intro,
        tone: input.tone,
        statusBadge: input.statusBadge,
        details: docDetails(d, [{ label: 'Updated by', value: actor.name }, ...(comment ? [{ label: 'Comment', value: comment }] : [])]),
        actionLabel: 'Open document',
      });
    };

    /** Replaces a document and appends audit entries, notifications and emails in one update. */
    const commit = (d: DcDocument, o: Out) =>
      update((s) => ({
        ...s,
        documents: [d, ...s.documents.filter((x) => x.id !== d.id)],
        audit: [...[...o.events].reverse(), ...s.audit],
        notifications: [...o.notes, ...s.notifications],
        emails: [...[...o.emails].reverse(), ...s.emails],
      }));

    const find = (id: string) => stateRef.current?.documents.find((d) => d.id === id);
    const nextRef = () => {
      const year = new Date().getFullYear();
      const max = Math.max(0, ...(stateRef.current?.documents ?? []).map((d) => (d.ref.includes(`-${year}-`) ? parseInt(d.ref.slice(-4), 10) : 0)).filter(Number.isFinite));
      return `DLE-DC-${year}-${String(max + 1).padStart(4, '0')}`;
    };

    const routeEvent = (actor: Actor, d: DcDocument) => docEvent(actor, d, 'route_set', `${d.workflow!.type} route: ${d.workflow!.steps.map((s) => (s.external ? `${s.external.name} <${s.external.email}> (external)` : userName(s.approverId))).join(d.workflow!.type === 'parallel' ? ' + ' : ' → ')}.`);

    /**
     * Sends approval requests for steps that have just become active: an in-app notification and an
     * email for staff, an email with a private link and access code for external approvers.
     */
    const requestApprovals = (d: DcDocument, actor: Actor, o: Out, reminder = false) => {
      const active = new Set(outstandingSteps(d).map((s) => s.id));
      const owner = userName(d.ownerId);
      const expires = new Date(Date.now() + EXTERNAL_LINK_DAYS * 86_400_000).toISOString();
      d.workflow = {
        ...d.workflow!,
        steps: d.workflow!.steps.map((s) => {
          if (!active.has(s.id) || (s.requestedAt && !reminder)) return s;
          const sign = s.requireSignature ? 'review and sign' : 'review and approve';
          if (s.external) {
            const ext = { ...s.external, token: s.external.token ?? token(), code: s.external.code ?? accessCode(), invitedAt: s.external.invitedAt ?? now(), expiresAt: expires };
            const intro = `${owner} has asked you to ${sign} “${d.title}”.`;
            mail(o, {
              to: ext.email,
              toName: ext.name,
              d,
              subject: `${reminder ? 'Reminder: ' : ''}Please ${sign}: ${d.title}`,
              body: `Dear ${ext.name},\n\n${intro}\n\nOpen the secure link and enter this access code: ${ext.code}\n\nThe link expires on ${fmtDate(expires)}. You do not need an account.`,
              link: externalLink(ext.token!),
              headline: reminder ? 'Approval reminder' : 'Your approval is requested',
              intro,
              tone: reminder ? 'warning' : 'info',
              statusBadge: reminder ? 'Reminder' : 'Pending approval',
              details: docDetails(d, [
                { label: 'Requested by', value: owner },
                { label: 'Your action', value: s.requireSignature ? 'Review and sign' : 'Review and approve' },
                { label: 'Access code', value: ext.code! },
                { label: 'Link expires', value: fmtDate(expires) },
              ]),
              note: 'Open the secure link and enter the access code. You do not need a DLE Connect account.',
              actionLabel: 'Open approval link',
            });
            o.events.push(docEvent(actor, d, 'email_sent', `${reminder ? 'Reminder with' : 'Sent'} approval link to ${ext.name} <${ext.email}> (external), valid until ${fmtDate(expires)}.`));
            return { ...s, external: ext, requestedAt: s.requestedAt ?? now() };
          }
          const u = userById(s.approverId);
          if (u) {
            const intro = `${owner} has asked you to ${sign} “${d.title}”.`;
            mail(o, {
              to: u.email,
              toName: u.name,
              recipientId: u.id,
              d,
              subject: `${reminder ? 'Reminder: ' : ''}Approval needed: ${d.title}`,
              body: `Dear ${u.name},\n\n${intro}\n\nOpen the document in Document Management to respond.`,
              link: docLink(d.id),
              headline: reminder ? 'Approval reminder' : 'Approval needed',
              intro,
              tone: reminder ? 'warning' : 'info',
              statusBadge: reminder ? 'Reminder' : 'Pending approval',
              details: docDetails(d, [
                { label: 'Requested by', value: owner },
                { label: 'Your action', value: s.requireSignature ? 'Review and sign' : 'Review and approve' },
              ]),
              actionLabel: s.requireSignature ? 'Review and sign' : 'Review and approve',
            });
            o.events.push(docEvent(actor, d, 'email_sent', `${reminder ? 'Reminder emailed' : 'Approval request emailed'} to ${u.name} <${u.email}>.`));
            note(o, actor, [u.id], d, reminder ? `Reminder: ${d.title} is still waiting for your approval.` : `${d.title} is waiting for your approval.`);
          }
          return { ...s, requestedAt: s.requestedAt ?? now() };
        }),
      };
    };

    /** After a decision: complete the workflow, or move on to the next stage. */
    const advance = (d: DcDocument, actor: Actor, o: Out) => {
      const steps = d.workflow!.steps;
      if (steps.every((s) => s.decision === 'approved')) {
        const pdf = isPdfDoc(d);
        d.status = pdf ? 'completed' : 'approved';
        d.completedAt = now();
        const final = workingVersion(d);
        o.events.push(docEvent(actor, d, 'completed', pdf ? `All approvals complete. Final document v${final.number}.` : 'All approvals complete (no signed output for Word / Excel files).', final.number));
        const involved = [d.ownerId, ...steps.filter((step) => !step.external).map((step) => step.approverId)];
        note(o, actor, involved, d, pdf ? `${d.title} is complete. The signed document has been emailed to everyone who signed.` : `${d.title} has been approved. The approved file has been emailed to everyone on the route.`);
        mailCompleted(o, actor, d, final);
      } else requestApprovals(d, actor, o);
    };

    // --- Decisions (shared by staff and external approvers) ----------------------------------------

    const approveStep = async (docId: string, stepId: string, actor: Actor, comment: string, signature?: SignatureInput) => {
      const before = find(docId);
      if (!before) throw new Error('Document not found.');
      let signedVersion: DocVersion | null = null;
      if (signature) {
        const working = workingVersion(before);
        const blob = await getFile(working.id);
        if (!blob) throw new Error('The document file is not available in this browser.');
        const signed = await stampImage(blob, signature.placement, signature.block);
        // Re-read after the async work so a parallel decision is not lost.
        const latest = find(docId) ?? before;
        signedVersion = { id: uid('v'), number: latest.versions.length + 1, kind: 'signed', fileName: `${sourceVersion(latest).fileName.replace(/\.[^.]+$/, '')}_signed_v${latest.versions.length + 1}.pdf`, mimeType: 'application/pdf', size: signed.size, createdAt: now(), createdBy: actor.id, round: latest.workflow!.round, basedOn: working.number };
        await putFile(signedVersion.id, signed, signedVersion.fileName);
      }
      const latest = find(docId) ?? before;
      const step = latest.workflow?.steps.find((s) => s.id === stepId);
      if (!step || step.decision !== 'pending' || !outstandingSteps(latest).some((s) => s.id === stepId)) throw new Error('This document is no longer waiting for this approval.');
      const d: DcDocument = {
        ...latest,
        versions: signedVersion ? [...latest.versions, signedVersion] : latest.versions,
        updatedAt: now(),
        workflow: {
          ...latest.workflow!,
          steps: latest.workflow!.steps.map((s) =>
            s.id === stepId ? { ...s, decision: 'approved', decidedAt: now(), comment: comment.trim() || undefined, signature: signedVersion && signature ? { versionId: signedVersion.id, method: signature.method, placement: signature.placement } : undefined } : s,
          ),
        },
      };
      const o = out();
      if (signedVersion && signature) {
        const how = { saved: 'saved', drawn: 'newly drawn', typed: 'typed', upload: 'uploaded' }[signature.method];
        o.events.push(docEvent(actor, d, 'signed', `Applied ${how} signature on page ${signature.placement.page} at the position set by the submitter; signed output v${signedVersion.number} from v${signedVersion.basedOn}.`, signedVersion.number));
      }
      o.events.push(docEvent(actor, d, 'approved', comment.trim() ? `Approved: ${comment.trim()}` : 'Approved.', workingVersion(d).number));
      note(o, actor, [d.ownerId], d, `${actor.name} approved ${d.title}.`);
      if (!d.workflow!.steps.every((s) => s.decision === 'approved')) {
        mailOwner(o, actor, d, {
          subject: 'Approved',
          headline: 'Approval recorded',
          intro: `${actor.name} approved the document${signedVersion ? ' and signed it' : ''}.`,
          tone: 'success',
          statusBadge: 'Approved',
          comment,
        });
      }
      advance(d, actor, o);
      await commit(d, o);
    };

    const declineStep = (docId: string, stepId: string, actor: Actor, kind: 'reject' | 'changes', comment: string) => {
      const old = find(docId);
      if (!old || !outstandingSteps(old).some((s) => s.id === stepId)) return;
      const decision = kind === 'reject' ? 'rejected' : 'changes_requested';
      const d: DcDocument = { ...old, status: decision, updatedAt: now(), workflow: { ...old.workflow!, steps: old.workflow!.steps.map((s) => (s.id === stepId ? { ...s, decision, decidedAt: now(), comment: comment.trim() } : s)) } };
      const o = out();
      if (kind === 'reject') {
        o.events.push(docEvent(actor, d, 'rejected', `Rejected: ${comment.trim()}`));
        note(o, actor, [d.ownerId, ...outstandingSteps(old).map((s) => s.approverId)], d, `${actor.name} rejected ${d.title}.`);
        mailOwner(o, actor, d, {
          subject: 'Rejected',
          headline: 'Document rejected',
          intro: `${actor.name} rejected the document.`,
          tone: 'danger',
          statusBadge: 'Rejected',
          comment,
        });
      } else {
        o.events.push(docEvent(actor, d, 'changes_requested', `Requested changes: ${comment.trim()}`));
        note(o, actor, [d.ownerId], d, `${actor.name} asked for changes to ${d.title}.`);
        mailOwner(o, actor, d, {
          subject: 'Changes requested',
          headline: 'Changes requested',
          intro: `${actor.name} asked for changes before approving.`,
          tone: 'warning',
          statusBadge: 'Changes requested',
          comment,
        });
      }
      commit(d, o);
    };

    const external = (t: string) => {
      const hit = findByToken(stateRef.current?.documents ?? [], t);
      if (!hit) throw new Error('This link is not valid.');
      const problem = linkProblem(hit.doc, hit.step);
      if (problem) throw new Error(problem);
      const ext = hit.step.external!;
      return { ...hit, actor: { id: externalActor(ext.name, ext.email), name: ext.name } as Actor };
    };

    return {
      state,
      loadError,
      user,
      access,
      setUser: (id) => setUserId(id),
      visible,
      toasts,
      toast,
      dismissToast,

      createDocument: async (details, packet, route, submit) => {
        const stamp = now();
        const built = packetVersions(packet, 1, user.id, stamp, 1, undefined, 'original');
        for (const item of built.uploads) await putFile(item.id, item.blob, item.name);
        const multiple = packet.files.length > 1 && !!packet.combined;
        const d: DcDocument = {
          id: uid('d'),
          ref: nextRef(),
          ...details,
          ownerId: user.id,
          status: 'draft',
          versions: built.versions,
          sourceVersionId: built.sourceId,
          workflow: route ? { type: route.type, steps: buildSteps(route), round: 1 } : null,
          createdAt: stamp,
          updatedAt: stamp,
        };
        const o = out();
        const source = built.versions.find((v) => v.id === built.sourceId);
        if (multiple) o.events.push(docEvent(me, d, 'uploaded', `Uploaded ${packet.files.map((file) => file.name).join(', ')} and combined them into ${source?.fileName ?? 'one PDF'}.`, source?.number));
        else o.events.push(docEvent(me, d, 'uploaded', `Uploaded ${packet.files[0]?.name ?? 'a file'}.`, 1));
        const converted = built.versions.find((v) => v.kind === 'converted');
        if (converted) o.events.push(docEvent(me, d, 'converted', `Converted ${packet.files[0]?.name ?? 'the file'} to PDF for preview and signing (v${converted.number}).`, converted.number));
        if (d.workflow) o.events.push(routeEvent(me, d));
        if (submit) {
          d.status = 'in_review';
          d.submittedAt = stamp;
          o.events.push(docEvent(me, d, 'submitted', 'Submitted for approval.'));
          requestApprovals(d, me, o);
        }
        await commit(d, o);
        return stateRef.current?.documents.find((item) => item.id === d.id) ?? d;
      },

      updateDocument: (id, details, route) => {
        const old = find(id);
        if (!old) return;
        const d: DcDocument = { ...old, ...details, updatedAt: now() };
        const o = out();
        const changed = (Object.keys(details) as (keyof DetailsInput)[]).filter((k) => old[k] !== details[k]);
        if (changed.length) o.events.push(docEvent(me, d, 'details_updated', `Changed ${changed.join(', ')}.`));
        if (route) {
          const before = JSON.stringify(routeInputOf(old));
          const after = JSON.stringify({ type: route.type, steps: buildSteps(route).map((s) => ({ approverId: s.external ? '' : s.approverId, requireSignature: s.requireSignature, placement: s.placement, external: s.external })) });
          if (before !== after) {
            d.workflow = { type: route.type, steps: buildSteps(route), round: old.workflow?.round ?? 1 };
            o.events.push(routeEvent(me, d));
          }
        } else if (old.workflow) d.workflow = null;
        commit(d, o);
      },

      submitDocument: (id) => {
        const old = find(id);
        if (!old) return 'Document not found.';
        if (!old.workflow) return 'Set the approval route first.';
        const problem = routeProblem(old.workflow.steps, old.ownerId);
        if (problem) return problem;
        const resubmit = old.status === 'changes_requested';
        const round = resubmit ? old.workflow.round + 1 : old.workflow.round;
        const d: DcDocument = { ...old, status: 'in_review', submittedAt: now(), updatedAt: now(), workflow: { ...old.workflow, round, steps: resetSteps(old.workflow.steps) } };
        const o = out();
        o.events.push(docEvent(me, d, resubmit ? 'resubmitted' : 'submitted', resubmit ? `Resubmitted for approval (round ${round}) with v${sourceVersion(d).number}.` : 'Submitted for approval.'));
        requestApprovals(d, me, o);
        commit(d, o);
        return null;
      },

      withdrawDocument: (id) => {
        const old = find(id);
        if (!old?.workflow) return;
        // A withdrawn document goes back to draft; earlier signatures and external links belong to the abandoned round.
        const d: DcDocument = { ...old, status: 'draft', updatedAt: now(), workflow: { ...old.workflow, round: old.workflow.round + 1, steps: resetSteps(old.workflow.steps) } };
        const o = out();
        o.events.push(docEvent(me, d, 'withdrawn', 'Withdrawn from approval and returned to draft. Outstanding approval links no longer work.'));
        note(o, me, outstandingSteps(old).map((s) => s.approverId), d, `${d.title} was withdrawn by ${user.name}.`);
        const withdrawnIntro = `${user.name} has withdrawn “${d.title}”. No action is needed.`;
        for (const s of outstandingSteps(old).filter((x) => !x.external)) {
          const approver = userById(s.approverId);
          if (!approver) continue;
          mail(o, {
            to: approver.email,
            toName: approver.name,
            recipientId: approver.id,
            d,
            subject: `Withdrawn: ${d.title}`,
            body: `Dear ${approver.name},\n\n${withdrawnIntro}\n\nReference: ${d.ref}`,
            headline: 'Approval request withdrawn',
            intro: withdrawnIntro,
            tone: 'neutral',
            statusBadge: 'Withdrawn',
            details: docDetails(d, [{ label: 'Withdrawn by', value: user.name }]),
          });
        }
        for (const s of outstandingSteps(old).filter((x) => x.external?.invitedAt)) {
          const intro = `${withdrawnIntro} The earlier link no longer works.`;
          mail(o, {
            to: s.external!.email,
            toName: s.external!.name,
            d,
            subject: `Withdrawn: ${d.title}`,
            body: `Dear ${s.external!.name},\n\n${intro}\n\nReference: ${d.ref}`,
            headline: 'Approval request withdrawn',
            intro,
            tone: 'neutral',
            statusBadge: 'Withdrawn',
            details: docDetails(d, [{ label: 'Withdrawn by', value: user.name }]),
          });
        }
        commit(d, o);
      },

      deleteDraft: (id) => {
        const d = find(id);
        if (!d) return;
        update((s) => ({ ...s, documents: s.documents.filter((x) => x.id !== id), notifications: s.notifications.filter((n) => n.docId !== id), audit: [docEvent(me, d, 'deleted', `Deleted draft “${d.title}”.`), ...s.audit] }));
        void deleteFiles(d.versions.map((v) => v.id));
      },

      uploadRevision: async (id, packet, noteText) => {
        const old = find(id);
        if (!old || !packet.files.length) return;
        const note = noteText.trim() || undefined;
        const built = packetVersions(packet, old.versions.length + 1, user.id, now(), old.workflow?.round ?? 1, note, 'revision');
        for (const item of built.uploads) await putFile(item.id, item.blob, item.name);
        const latest = find(id) ?? old;
        const multiple = packet.files.length > 1 && !!packet.combined;
        const signable = multiple || isPdfName(packet.files[0].name) || !!packet.pdfs[0];
        const workflow = latest.workflow && !signable ? { ...latest.workflow, steps: latest.workflow.steps.map((s) => ({ ...s, requireSignature: false, placement: undefined })) } : latest.workflow;
        const d: DcDocument = { ...latest, versions: [...latest.versions, ...built.versions], sourceVersionId: built.sourceId, workflow, updatedAt: now() };
        const o = out();
        const source = built.versions.find((v) => v.id === built.sourceId);
        const names = packet.files.map((file) => file.name).join(', ');
        o.events.push(docEvent(me, d, 'revision_uploaded', multiple ? `Uploaded ${names} and combined them into ${source?.fileName ?? 'one PDF'}${note ? `: ${note}` : '.'}` : `Uploaded revision ${names}${note ? `: ${note}` : '.'}`, source?.number));
        const converted = built.versions.find((v) => v.kind === 'converted');
        if (converted) o.events.push(docEvent(me, d, 'converted', `Converted ${packet.files[0].name} to PDF for preview and signing (v${converted.number}).`, converted.number));
        await commit(d, o);
      },

      rotateDocument: async (id, page, delta, allPages) => {
        const old = find(id);
        if (!old || !canEdit(old, user)) throw new Error('This document can be rotated only while it is a draft or has been sent back for changes.');
        const base = pdfBase(old);
        if (!base) throw new Error('This document has no PDF to rotate.');
        const blob = await getFile(base.id);
        if (!blob) throw new Error('The PDF could not be loaded.');
        const rotated = await rotatePdf(blob, allPages ? 'all' : page, delta);
        const source = sourceVersion(old);
        const version: DocVersion = {
          id: uid('v'),
          number: old.versions.length + 1,
          kind: 'converted',
          fileName: base.fileName,
          mimeType: 'application/pdf',
          size: rotated.size,
          createdAt: now(),
          createdBy: user.id,
          round: old.workflow?.round ?? 1,
          basedOn: source.number,
          note: allPages ? 'Rotated every page.' : `Rotated page ${page}.`,
        };
        await putFile(version.id, rotated, version.fileName);
        const latest = find(id) ?? old;
        const workflow = latest.workflow ? { ...latest.workflow, steps: latest.workflow.steps.map((step) => ({ ...step, placement: undefined })) } : null;
        const d: DcDocument = { ...latest, versions: [...latest.versions, version], workflow, updatedAt: now() };
        const o = out();
        o.events.push(docEvent(me, d, 'rotated', version.note ?? 'Rotated the PDF.', version.number));
        await commit(d, o);
        return version.id;
      },

      approve: async (id, comment, signature) => {
        const d = find(id);
        const step = d && pendingStepFor(d, user.id);
        if (!step) throw new Error('This document is not waiting for your approval.');
        await approveStep(id, step.id, me, comment, signature);
      },
      reject: (id, comment) => {
        const d = find(id);
        const step = d && pendingStepFor(d, user.id);
        if (step) declineStep(id, step.id, me, 'reject', comment);
      },
      requestChanges: (id, comment) => {
        const d = find(id);
        const step = d && pendingStepFor(d, user.id);
        if (step) declineStep(id, step.id, me, 'changes', comment);
      },

      remind: async (id) => {
        const res = await fetch('/api/document-management/remind', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ documentId: id }),
        });
        const body = await res.json().catch(() => null);
        if (!res.ok) throw new Error(body?.error || 'The reminder could not be sent.');
        applyBoot(await loadBoot());
        return Array.isArray(body?.data?.reminded) ? body.data.reminded as string[] : [];
      },

      externalAccess: (t, code) => {
        let hit;
        try {
          hit = external(t);
        } catch (e) {
          return e instanceof Error ? e.message : 'This link is not valid.';
        }
        if (code.trim() !== hit.step.external!.code) return 'That access code is not correct. Check the email you received.';
        update((s) => ({ ...s, audit: [docEvent(hit.actor, hit.doc, 'external_access', `Opened the approval link (access code verified).`, workingVersion(hit.doc).number), ...s.audit] }));
        return null;
      },
      externalApprove: async (t, comment, signature) => {
        const { doc, step, actor } = external(t);
        await approveStep(doc.id, step.id, actor, comment, signature);
      },
      externalDecline: (t, kind, comment) => {
        const { doc, step, actor } = external(t);
        declineStep(doc.id, step.id, actor, kind, comment);
      },

      loadFile: (versionId) => getFile(versionId),
      download: async (doc, version, actorId) => {
        const blob = await getFile(version.id);
        if (!blob) {
          toast('This file is not available in this browser.', 'error');
          return;
        }
        saveBlob(blob, version.fileName);
        const actor = actorId ? { id: actorId, name: userName(actorId) } : me;
        update((s) => ({ ...s, audit: [docEvent(actor, doc, 'downloaded', `Downloaded v${version.number} (${version.fileName}).`, version.number), ...s.audit] }));
      },
      logView: (id) => {
        const d = find(id);
        if (d) update((s) => ({ ...s, audit: [docEvent(me, d, 'viewed', 'Opened the document.', workingVersion(d).number), ...s.audit] }));
      },
      logAuditExport: (doc) => {
        if (doc) update((s) => ({ ...s, audit: [docEvent(me, doc, 'downloaded', 'Downloaded the document history (CSV).'), ...s.audit] }));
      },

      saveSignature: (dataUrl, method) => {
        const replaced = !!stateRef.current?.signatures[user.id];
        const how = { draw: 'a drawn', upload: 'an uploaded', type: 'a typed' }[method];
        return update((s) => ({
          ...s,
          signatures: { ...s.signatures, [user.id]: { userId: user.id, dataUrl, method, updatedAt: now() } },
          audit: [event(me, { action: 'signature_registered', detail: `${replaced ? 'Replaced with' : 'Registered'} ${how} signature.` }), ...s.audit],
        }));
      },
      removeSignature: () =>
        update((s) => {
          const signatures = { ...s.signatures };
          delete signatures[user.id];
          return { ...s, signatures, audit: [event(me, { action: 'signature_removed', detail: 'Removed the registered signature.' }), ...s.audit] };
        }),

      markRead: (nid) => update((s) => ({ ...s, notifications: s.notifications.map((n) => (n.id === nid ? { ...n, read: true } : n)) })),
      markAllRead: () => update((s) => ({ ...s, notifications: s.notifications.map((n) => (n.userId === user.id ? { ...n, read: true } : n)) })),
    };
  }, [state, loadError, userId, access, toasts, toast, dismissToast, update]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useDocumentControlOptional() {
  return useContext(Ctx);
}

export function useDocumentControl() {
  const ctx = useDocumentControlOptional();
  if (!ctx) throw new Error('useDocumentControl must be used inside <DocumentControlProvider>');
  return ctx;
}
