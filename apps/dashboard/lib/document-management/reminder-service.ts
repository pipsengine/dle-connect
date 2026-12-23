import { randomInt } from 'node:crypto';
import sql from 'mssql';
import { documentAccess } from '@/lib/auth/document-portal-access';
import { deliverDocumentEmail } from '@/lib/document-management/mail';
import { getPayrollPublicHolidayDates } from '@/lib/nigeria-public-holidays';
import { EXTERNAL_LINK_DAYS } from '@/app/(document-management)/document-management/lib/meta';
import type { ApprovalStep, AuditEvent, DcDocument, DcNotification, OutboxEmail } from '@/app/(document-management)/document-management/lib/types';
import { activeStage, canRemind, canView, outstandingSteps } from '@/app/(document-management)/document-management/lib/workflow';
import {
  DocumentRuleError,
  documentActorProfile,
  ensureDocumentStore,
  lineManagersForDocument,
  readStoredDocument,
  type DocumentActor,
} from '@/lib/document-management/repository';
import {
  automaticReminderDue,
  isWorkingHours,
  managerEscalationDue,
  manualReminderBlockedUntil,
  waitingLabel,
  type ReminderClock,
} from '@/lib/document-management/reminders';

type Person = { code: string; name: string; email: string };
type ReminderRow = {
  lastRemindedAt?: string;
  reminderCount: number;
  submitterNotifiedAt?: string;
  managerNotifiedAt?: string;
};

const text = (value: unknown, max = 400) => String(value ?? '').trim().slice(0, max);
const newId = (prefix: string) => `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`.slice(0, 40);
const linkToken = () => (randomInt(0, 36 ** 9).toString(36).padStart(9, '0') + randomInt(0, 36 ** 9).toString(36).padStart(9, '0') + randomInt(0, 36 ** 9).toString(36).padStart(9, '0')).slice(0, 28);
const accessCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0');
const shortDate = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
async function stepLabel(connection: sql.ConnectionPool, step: ApprovalStep) {
  if (step.external) return step.external.name || step.external.email;
  const person = await personByCode(connection, step.approverId);
  return person?.name || step.approverId;
}

type SqlInput = [string, sql.ISqlTypeFactoryWithNoParams | sql.ISqlTypeWithLength | sql.ISqlTypeWithPrecisionScale | sql.ISqlType, unknown];

const run = async (tx: sql.Transaction | sql.ConnectionPool, query: string, inputs: SqlInput[] = []) => {
  const request = new sql.Request(tx as sql.ConnectionPool);
  for (const [name, type, value] of inputs) request.input(name, type as never, value as never);
  return request.query(query);
};

async function holidaySet() {
  const dates = await getPayrollPublicHolidayDates().catch(() => [] as string[]);
  return new Set(dates);
}

async function personByCode(connection: sql.ConnectionPool, code: string): Promise<Person | null> {
  const id = text(code, 80);
  if (!id || id.startsWith('ext:')) return null;
  const result = await run(connection, `
    SELECT TOP 1 LTRIM(RTRIM(full_name)) AS name, LTRIM(RTRIM(ISNULL(official_email, N''))) AS email
    FROM [hris].[EmployeeMasterView]
    WHERE LTRIM(RTRIM(employee_code)) = @code
  `, [['code', sql.NVarChar(80), id]]);
  const row = result.recordset?.[0] as { name?: string; email?: string } | undefined;
  if (!row) return null;
  return { code: id, name: text(row.name, 160) || id, email: text(row.email, 200).toLowerCase() };
}

function requestedAtOf(doc: DcDocument) {
  const times = outstandingSteps(doc).map((step) => step.requestedAt || '').filter(Boolean).sort();
  return times[0] || doc.submittedAt || doc.updatedAt;
}

async function legacyReminderAt(tx: sql.Transaction, documentId: string, since: string) {
  const result = await run(tx, `
    SELECT TOP 1 [At]
    FROM [docctl].[Audit]
    WHERE [DocumentId] = @id AND [ActionName] = N'reminder_sent' AND [At] >= @since
    ORDER BY [At] DESC
  `, [
    ['id', sql.NVarChar(40), documentId],
    ['since', sql.NVarChar(40), since],
  ]);
  return text(result.recordset?.[0]?.At, 40) || undefined;
}

async function readReminderRow(tx: sql.Transaction | sql.ConnectionPool, documentId: string, round: number, stage: number): Promise<ReminderRow> {
  const result = await run(tx, `
    SELECT [LastRemindedAt], [ReminderCount], [SubmitterNotifiedAt], [ManagerNotifiedAt]
    FROM [docctl].[ReminderState] WITH (UPDLOCK, HOLDLOCK)
    WHERE [DocumentId] = @id AND [Round] = @round AND [Stage] = @stage
  `, [
    ['id', sql.NVarChar(40), documentId],
    ['round', sql.Int, round],
    ['stage', sql.Int, stage],
  ]);
  const row = result.recordset?.[0] as Record<string, unknown> | undefined;
  return {
    lastRemindedAt: text(row?.LastRemindedAt, 40) || undefined,
    reminderCount: Number(row?.ReminderCount) || 0,
    submitterNotifiedAt: text(row?.SubmitterNotifiedAt, 40) || undefined,
    managerNotifiedAt: text(row?.ManagerNotifiedAt, 40) || undefined,
  };
}

async function writeReminderRow(tx: sql.Transaction, documentId: string, round: number, stage: number, row: ReminderRow) {
  await run(tx, `
    MERGE [docctl].[ReminderState] AS target
    USING (SELECT @id AS [DocumentId], @round AS [Round], @stage AS [Stage]) AS source
      ON target.[DocumentId] = source.[DocumentId] AND target.[Round] = source.[Round] AND target.[Stage] = source.[Stage]
    WHEN MATCHED THEN UPDATE SET
      [LastRemindedAt] = @lastAt, [ReminderCount] = @count, [SubmitterNotifiedAt] = @submitterAt, [ManagerNotifiedAt] = @managerAt
    WHEN NOT MATCHED THEN INSERT
      ([DocumentId], [Round], [Stage], [LastRemindedAt], [ReminderCount], [SubmitterNotifiedAt], [ManagerNotifiedAt])
    VALUES (@id, @round, @stage, @lastAt, @count, @submitterAt, @managerAt);
  `, [
    ['id', sql.NVarChar(40), documentId],
    ['round', sql.Int, round],
    ['stage', sql.Int, stage],
    ['lastAt', sql.NVarChar(40), row.lastRemindedAt || null],
    ['count', sql.Int, row.reminderCount],
    ['submitterAt', sql.NVarChar(40), row.submitterNotifiedAt || null],
    ['managerAt', sql.NVarChar(40), row.managerNotifiedAt || null],
  ]);
}

async function insertAudit(tx: sql.Transaction, event: AuditEvent) {
  await run(tx, `
    INSERT INTO [docctl].[Audit] ([Id], [At], [ActorId], [ActionName], [DocumentId], [DocRef], [VersionNumber], [Detail])
    VALUES (@id, @at, @actorId, @action, @documentId, @docRef, @versionNumber, @detail)
  `, [
    ['id', sql.NVarChar(40), text(event.id, 40)],
    ['at', sql.NVarChar(40), text(event.at, 40)],
    ['actorId', sql.NVarChar(200), text(event.actorId, 200)],
    ['action', sql.NVarChar(40), text(event.action, 40)],
    ['documentId', sql.NVarChar(40), event.docId ? text(event.docId, 40) : null],
    ['docRef', sql.NVarChar(40), event.docRef ? text(event.docRef, 40) : null],
    ['versionNumber', sql.Int, event.versionNumber == null ? null : Number(event.versionNumber)],
    ['detail', sql.NVarChar(sql.MAX), String(event.detail ?? '').slice(0, 4000)],
  ]);
}

async function insertNote(tx: sql.Transaction, note: DcNotification) {
  await run(tx, `
    INSERT INTO [docctl].[Notifications] ([Id], [UserId], [At], [DocumentId], [Message], [IsRead])
    VALUES (@id, @userId, @at, @documentId, @message, 0)
  `, [
    ['id', sql.NVarChar(40), text(note.id, 40)],
    ['userId', sql.NVarChar(80), text(note.userId, 80)],
    ['at', sql.NVarChar(40), text(note.at, 40)],
    ['documentId', sql.NVarChar(40), text(note.docId, 40)],
    ['message', sql.NVarChar(500), text(note.message, 500)],
  ]);
}

function templateJson(email: OutboxEmail) {
  return JSON.stringify({
    headline: email.headline || '',
    intro: email.intro || '',
    tone: email.tone || 'info',
    statusBadge: email.statusBadge || '',
    details: email.details || [],
    note: email.note || '',
    actionLabel: email.actionLabel || '',
  });
}

async function insertEmail(tx: sql.Transaction, email: OutboxEmail) {
  await run(tx, `
    INSERT INTO [docctl].[Emails] ([Id], [At], [ToAddress], [ToName], [Subject], [Body], [LinkUrl], [DocumentId], [DetailJson], [DeliveryStatus])
    VALUES (@id, @at, @toAddress, @toName, @subject, @body, @link, @documentId, @detailJson, N'queued')
  `, [
    ['id', sql.NVarChar(40), text(email.id, 40)],
    ['at', sql.NVarChar(40), text(email.at, 40)],
    ['toAddress', sql.NVarChar(200), text(email.to, 200)],
    ['toName', sql.NVarChar(160), text(email.toName, 160)],
    ['subject', sql.NVarChar(300), text(email.subject, 300)],
    ['body', sql.NVarChar(sql.MAX), String(email.body ?? '').slice(0, 8000)],
    ['link', sql.NVarChar(500), email.link ? text(email.link, 500) : null],
    ['documentId', sql.NVarChar(40), email.docId ? text(email.docId, 40) : null],
    ['detailJson', sql.NVarChar(sql.MAX), templateJson(email)],
  ]);
}

async function sendQueued(connection: sql.ConnectionPool, emails: OutboxEmail[]) {
  for (const email of emails) {
    let sent = false;
    let reason = 'The reminder email could not be sent.';
    try {
      const result = await deliverDocumentEmail(email);
      sent = result.sent;
      reason = result.reason || reason;
    } catch (error) {
      reason = error instanceof Error ? error.message : reason;
    }
    await run(connection, `
      UPDATE [docctl].[Emails]
      SET [DeliveryStatus] = @status, [DeliveryError] = @error, [SentAt] = @sentAt
      WHERE [Id] = @id
    `, [
      ['id', sql.NVarChar(40), text(email.id, 40)],
      ['status', sql.NVarChar(20), sent ? 'sent' : 'failed'],
      ['error', sql.NVarChar(500), sent ? null : text(reason, 500)],
      ['sentAt', sql.NVarChar(40), sent ? new Date().toISOString() : null],
    ]).catch(() => undefined);
  }
}

function detailRows(doc: DcDocument, extra: { label: string; value: string }[]) {
  return [
    { label: 'Document', value: doc.title },
    { label: 'Reference', value: doc.ref },
    { label: 'Department', value: doc.department || '—' },
    { label: 'Category', value: doc.category || '—' },
    ...extra,
  ];
}

function prepareExternal(step: ApprovalStep, at: string) {
  if (!step.external) return { step, renewed: false };
  const expired = !step.external.expiresAt || Date.parse(step.external.expiresAt) <= Date.parse(at);
  const missing = !step.external.token || !step.external.code;
  const renewed = expired || missing;
  const expiresAt = new Date(Date.parse(at) + EXTERNAL_LINK_DAYS * 86_400_000).toISOString();
  return {
    renewed,
    step: {
      ...step,
      external: {
        ...step.external,
        token: renewed ? linkToken() : step.external.token,
        code: renewed ? accessCode() : step.external.code,
        invitedAt: renewed ? at : (step.external.invitedAt || at),
        expiresAt,
      },
    },
  };
}

async function buildReminderMails(connection: sql.ConnectionPool, doc: DcDocument, steps: ApprovalStep[], at: string, ownerName: string) {
  const emails: OutboxEmail[] = [];
  const notes: DcNotification[] = [];
  const waiting = waitingLabel(requestedAtOf(doc), Date.parse(at));
  const nextSteps: ApprovalStep[] = [];
  for (const step of steps) {
    const sign = step.requireSignature ? 'review and sign' : 'review and approve';
    if (step.external) {
      const prepared = prepareExternal(step, at);
      const ext = prepared.step.external!;
      const intro = `${ownerName} asked you to ${sign} “${doc.title}”. This request has been waiting for ${waiting}.`;
      emails.push({
        id: newId('e'),
        at,
        to: ext.email,
        toName: ext.name,
        subject: `Reminder: Please ${sign}: ${doc.title}`,
        body: `Dear ${ext.name},\n\n${intro}\n\nOpen the secure link and enter this access code: ${ext.code}\n\nThe link expires on ${shortDate(ext.expiresAt!)}. You do not need an account.`,
        link: `/document-management/external/sign/${ext.token}`,
        docId: doc.id,
        headline: 'Approval reminder',
        intro,
        tone: 'warning',
        statusBadge: 'Reminder',
        details: detailRows(doc, [
          { label: 'Requested by', value: ownerName },
          { label: 'Your action', value: step.requireSignature ? 'Review and sign' : 'Review and approve' },
          { label: 'Waiting', value: waiting },
          { label: 'Access code', value: ext.code! },
          { label: 'Link expires', value: shortDate(ext.expiresAt!) },
        ]),
        note: prepared.renewed
          ? 'A new secure link and access code have been issued. The previous link no longer works.'
          : 'Open the secure link and enter the access code. You do not need a DLE Connect account.',
        actionLabel: 'Open approval link',
        delivery: 'queued',
      });
      nextSteps.push(prepared.step);
      continue;
    }
    const approver = await personByCode(connection, step.approverId);
    nextSteps.push(step);
    if (!approver) continue;
    const intro = `${ownerName} asked you to ${sign} “${doc.title}”. This request has been waiting for ${waiting}.`;
    if (approver.email) {
      emails.push({
        id: newId('e'),
        at,
        to: approver.email,
        toName: approver.name,
        recipientId: approver.code,
        subject: `Reminder: Approval needed: ${doc.title}`,
        body: `Dear ${approver.name},\n\n${intro}\n\nOpen the document in Document Management to respond.`,
        link: `/document-management/documents/${doc.id}`,
        docId: doc.id,
        headline: 'Approval reminder',
        intro,
        tone: 'warning',
        statusBadge: 'Reminder',
        details: detailRows(doc, [
          { label: 'Requested by', value: ownerName },
          { label: 'Your action', value: step.requireSignature ? 'Review and sign' : 'Review and approve' },
          { label: 'Waiting', value: waiting },
        ]),
        actionLabel: step.requireSignature ? 'Review and sign' : 'Review and approve',
        delivery: 'queued',
      });
    }
    notes.push({
      id: newId('n'),
      userId: approver.code,
      at,
      docId: doc.id,
      message: `Reminder: ${doc.title} is still waiting for your approval.`,
      read: false,
    });
  }
  return { emails, notes, steps: nextSteps };
}

function replaceSteps(doc: DcDocument, updated: ApprovalStep[]): DcDocument {
  const byId = new Map(updated.map((step) => [step.id, step]));
  return {
    ...doc,
    updatedAt: new Date().toISOString(),
    workflow: {
      ...doc.workflow!,
      steps: doc.workflow!.steps.map((step) => byId.get(step.id) || step),
    },
  };
}

async function saveWorkflow(tx: sql.Transaction, doc: DcDocument) {
  await run(tx, `
    UPDATE [docctl].[Documents]
    SET [WorkflowJson] = @workflow, [UpdatedAt] = @updatedAt
    WHERE [Id] = @id
  `, [
    ['id', sql.NVarChar(40), doc.id],
    ['workflow', sql.NVarChar(sql.MAX), doc.workflow ? JSON.stringify(doc.workflow) : null],
    ['updatedAt', sql.NVarChar(40), doc.updatedAt],
  ]);
}

type SendResult = { reminded: string[]; lastReminderAt: string; emails: number };

async function applyReminder(input: {
  connection: sql.ConnectionPool;
  documentId: string;
  actorId: string;
  actorName: string;
  automatic: boolean;
  holidays: Set<string>;
  now: Date;
}): Promise<SendResult | null> {
  const tx = new sql.Transaction(input.connection);
  await tx.begin();
  const emails: OutboxEmail[] = [];
  let result: SendResult | null = null;
  try {
    const doc = await readStoredDocument(tx, input.documentId, true);
    const stage = doc ? activeStage(doc) : null;
    if (!doc || doc.status !== 'in_review' || !doc.workflow || stage == null) {
      await tx.rollback();
      return null;
    }
    const steps = outstandingSteps(doc);
    if (!steps.length) {
      await tx.rollback();
      return null;
    }
    const round = doc.workflow.round || 1;
    const state = await readReminderRow(tx, doc.id, round, stage);
    const requestedAt = requestedAtOf(doc);
    if (!state.lastRemindedAt) {
      const legacy = await legacyReminderAt(tx, doc.id, requestedAt);
      if (legacy) {
        state.lastRemindedAt = legacy;
        state.reminderCount = Math.max(state.reminderCount, 1);
      }
    }
    const clock: ReminderClock = { requestedAt, lastRemindedAt: state.lastRemindedAt, reminderCount: state.reminderCount };
    if (input.automatic) {
      if (!automaticReminderDue(clock, input.now, input.holidays) && !(state.reminderCount >= 2 && !state.submitterNotifiedAt && isWorkingHours(input.now, input.holidays)) && !managerEscalationDue(requestedAt, state.managerNotifiedAt, input.now, input.holidays)) {
        await tx.rollback();
        return null;
      }
    } else {
      const blocked = manualReminderBlockedUntil(state.lastRemindedAt, input.now.getTime());
      if (blocked) throw new DocumentRuleError(429, 'A reminder was sent in the last 24 hours. Wait before sending another.');
    }

    const at = input.now.toISOString();
    const owner = await personByCode(input.connection, doc.ownerId);
    const ownerName = owner?.name || 'The submitter';
    const shouldRemind = input.automatic ? automaticReminderDue(clock, input.now, input.holidays) : true;
    let nextDoc = doc;
    let nextState = { ...state };
    const waitingNames = await Promise.all(steps.map((step) => stepLabel(input.connection, step)));

    if (shouldRemind) {
      const built = await buildReminderMails(input.connection, doc, steps, at, ownerName);
      nextDoc = replaceSteps(doc, built.steps);
      nextDoc.updatedAt = at;
      await saveWorkflow(tx, nextDoc);
      nextState = { ...nextState, lastRemindedAt: at, reminderCount: nextState.reminderCount + 1 };
      await insertAudit(tx, {
        id: newId('a'),
        at,
        actorId: input.actorId,
        action: 'reminder_sent',
        docId: doc.id,
        docRef: doc.ref,
        detail: `${input.automatic ? 'Automatic reminder' : `Reminder by ${input.actorName}`} sent to ${waitingNames.join(', ')}.`,
      });
      for (const note of built.notes) await insertNote(tx, note);
      for (const email of built.emails) {
        await insertAudit(tx, {
          id: newId('a'),
          at,
          actorId: input.actorId,
          action: 'email_sent',
          docId: doc.id,
          docRef: doc.ref,
          detail: `Reminder emailed to ${email.toName}${email.to ? ` <${email.to}>` : ''}.`,
        });
        await insertEmail(tx, email);
        emails.push(email);
      }
    }

    if (nextState.reminderCount >= 2 && !nextState.submitterNotifiedAt && owner) {
      const intro = `${doc.title} is still waiting for ${waitingNames.join(', ')}.`;
      if (owner.email) {
        const email: OutboxEmail = {
          id: newId('e'),
          at,
          to: owner.email,
          toName: owner.name,
          recipientId: owner.code,
          subject: `Still waiting: ${doc.title}`,
          body: `Dear ${owner.name},\n\n${intro}\n\nReference: ${doc.ref}`,
          link: `/document-management/documents/${doc.id}`,
          docId: doc.id,
          headline: 'Approval still waiting',
          intro,
          tone: 'warning',
          statusBadge: 'Waiting',
          details: detailRows(doc, [{ label: 'Waiting on', value: waitingNames.join(', ') }]),
          actionLabel: 'Open document',
          delivery: 'queued',
        };
        await insertEmail(tx, email);
        emails.push(email);
      }
      await insertNote(tx, { id: newId('n'), userId: owner.code, at, docId: doc.id, message: intro, read: false });
      await insertAudit(tx, {
        id: newId('a'),
        at,
        actorId: 'system',
        action: 'reminder_sent',
        docId: doc.id,
        docRef: doc.ref,
        detail: `Submitter told that ${doc.ref} is still waiting for ${waitingNames.join(', ')}.`,
      });
      nextState.submitterNotifiedAt = at;
    }

    if (input.automatic && managerEscalationDue(requestedAt, nextState.managerNotifiedAt, input.now, input.holidays)) {
      const managers = await lineManagersForDocument(input.connection, doc.ownerId, doc.department);
      const outstandingIds = new Set(steps.map((step) => step.approverId.toLowerCase()));
      const intro = `${doc.title} has been waiting for a decision for more than 7 working days. It is waiting on ${waitingNames.join(', ')}.`;
      for (const manager of managers) {
        if (manager.code.toLowerCase() === doc.ownerId.toLowerCase() || outstandingIds.has(manager.code.toLowerCase())) continue;
        if (manager.email) {
          const email: OutboxEmail = {
            id: newId('e'),
            at,
            to: manager.email,
            toName: manager.name,
            recipientId: manager.code,
            subject: `Overdue approval: ${doc.title}`,
            body: `Dear ${manager.name},\n\n${intro}\n\nReference: ${doc.ref}`,
            link: `/document-management/documents/${doc.id}`,
            docId: doc.id,
            headline: 'Approval overdue',
            intro,
            tone: 'warning',
            statusBadge: 'Overdue',
            details: detailRows(doc, [
              { label: 'Submitter', value: ownerName },
              { label: 'Waiting on', value: waitingNames.join(', ') },
            ]),
            actionLabel: 'Open document',
            delivery: 'queued',
          };
          await insertEmail(tx, email);
          emails.push(email);
        }
        await insertNote(tx, { id: newId('n'), userId: manager.code, at, docId: doc.id, message: intro, read: false });
      }
      await insertAudit(tx, {
        id: newId('a'),
        at,
        actorId: 'system',
        action: 'reminder_sent',
        docId: doc.id,
        docRef: doc.ref,
        detail: `Line manager told that ${doc.ref} has waited more than 7 working days.`,
      });
      nextState.managerNotifiedAt = at;
    }

    await writeReminderRow(tx, doc.id, round, stage, nextState);
    await tx.commit();
    result = { reminded: shouldRemind ? waitingNames : [], lastReminderAt: nextState.lastRemindedAt || at, emails: emails.length };
  } catch (error) {
    await tx.rollback().catch(() => undefined);
    throw error;
  }
  await sendQueued(input.connection, emails);
  return result;
}

export async function sendManualDocumentReminder(actor: DocumentActor, documentId: string) {
  const access = documentAccess(actor.permissions, actor.isGlobalAdmin);
  if (!access.enter) throw new DocumentRuleError(403, 'You cannot open Document Management.');
  const { connection, me } = await documentActorProfile(actor);
  const doc = await readStoredDocument(connection, text(documentId, 40));
  if (!doc) throw new DocumentRuleError(404, 'Document not found.');
  if (!canView(doc, me) || !canRemind(doc, me)) throw new DocumentRuleError(403, 'You cannot send a reminder for this document.');
  const holidays = await holidaySet();
  const result = await applyReminder({
    connection,
    documentId: doc.id,
    actorId: me.id,
    actorName: me.name,
    automatic: false,
    holidays,
    now: new Date(),
  });
  if (!result?.reminded.length) throw new DocumentRuleError(409, 'This document is no longer waiting for a decision.');
  return result;
}

export async function processDueDocumentReminders() {
  const holidays = await holidaySet();
  const now = new Date();
  if (!isWorkingHours(now, holidays)) return { scanned: 0, reminded: 0, skipped: 0, outsideHours: true as const };
  const connection = await ensureDocumentStore();
  const listed = await run(connection, `SELECT [Id] FROM [docctl].[Documents] WHERE [Status] = N'in_review'`);
  let reminded = 0;
  let skipped = 0;
  for (const row of listed.recordset || []) {
    const id = text(row.Id, 40);
    if (!id) continue;
    try {
      const result = await applyReminder({
        connection,
        documentId: id,
        actorId: 'system',
        actorName: 'Document Management',
        automatic: true,
        holidays,
        now,
      });
      if (result?.reminded.length) reminded += 1;
      else skipped += 1;
    } catch (error) {
      skipped += 1;
      console.warn('[document-management] reminder skipped:', error instanceof Error ? error.message : error);
    }
  }
  return { scanned: (listed.recordset || []).length, reminded, skipped, outsideHours: false as const };
}
