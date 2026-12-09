import { buildDleEmail, resolveEmailLogoUrl, type DleEmailTone } from '@/lib/email-templates';
import { readEmployeeFromDbByCode } from '@/lib/dle-enterprise-db';
import { normalizeMailboxAddress, resolveEmployeeMailbox, sendTransactionalEmail } from '@/lib/mail-service';
import { toAbsoluteWorkflowHref } from '@/lib/public-app-url';
import type { OutboxEmail } from '@/app/(document-management)/document-management/lib/types';

const TONES = new Set<DleEmailTone>(['info', 'success', 'warning', 'danger', 'neutral']);

const asTone = (value: unknown): DleEmailTone => (TONES.has(value as DleEmailTone) ? (value as DleEmailTone) : 'info');

const plainIntro = (body: string) => body.replace(/^Dear[^\n]*,\s*/i, '').trim();

/** Renders a document-workflow notice in the shared DLE Connect email layout. */
export function renderDocumentEmail(email: OutboxEmail) {
  const tone = asTone(email.tone);
  const href = email.link ? toAbsoluteWorkflowHref(email.link) : '';
  const actionTone = tone === 'danger' ? 'danger' : tone === 'success' ? 'success' : 'primary';
  return buildDleEmail({
    logoUrl: resolveEmailLogoUrl(),
    recipientName: email.toName || 'Colleague',
    subject: email.subject,
    module: 'Document Management',
    headline: email.headline || email.subject,
    intro: email.intro || plainIntro(email.body) || email.subject,
    tone,
    statusBadge: email.statusBadge || undefined,
    preheader: email.intro || email.subject,
    details: email.details || [],
    note: email.note,
    actions: href ? [{ href, label: email.actionLabel || 'Open document', tone: actionTone }] : [],
    footerNote: 'Open Document Management to review the document and the current approval status.',
  });
}

async function recipientMailbox(email: OutboxEmail) {
  const direct = normalizeMailboxAddress(email.to);
  const code = email.recipientId && !email.recipientId.startsWith('ext:') ? email.recipientId : '';
  if (!code) return direct;
  const employee = await readEmployeeFromDbByCode(code).catch(() => null);
  const resolved = await resolveEmployeeMailbox(employee).catch(() => '');
  return normalizeMailboxAddress(resolved) || direct;
}

export async function deliverDocumentEmail(email: OutboxEmail) {
  const to = await recipientMailbox(email);
  if (!to) return { sent: false as const, reason: `No mailbox for ${email.toName || 'the recipient'}.` };
  const rendered = renderDocumentEmail(email);
  return sendTransactionalEmail({
    to,
    subject: rendered.subject,
    text: rendered.text,
    html: rendered.html,
  });
}
