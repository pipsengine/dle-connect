import { randomInt, timingSafeEqual } from 'node:crypto';
import sql from 'mssql';
import type { SessionPayload } from '@/lib/auth/session';
import { isSuperActor } from '@/lib/auth/role-delegation';
import { isItDepartmentEmployee } from '@/lib/access/projects-engineering-access';
import { getDleEnterpriseDbPool } from '@/lib/dle-enterprise-db';
import { canonicalDepartmentKey } from '@/lib/it-asset-department';
import { employeeReportsToManager } from '@/lib/reporting-manager-match';
import { documentAccess } from '@/lib/auth/document-portal-access';
import { deliverDocumentEmail } from '@/lib/document-management/mail';
import { EXTERNAL_LINK_DAYS, externalActor, externalId, hasRole } from '@/app/(document-management)/document-management/lib/meta';
import type {
  AuditEvent,
  DcDocument,
  DcNotification,
  DcState,
  DcUser,
  DocStatus,
  DocVersion,
  OutboxEmail,
  Role,
  ApprovalStep,
  Placement,
  SignMethod,
  UserSignature,
  VersionKind,
  Workflow,
} from '@/app/(document-management)/document-management/lib/types';
import { activeStage, canView, isPdfDoc, linkProblem, outstandingSteps, sourceVersion, workingVersion } from '@/app/(document-management)/document-management/lib/workflow';

const STATUSES = new Set<DocStatus>(['draft', 'in_review', 'changes_requested', 'rejected', 'approved', 'completed']);
const KINDS = new Set<VersionKind>(['original', 'revision', 'converted', 'signed', 'combined']);

export class DocumentRuleError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export type DocumentDelta = {
  documents?: DcDocument[];
  removedDocumentIds?: string[];
  audit?: AuditEvent[];
  notifications?: DcNotification[];
  emails?: OutboxEmail[];
  signatures?: UserSignature[];
  removedSignatureUserIds?: string[];
};

export type DocumentActor = {
  session: SessionPayload;
  permissions: string[];
  isGlobalAdmin: boolean;
};

const text = (value: unknown, max = 400) => String(value ?? '').trim().slice(0, max);
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

const SCHEMA_SQL = `
IF OBJECT_ID(N'[docctl].[Documents]', N'U') IS NULL
CREATE TABLE [docctl].[Documents] (
  [Id] nvarchar(40) NOT NULL CONSTRAINT [PK_docctl_Documents] PRIMARY KEY,
  [Ref] nvarchar(40) NOT NULL,
  [Title] nvarchar(300) NOT NULL,
  [Description] nvarchar(max) NOT NULL CONSTRAINT [DF_docctl_Documents_Description] DEFAULT N'',
  [Category] nvarchar(80) NOT NULL CONSTRAINT [DF_docctl_Documents_Category] DEFAULT N'',
  [Department] nvarchar(160) NOT NULL CONSTRAINT [DF_docctl_Documents_Department] DEFAULT N'',
  [OwnerId] nvarchar(80) NOT NULL,
  [Status] nvarchar(32) NOT NULL,
  [SourceVersionId] nvarchar(40) NOT NULL,
  [WorkflowJson] nvarchar(max) NULL,
  [CreatedAt] nvarchar(40) NOT NULL,
  [UpdatedAt] nvarchar(40) NOT NULL,
  [SubmittedAt] nvarchar(40) NULL,
  [CompletedAt] nvarchar(40) NULL
);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_docctl_Documents_Ref' AND object_id = OBJECT_ID(N'[docctl].[Documents]'))
  CREATE UNIQUE INDEX [UX_docctl_Documents_Ref] ON [docctl].[Documents] ([Ref]);
IF OBJECT_ID(N'[docctl].[Versions]', N'U') IS NULL
CREATE TABLE [docctl].[Versions] (
  [Id] nvarchar(40) NOT NULL CONSTRAINT [PK_docctl_Versions] PRIMARY KEY,
  [DocumentId] nvarchar(40) NOT NULL,
  [Number] int NOT NULL,
  [Kind] nvarchar(20) NOT NULL,
  [FileName] nvarchar(260) NOT NULL,
  [MimeType] nvarchar(160) NOT NULL,
  [SizeBytes] bigint NOT NULL,
  [CreatedAt] nvarchar(40) NOT NULL,
  [CreatedBy] nvarchar(80) NOT NULL,
  [Round] int NOT NULL,
  [BasedOn] int NULL,
  [Note] nvarchar(500) NULL
);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_docctl_Versions_Document' AND object_id = OBJECT_ID(N'[docctl].[Versions]'))
  CREATE INDEX [IX_docctl_Versions_Document] ON [docctl].[Versions] ([DocumentId], [Number]);
IF OBJECT_ID(N'[docctl].[Files]', N'U') IS NULL
CREATE TABLE [docctl].[Files] (
  [VersionId] nvarchar(40) NOT NULL CONSTRAINT [PK_docctl_Files] PRIMARY KEY,
  [FileName] nvarchar(260) NOT NULL,
  [MimeType] nvarchar(160) NOT NULL,
  [Content] varbinary(max) NOT NULL,
  [UpdatedAt] nvarchar(40) NOT NULL
);
IF OBJECT_ID(N'[docctl].[Audit]', N'U') IS NULL
CREATE TABLE [docctl].[Audit] (
  [Id] nvarchar(40) NOT NULL CONSTRAINT [PK_docctl_Audit] PRIMARY KEY,
  [At] nvarchar(40) NOT NULL,
  [ActorId] nvarchar(200) NOT NULL,
  [ActionName] nvarchar(40) NOT NULL,
  [DocumentId] nvarchar(40) NULL,
  [DocRef] nvarchar(40) NULL,
  [VersionNumber] int NULL,
  [Detail] nvarchar(max) NOT NULL
);
IF OBJECT_ID(N'[docctl].[Notifications]', N'U') IS NULL
CREATE TABLE [docctl].[Notifications] (
  [Id] nvarchar(40) NOT NULL CONSTRAINT [PK_docctl_Notifications] PRIMARY KEY,
  [UserId] nvarchar(80) NOT NULL,
  [At] nvarchar(40) NOT NULL,
  [DocumentId] nvarchar(40) NOT NULL,
  [Message] nvarchar(500) NOT NULL,
  [IsRead] bit NOT NULL
);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_docctl_Notifications_User' AND object_id = OBJECT_ID(N'[docctl].[Notifications]'))
  CREATE INDEX [IX_docctl_Notifications_User] ON [docctl].[Notifications] ([UserId], [At]);
IF OBJECT_ID(N'[docctl].[Signatures]', N'U') IS NULL
CREATE TABLE [docctl].[Signatures] (
  [UserId] nvarchar(80) NOT NULL CONSTRAINT [PK_docctl_Signatures] PRIMARY KEY,
  [DataUrl] nvarchar(max) NOT NULL,
  [Method] nvarchar(20) NOT NULL,
  [UpdatedAt] nvarchar(40) NOT NULL
);
IF OBJECT_ID(N'[docctl].[Emails]', N'U') IS NULL
CREATE TABLE [docctl].[Emails] (
  [Id] nvarchar(40) NOT NULL CONSTRAINT [PK_docctl_Emails] PRIMARY KEY,
  [At] nvarchar(40) NOT NULL,
  [ToAddress] nvarchar(200) NOT NULL,
  [ToName] nvarchar(160) NOT NULL,
  [Subject] nvarchar(300) NOT NULL,
  [Body] nvarchar(max) NOT NULL,
  [LinkUrl] nvarchar(500) NULL,
  [DocumentId] nvarchar(40) NULL
);
`;

const EMAIL_COLUMNS_SQL = `
IF COL_LENGTH(N'docctl.Emails', N'DetailJson') IS NULL ALTER TABLE [docctl].[Emails] ADD [DetailJson] nvarchar(max) NULL;
IF COL_LENGTH(N'docctl.Emails', N'DeliveryStatus') IS NULL ALTER TABLE [docctl].[Emails] ADD [DeliveryStatus] nvarchar(20) NULL;
IF COL_LENGTH(N'docctl.Emails', N'DeliveryError') IS NULL ALTER TABLE [docctl].[Emails] ADD [DeliveryError] nvarchar(500) NULL;
IF COL_LENGTH(N'docctl.Emails', N'SentAt') IS NULL ALTER TABLE [docctl].[Emails] ADD [SentAt] nvarchar(40) NULL;
`;

const REMINDER_TABLE_SQL = `
IF OBJECT_ID(N'[docctl].[ReminderState]', N'U') IS NULL
CREATE TABLE [docctl].[ReminderState] (
  [DocumentId] nvarchar(40) NOT NULL,
  [Round] int NOT NULL,
  [Stage] int NOT NULL,
  [LastRemindedAt] nvarchar(40) NULL,
  [ReminderCount] int NOT NULL CONSTRAINT [DF_docctl_ReminderState_Count] DEFAULT 0,
  [SubmitterNotifiedAt] nvarchar(40) NULL,
  [ManagerNotifiedAt] nvarchar(40) NULL,
  CONSTRAINT [PK_docctl_ReminderState] PRIMARY KEY ([DocumentId], [Round], [Stage])
);
`;

let schemaReady = false;

const sqlErrorNumber = (error: unknown) => {
  if (!error || typeof error !== 'object') return 0;
  const value = (error as { number?: unknown }).number;
  return typeof value === 'number' ? value : 0;
};

type SqlInput = [string, sql.ISqlTypeFactoryWithNoParams | sql.ISqlTypeWithLength | sql.ISqlTypeWithPrecisionScale | sql.ISqlType, unknown];

const run = async (tx: sql.Transaction | sql.ConnectionPool, query: string, inputs: SqlInput[] = []) => {
  const request = new sql.Request(tx as sql.ConnectionPool);
  for (const [name, type, value] of inputs) request.input(name, type as never, value as never);
  return request.query(query);
};

async function pool() {
  const connected = await getDleEnterpriseDbPool();
  if (!connected) throw new DocumentRuleError(503, 'DLE Enterprise database is not available.');
  if (!schemaReady) {
    await connected.request().query(`IF NOT EXISTS (SELECT 1 FROM sys.schemas WHERE name = N'docctl') EXEC(N'CREATE SCHEMA [docctl]');`);
    await connected.request().query(SCHEMA_SQL);
    await connected.request().query(EMAIL_COLUMNS_SQL);
    await connected.request().query(REMINDER_TABLE_SQL);
    schemaReady = true;
  }
  return connected;
}

function seesEverything(department: string, actor: DocumentActor) {
  if (actor.isGlobalAdmin || isSuperActor(actor.session)) return true;
  if (actor.permissions.includes('*') || actor.permissions.includes('page.document-management.company.view') || actor.permissions.includes('page.document-management.company.*')) return true;
  const departments = [department, text(actor.session.department, 160)].filter(Boolean);
  return departments.some((value) => canonicalDepartmentKey(value) === 'information technology' || isItDepartmentEmployee({ department: value, isGlobalAdmin: false, roles: [], permissions: [] }));
}

function portalRoles(department: string, actor: DocumentActor): Role[] {
  const roles: Role[] = ['submitter', 'approver'];
  if (seesEverything(department, actor)) roles.push('admin', 'auditor');
  return roles;
}

type Person = {
  code: string;
  name: string;
  jobTitle: string;
  designation: string;
  department: string;
  email: string;
  reportingManager: string;
  functionalManager: string;
  departmentHead: string;
};

const ACTIVE_EMPLOYEE_FILTER = `
  ISNULL(v.employee_code, N'') <> N''
  AND ISNULL(v.full_name, N'') <> N''
  AND ISNULL(v.employment_status, N'') NOT LIKE N'%terminated%'
  AND ISNULL(v.employment_status, N'') NOT LIKE N'%inactive%'
  AND ISNULL(v.employment_status, N'') NOT LIKE N'%resigned%'
  AND ISNULL(v.employment_status, N'') NOT LIKE N'%retired%'
  AND ISNULL(v.employment_status, N'') NOT LIKE N'%exited%'
  AND ISNULL(v.employment_status, N'') NOT LIKE N'%deceased%'
`;

let peopleCache: { at: number; people: Person[] } | null = null;

async function readPeople(connection: sql.ConnectionPool): Promise<Person[]> {
  if (peopleCache && Date.now() - peopleCache.at < 60_000) return peopleCache.people;
  try {
    const result = await connection.request().query(`
      SELECT TOP 5000
        LTRIM(RTRIM(v.employee_code)) AS employee_code,
        LTRIM(RTRIM(v.full_name)) AS full_name,
        LTRIM(RTRIM(ISNULL(v.job_title, N''))) AS job_title,
        LTRIM(RTRIM(ISNULL(v.designation, N''))) AS designation,
        LTRIM(RTRIM(ISNULL(v.department, N''))) AS department,
        LTRIM(RTRIM(ISNULL(v.official_email, N''))) AS official_email,
        LTRIM(RTRIM(ISNULL(v.reporting_manager, N''))) AS reporting_manager,
        LTRIM(RTRIM(ISNULL(j.functional_manager, N''))) AS functional_manager,
        LTRIM(RTRIM(ISNULL(j.department_head, N''))) AS department_head
      FROM [hris].[EmployeeMasterView] v
      LEFT JOIN [hris].[EmployeeJobInfo] j ON j.employee_id = v.employee_id
      WHERE ${ACTIVE_EMPLOYEE_FILTER}
      ORDER BY v.full_name
    `);
    const people = (result.recordset || []).map((row) => ({
      code: text(row.employee_code, 80),
      name: text(row.full_name, 160),
      jobTitle: text(row.job_title, 160),
      designation: text(row.designation, 160),
      department: text(row.department, 160),
      email: text(row.official_email, 200).toLowerCase(),
      reportingManager: text(row.reporting_manager, 250),
      functionalManager: text(row.functional_manager, 250),
      departmentHead: text(row.department_head, 250),
    })).filter((row) => row.code && row.name);
    peopleCache = { at: Date.now(), people };
    return people;
  } catch (error) {
    console.warn('[document-management] employee directory unavailable:', error instanceof Error ? error.message : error);
    return [];
  }
}

function departmentsManagedBy(person: Person, people: Person[], supervisorDepartments: Map<string, string[]>) {
  const departments = new Set<string>();
  for (const other of people) {
    if (same(other.code, person.code) || !other.department) continue;
    const reports = employeeReportsToManager(
      { managerName: other.reportingManager, functionalManager: other.functionalManager, departmentHead: other.departmentHead },
      { fullName: person.name, employeeCode: person.code, employeeId: person.code },
    );
    if (reports) departments.add(other.department);
  }
  for (const department of supervisorDepartments.get(person.code.toLowerCase()) || []) departments.add(department);
  return [...departments].sort((a, b) => a.localeCompare(b));
}

async function readSupervisorDepartments(connection: sql.ConnectionPool) {
  const bySupervisor = new Map<string, string[]>();
  try {
    const result = await connection.request().query(`
      SELECT DISTINCT
        LTRIM(RTRIM(s.supervisor_employee_code)) AS supervisor_code,
        LTRIM(RTRIM(ISNULL(v.department, N''))) AS department
      FROM [hris].[SupervisorEmployeeAssignments] s
      LEFT JOIN [hris].[EmployeeMasterView] v ON v.employee_code = s.employee_code
      WHERE ISNULL(s.matched_status, N'') <> N'Unresolved'
        AND ISNULL(s.supervisor_employee_code, N'') <> N''
        AND ISNULL(v.department, N'') <> N''
    `);
    for (const row of result.recordset || []) {
      const code = text(row.supervisor_code, 80).toLowerCase();
      const department = text(row.department, 160);
      if (!code || !department) continue;
      const list = bySupervisor.get(code) || [];
      if (!list.some((item) => item.toLowerCase() === department.toLowerCase())) list.push(department);
      bySupervisor.set(code, list);
    }
  } catch (error) {
    console.warn('[document-management] supervisor assignments unavailable:', error instanceof Error ? error.message : error);
  }
  return bySupervisor;
}

let actorCache: { key: string; at: number; me: DcUser; directory: DcUser[] } | null = null;

export async function documentActorProfile(actor: DocumentActor) {
  const connection = await pool();
  const company = actor.permissions.includes('*') || actor.permissions.includes('page.document-management.company.view') ? 1 : 0;
  const key = `${text(actor.session.employeeCode, 80).toLowerCase()}|${text(actor.session.sub, 80)}|${actor.isGlobalAdmin ? 1 : 0}|${company}`;
  if (actorCache && actorCache.key === key && Date.now() - actorCache.at < 60_000) {
    return { connection, me: actorCache.me, directory: actorCache.directory };
  }
  const people = await readPeople(connection);
  const supervisorDepartments = await readSupervisorDepartments(connection);
  const code = text(actor.session.employeeCode, 80);
  const match = people.find((person) => same(person.code, code));
  const id = match?.code || code || `user:${text(actor.session.sub, 60) || 'session'}`;
  const department = match?.department || text(actor.session.department, 160);
  const managedDepartments = match ? departmentsManagedBy(match, people, supervisorDepartments) : (supervisorDepartments.get(id.toLowerCase()) || []);
  const me: DcUser = {
    id,
    name: match?.name || text(actor.session.fullName, 160) || 'DLE user',
    designation: match?.designation || match?.jobTitle || '',
    jobTitle: match?.jobTitle || match?.designation || '',
    department,
    email: match?.email || '',
    roles: portalRoles(department, actor),
    managedDepartments,
  };
  const directory = people.map((person): DcUser => ({
    id: person.code,
    name: person.name,
    designation: person.designation || person.jobTitle,
    jobTitle: person.jobTitle || person.designation,
    department: person.department,
    email: person.email,
    roles: same(person.code, me.id) ? me.roles : ['submitter', 'approver'],
    managedDepartments: same(person.code, me.id) ? me.managedDepartments : undefined,
  }));
  if (!directory.some((user) => same(user.id, me.id))) directory.unshift(me);
  directory.sort((a, b) => a.name.localeCompare(b.name));
  actorCache = { key, at: Date.now(), me, directory };
  return { connection, me, directory };
}

function asStatus(value: unknown): DocStatus {
  const status = text(value, 32) as DocStatus;
  return STATUSES.has(status) ? status : 'draft';
}

function parseWorkflow(value: unknown): Workflow | null {
  if (!value) return null;
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    if (!parsed || !Array.isArray(parsed.steps)) return null;
    return parsed as Workflow;
  } catch {
    return null;
  }
}

function mapVersion(row: Record<string, unknown>): DocVersion {
  const basedOn = row.BasedOn == null ? undefined : Number(row.BasedOn);
  const note = text(row.Note, 500);
  const kind = text(row.Kind, 20) as VersionKind;
  return {
    id: text(row.Id, 40),
    number: Number(row.Number) || 0,
    kind: KINDS.has(kind) ? kind : 'original',
    fileName: text(row.FileName, 260),
    mimeType: text(row.MimeType, 160) || 'application/octet-stream',
    size: Number(row.SizeBytes) || 0,
    createdAt: text(row.CreatedAt, 40),
    createdBy: text(row.CreatedBy, 80),
    round: Number(row.Round) || 1,
    basedOn: Number.isFinite(basedOn) ? basedOn : undefined,
    note: note || undefined,
  };
}

function mapDocument(row: Record<string, unknown>, versions: DocVersion[]): DcDocument {
  const submittedAt = text(row.SubmittedAt, 40);
  const completedAt = text(row.CompletedAt, 40);
  return {
    id: text(row.Id, 40),
    ref: text(row.Ref, 40),
    title: text(row.Title, 300),
    description: String(row.Description ?? ''),
    category: text(row.Category, 80),
    department: text(row.Department, 160),
    ownerId: text(row.OwnerId, 80),
    status: asStatus(row.Status),
    versions,
    sourceVersionId: text(row.SourceVersionId, 40),
    workflow: parseWorkflow(row.WorkflowJson),
    createdAt: text(row.CreatedAt, 40),
    updatedAt: text(row.UpdatedAt, 40),
    submittedAt: submittedAt || undefined,
    completedAt: completedAt || undefined,
  };
}

async function readState(connection: sql.ConnectionPool, me: DcUser): Promise<DcState> {
  const [documents, versions, audit, notifications, emails, signatures, reminders] = await Promise.all([
    run(connection, `SELECT * FROM [docctl].[Documents]`),
    run(connection, `SELECT * FROM [docctl].[Versions] ORDER BY [Number]`),
    run(connection, `SELECT * FROM [docctl].[Audit] ORDER BY [At] DESC`),
    run(connection, `SELECT * FROM [docctl].[Notifications] WHERE [UserId] = @userId ORDER BY [At] DESC`, [['userId', sql.NVarChar(80), me.id]]),
    run(connection, `SELECT * FROM [docctl].[Emails] ORDER BY [At] DESC`),
    run(connection, `SELECT [UserId], [DataUrl], [Method], [UpdatedAt] FROM [docctl].[Signatures] WHERE [UserId] = @userId`, [['userId', sql.NVarChar(80), me.id]]),
    run(connection, `SELECT [DocumentId], [Round], [Stage], [LastRemindedAt], [ReminderCount] FROM [docctl].[ReminderState]`),
  ]);
  const byDocument = new Map<string, DocVersion[]>();
  for (const row of versions.recordset || []) {
    const version = mapVersion(row);
    const documentId = text(row.DocumentId, 40);
    const list = byDocument.get(documentId) || [];
    list.push(version);
    byDocument.set(documentId, list);
  }
  const reminderByKey = new Map<string, { lastReminderAt?: string; reminderCount: number }>();
  for (const row of (reminders.recordset || []) as Record<string, unknown>[]) {
    reminderByKey.set(`${text(row.DocumentId, 40)}:${Number(row.Round) || 1}:${Number(row.Stage) || 0}`, {
      lastReminderAt: text(row.LastRemindedAt, 40) || undefined,
      reminderCount: Number(row.ReminderCount) || 0,
    });
  }
  const visible = ((documents.recordset || []) as Record<string, unknown>[])
    .map((row) => mapDocument(row, byDocument.get(text(row.Id, 40)) || []))
    .map((doc) => {
      const stage = activeStage(doc);
      const reminder = stage == null || !doc.workflow ? undefined : reminderByKey.get(`${doc.id}:${doc.workflow.round || 1}:${stage}`);
      return reminder ? { ...doc, lastReminderAt: reminder.lastReminderAt, reminderCount: reminder.reminderCount } : doc;
    })
    .filter((doc) => canView(doc, me));
  const visibleIds = new Set(visible.map((doc) => doc.id));
  const seeAll = hasRole(me, 'admin', 'auditor');
  const auditRows = ((audit.recordset || []) as Record<string, unknown>[])
    .map((row): AuditEvent => ({
      id: text(row.Id, 40),
      at: text(row.At, 40),
      actorId: text(row.ActorId, 200),
      action: text(row.ActionName, 40) as AuditEvent['action'],
      docId: text(row.DocumentId, 40) || undefined,
      docRef: text(row.DocRef, 40) || undefined,
      versionNumber: row.VersionNumber == null ? undefined : Number(row.VersionNumber),
      detail: String(row.Detail ?? ''),
    }))
    .filter((event) => seeAll || (event.docId ? visibleIds.has(event.docId) : same(event.actorId, me.id)));
  const signatureRow = signatures.recordset?.[0] as Record<string, unknown> | undefined;
  const signatureMap: Record<string, UserSignature> = {};
  if (signatureRow) {
    const method = text(signatureRow.Method, 20);
    signatureMap[me.id] = {
      userId: me.id,
      dataUrl: String(signatureRow.DataUrl ?? ''),
      method: method === 'upload' || method === 'type' || method === 'draw' ? method : 'draw',
      updatedAt: text(signatureRow.UpdatedAt, 40),
    };
  }
  return {
    documents: visible.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    audit: auditRows,
    notifications: ((notifications.recordset || []) as Record<string, unknown>[]).map((row): DcNotification => ({
      id: text(row.Id, 40),
      userId: me.id,
      at: text(row.At, 40),
      docId: text(row.DocumentId, 40),
      message: text(row.Message, 500),
      read: Boolean(row.IsRead),
    })),
    signatures: signatureMap,
    emails: ((emails.recordset || []) as Record<string, unknown>[])
      .map((row): OutboxEmail => ({
        id: text(row.Id, 40),
        at: text(row.At, 40),
        to: text(row.ToAddress, 200),
        toName: text(row.ToName, 160),
        subject: text(row.Subject, 300),
        body: String(row.Body ?? ''),
        link: text(row.LinkUrl, 500) || undefined,
        docId: text(row.DocumentId, 40) || undefined,
        ...emailTemplate(row.DetailJson),
        ...deliveryOf(row.DeliveryStatus, row.DeliveryError),
      }))
      .filter((email) => seeAll || !email.docId || visibleIds.has(email.docId)),
  };
}

function preserveServerExternalLinks(existing: DcDocument | null, incoming: DcDocument): DcDocument {
  if (!existing?.workflow || !incoming.workflow || existing.status !== 'in_review') return incoming;
  const server = new Map(existing.workflow.steps.map((step) => [step.id, step]));
  return {
    ...incoming,
    workflow: {
      ...incoming.workflow,
      steps: incoming.workflow.steps.map((step) => {
        const current = server.get(step.id);
        if (!current?.external || !step.external || step.decision !== 'pending' || current.decision !== 'pending') return step;
        const serverExp = Date.parse(current.external.expiresAt || '') || 0;
        const clientExp = Date.parse(step.external.expiresAt || '') || 0;
        if (!current.external.token || serverExp < clientExp) return step;
        return {
          ...step,
          external: {
            ...step.external,
            token: current.external.token,
            code: current.external.code,
            invitedAt: current.external.invitedAt,
            expiresAt: current.external.expiresAt,
          },
        };
      }),
    },
  };
}

async function existingDocument(tx: sql.Transaction, id: string): Promise<DcDocument | null> {
  const result = await run(tx, `SELECT * FROM [docctl].[Documents] WHERE [Id] = @id`, [['id', sql.NVarChar(40), id]]);
  const row = result.recordset?.[0] as Record<string, unknown> | undefined;
  return row ? mapDocument(row, []) : null;
}

function canMutate(me: DcUser, existing: DcDocument | null, nextOwnerId: string) {
  if (hasRole(me, 'admin')) return true;
  if (!existing) return same(nextOwnerId, me.id);
  if (same(existing.ownerId, me.id)) return true;
  return !!existing.workflow?.steps.some((step) => same(step.approverId, me.id));
}

async function saveDocument(tx: sql.Transaction, doc: DcDocument) {
  const workflow = doc.workflow ? JSON.stringify(doc.workflow) : null;
  await run(tx, `
    MERGE [docctl].[Documents] AS target
    USING (SELECT @id AS [Id]) AS source ON target.[Id] = source.[Id]
    WHEN MATCHED THEN UPDATE SET
      [Ref] = @ref, [Title] = @title, [Description] = @description, [Category] = @category,
      [Department] = @department, [OwnerId] = @ownerId, [Status] = @status, [SourceVersionId] = @sourceVersionId,
      [WorkflowJson] = @workflow, [CreatedAt] = @createdAt, [UpdatedAt] = @updatedAt,
      [SubmittedAt] = @submittedAt, [CompletedAt] = @completedAt
    WHEN NOT MATCHED THEN INSERT
      ([Id], [Ref], [Title], [Description], [Category], [Department], [OwnerId], [Status], [SourceVersionId], [WorkflowJson], [CreatedAt], [UpdatedAt], [SubmittedAt], [CompletedAt])
    VALUES
      (@id, @ref, @title, @description, @category, @department, @ownerId, @status, @sourceVersionId, @workflow, @createdAt, @updatedAt, @submittedAt, @completedAt);
  `, [
    ['id', sql.NVarChar(40), text(doc.id, 40)],
    ['ref', sql.NVarChar(40), text(doc.ref, 40)],
    ['title', sql.NVarChar(300), text(doc.title, 300)],
    ['description', sql.NVarChar(sql.MAX), String(doc.description ?? '').slice(0, 8000)],
    ['category', sql.NVarChar(80), text(doc.category, 80)],
    ['department', sql.NVarChar(160), text(doc.department, 160)],
    ['ownerId', sql.NVarChar(80), text(doc.ownerId, 80)],
    ['status', sql.NVarChar(32), asStatus(doc.status)],
    ['sourceVersionId', sql.NVarChar(40), text(doc.sourceVersionId, 40)],
    ['workflow', sql.NVarChar(sql.MAX), workflow],
    ['createdAt', sql.NVarChar(40), text(doc.createdAt, 40)],
    ['updatedAt', sql.NVarChar(40), text(doc.updatedAt, 40)],
    ['submittedAt', sql.NVarChar(40), doc.submittedAt ? text(doc.submittedAt, 40) : null],
    ['completedAt', sql.NVarChar(40), doc.completedAt ? text(doc.completedAt, 40) : null],
  ]);
  const previous = await run(tx, `SELECT [Id] FROM [docctl].[Versions] WHERE [DocumentId] = @id`, [['id', sql.NVarChar(40), text(doc.id, 40)]]);
  const keep = new Set((doc.versions || []).map((version) => text(version.id, 40)));
  for (const row of previous.recordset || []) {
    const versionId = text(row.Id, 40);
    if (keep.has(versionId)) continue;
    await run(tx, `DELETE FROM [docctl].[Files] WHERE [VersionId] = @versionId`, [['versionId', sql.NVarChar(40), versionId]]);
  }
  await run(tx, `DELETE FROM [docctl].[Versions] WHERE [DocumentId] = @id`, [['id', sql.NVarChar(40), text(doc.id, 40)]]);
  for (const version of doc.versions || []) {
    await run(tx, `
      INSERT INTO [docctl].[Versions]
        ([Id], [DocumentId], [Number], [Kind], [FileName], [MimeType], [SizeBytes], [CreatedAt], [CreatedBy], [Round], [BasedOn], [Note])
      VALUES
        (@id, @documentId, @number, @kind, @fileName, @mimeType, @size, @createdAt, @createdBy, @round, @basedOn, @note)
    `, [
      ['id', sql.NVarChar(40), text(version.id, 40)],
      ['documentId', sql.NVarChar(40), text(doc.id, 40)],
      ['number', sql.Int, Number(version.number) || 0],
      ['kind', sql.NVarChar(20), KINDS.has(version.kind) ? version.kind : 'original'],
      ['fileName', sql.NVarChar(260), text(version.fileName, 260) || 'document'],
      ['mimeType', sql.NVarChar(160), text(version.mimeType, 160) || 'application/octet-stream'],
      ['size', sql.BigInt, Number(version.size) || 0],
      ['createdAt', sql.NVarChar(40), text(version.createdAt, 40)],
      ['createdBy', sql.NVarChar(80), text(version.createdBy, 80)],
      ['round', sql.Int, Number(version.round) || 1],
      ['basedOn', sql.Int, version.basedOn == null ? null : Number(version.basedOn)],
      ['note', sql.NVarChar(500), version.note ? text(version.note, 500) : null],
    ]);
  }
}

async function deleteDocument(tx: sql.Transaction, id: string) {
  const versions = await run(tx, `SELECT [Id] FROM [docctl].[Versions] WHERE [DocumentId] = @id`, [['id', sql.NVarChar(40), id]]);
  for (const row of versions.recordset || []) {
    await run(tx, `DELETE FROM [docctl].[Files] WHERE [VersionId] = @versionId`, [['versionId', sql.NVarChar(40), text(row.Id, 40)]]);
  }
  await run(tx, `DELETE FROM [docctl].[Versions] WHERE [DocumentId] = @id`, [['id', sql.NVarChar(40), id]]);
  await run(tx, `DELETE FROM [docctl].[Notifications] WHERE [DocumentId] = @id`, [['id', sql.NVarChar(40), id]]);
  await run(tx, `DELETE FROM [docctl].[Documents] WHERE [Id] = @id`, [['id', sql.NVarChar(40), id]]);
}

export async function loadDocumentWorkspace(actor: DocumentActor) {
  const { connection, me, directory } = await documentActorProfile(actor);
  const state = await readState(connection, me);
  return { state, me, directory, access: documentAccess(actor.permissions, actor.isGlobalAdmin) };
}

function requireAccess(allowed: boolean, message: string) {
  if (!allowed) throw new DocumentRuleError(403, message);
}

function emailTemplate(value: unknown): Pick<OutboxEmail, 'headline' | 'intro' | 'tone' | 'statusBadge' | 'details' | 'note' | 'actionLabel' | 'attachmentVersionId'> {
  if (!value) return {};
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    if (!parsed || typeof parsed !== 'object') return {};
    const row = parsed as Record<string, unknown>;
    const tone = text(row.tone, 20);
    const details = Array.isArray(row.details)
      ? row.details
          .map((item) => {
            const detail = item as { label?: unknown; value?: unknown };
            return { label: text(detail.label, 80), value: text(detail.value, 500) };
          })
          .filter((item) => item.label && item.value)
          .slice(0, 12)
      : undefined;
    return {
      headline: text(row.headline, 200) || undefined,
      intro: text(row.intro, 2000) || undefined,
      tone: tone === 'info' || tone === 'success' || tone === 'warning' || tone === 'danger' || tone === 'neutral' ? tone : undefined,
      statusBadge: text(row.statusBadge, 80) || undefined,
      details,
      note: text(row.note, 500) || undefined,
      actionLabel: text(row.actionLabel, 80) || undefined,
      attachmentVersionId: text(row.attachmentVersionId, 40) || undefined,
    };
  } catch {
    return {};
  }
}

function deliveryOf(status: unknown, error: unknown): Pick<OutboxEmail, 'delivery' | 'deliveryError'> {
  const value = text(status, 20);
  if (value !== 'queued' && value !== 'sent' && value !== 'failed') return {};
  const deliveryError = text(error, 500);
  return { delivery: value, deliveryError: deliveryError || undefined };
}

function templateJson(email: OutboxEmail) {
  return JSON.stringify({
    headline: email.headline || '',
    intro: email.intro || '',
    tone: email.tone || 'info',
    statusBadge: email.statusBadge || '',
    details: (email.details || []).slice(0, 12),
    note: email.note || '',
    actionLabel: email.actionLabel || '',
    attachmentVersionId: email.attachmentVersionId || '',
  });
}

async function completionAttachment(connection: sql.ConnectionPool, email: OutboxEmail) {
  const versionId = text(email.attachmentVersionId, 40);
  const documentId = text(email.docId, 40);
  if (!versionId || !documentId) return null;
  const result = await run(connection, `
    SELECT v.[FileName] AS VersionName, f.[FileName], f.[MimeType], f.[Content]
    FROM [docctl].[Files] f
    INNER JOIN [docctl].[Versions] v ON v.[Id] = f.[VersionId]
    WHERE f.[VersionId] = @versionId AND v.[DocumentId] = @documentId
  `, [
    ['versionId', sql.NVarChar(40), versionId],
    ['documentId', sql.NVarChar(40), documentId],
  ]);
  const row = result.recordset?.[0] as { VersionName?: string; FileName?: string; MimeType?: string; Content?: Buffer } | undefined;
  if (!row?.Content?.length) return null;
  const versionName = text(row.VersionName, 260);
  const storedName = text(row.FileName, 260);
  const mime = text(row.MimeType, 160).toLowerCase();
  const named = [versionName, storedName].find((name) => name.toLowerCase().endsWith('.pdf')) || '';
  if (!named && mime !== 'application/pdf') return null;
  return {
    filename: named || `${(versionName || 'document').replace(/\.[^.]+$/, '') || 'document'}.pdf`,
    contentType: 'application/pdf',
    content: Buffer.isBuffer(row.Content) ? row.Content : Buffer.from(row.Content),
  };
}

export type EmailDeliveryResult = { id: string; delivery: 'sent' | 'failed'; deliveryError?: string };
export type DocumentSaveResult = { deliveries: EmailDeliveryResult[]; refs: Record<string, string> };

/** Next reference for this year, locked so two uploads cannot take the same number. */
async function allocateDocumentRef(tx: sql.Transaction) {
  const year = new Date().getFullYear();
  const prefix = `DLE-DC-${year}-`;
  const result = await run(tx, `SELECT [Ref] FROM [docctl].[Documents] WITH (TABLOCKX, HOLDLOCK)`);
  let max = 0;
  for (const row of result.recordset || []) {
    const ref = text(row.Ref, 40);
    if (!ref.startsWith(prefix)) continue;
    const value = Number(ref.slice(prefix.length));
    if (Number.isInteger(value) && value > max) max = value;
  }
  return `${prefix}${String(max + 1).padStart(4, '0')}`;
}

function replaceRef(value: string, from: string, to: string) {
  if (!from || from === to || !value.includes(from)) return value;
  return value.split(from).join(to);
}

export async function applyDocumentDelta(actor: DocumentActor, delta: DocumentDelta): Promise<DocumentSaveResult> {
  const access = documentAccess(actor.permissions, actor.isGlobalAdmin);
  for (const event of delta.audit || []) {
    if ((event.action === 'uploaded' || event.action === 'revision_uploaded') && !access.upload) requireAccess(false, 'You cannot upload documents.');
    if ((event.action === 'approved' || event.action === 'signed') && !access.approve) requireAccess(false, 'You cannot approve or sign documents.');
    if ((event.action === 'rejected' || event.action === 'changes_requested') && !access.reject) requireAccess(false, 'You cannot reject a document or send it back.');
  }
  if ((delta.signatures || []).length && !access.signatures && !access.approve) requireAccess(false, 'You cannot change a saved signature.');
  const { connection, me } = await documentActorProfile(actor);
  const tx = new sql.Transaction(connection);
  await tx.begin();
  const pendingEmails: OutboxEmail[] = [];
  const refs: Record<string, string> = {};
  const clientRefs = new Map<string, string>();
  try {
    for (const id of (delta.removedDocumentIds || []).slice(0, 50)) {
      const existing = await existingDocument(tx, text(id, 40));
      if (!existing) continue;
      if (!hasRole(me, 'admin') && (!same(existing.ownerId, me.id) || existing.status !== 'draft')) {
        throw new DocumentRuleError(403, 'Only the owner can delete a draft.');
      }
      await deleteDocument(tx, existing.id);
    }
    for (const doc of (delta.documents || []).slice(0, 40)) {
      if (!doc?.id || !doc.title) throw new DocumentRuleError(400, 'A document needs an id and a title.');
      const existing = await existingDocument(tx, text(doc.id, 40));
      if (!existing && !access.upload) throw new DocumentRuleError(403, 'You cannot upload documents.');
      const ownerId = existing ? text(doc.ownerId, 80) : me.id;
      if (!canMutate(me, existing, ownerId)) throw new DocumentRuleError(403, 'You cannot change this document.');
      const id = text(doc.id, 40);
      // The browser only sees the documents this person may open, so it cannot choose the next reference.
      const ref = existing ? existing.ref : await allocateDocumentRef(tx);
      if (!existing) {
        clientRefs.set(id, text(doc.ref, 40));
        refs[id] = ref;
      }
      await saveDocument(tx, preserveServerExternalLinks(existing, { ...doc, ownerId, id, ref }));
    }
    for (const event of (delta.audit || []).slice(0, 200)) {
      const actorId = event.actorId?.startsWith('ext:') ? text(event.actorId, 200) : me.id;
      const docId = event.docId ? text(event.docId, 40) : '';
      const assigned = docId ? refs[docId] : '';
      const clientRef = docId ? clientRefs.get(docId) || '' : '';
      const docRef = assigned || (event.docRef ? text(event.docRef, 40) : '');
      const detail = assigned ? replaceRef(String(event.detail ?? ''), clientRef, assigned) : String(event.detail ?? '');
      await run(tx, `
        IF NOT EXISTS (SELECT 1 FROM [docctl].[Audit] WHERE [Id] = @id)
        INSERT INTO [docctl].[Audit] ([Id], [At], [ActorId], [ActionName], [DocumentId], [DocRef], [VersionNumber], [Detail])
        VALUES (@id, @at, @actorId, @action, @documentId, @docRef, @versionNumber, @detail)
      `, [
        ['id', sql.NVarChar(40), text(event.id, 40)],
        ['at', sql.NVarChar(40), text(event.at, 40)],
        ['actorId', sql.NVarChar(200), actorId],
        ['action', sql.NVarChar(40), text(event.action, 40)],
        ['documentId', sql.NVarChar(40), docId || null],
        ['docRef', sql.NVarChar(40), docRef || null],
        ['versionNumber', sql.Int, event.versionNumber == null ? null : Number(event.versionNumber)],
        ['detail', sql.NVarChar(sql.MAX), detail.slice(0, 4000)],
      ]);
    }
    for (const note of (delta.notifications || []).slice(0, 200)) {
      await run(tx, `
        MERGE [docctl].[Notifications] AS target
        USING (SELECT @id AS [Id]) AS source ON target.[Id] = source.[Id]
        WHEN MATCHED THEN UPDATE SET [IsRead] = @isRead, [Message] = @message
        WHEN NOT MATCHED THEN INSERT ([Id], [UserId], [At], [DocumentId], [Message], [IsRead])
        VALUES (@id, @userId, @at, @documentId, @message, @isRead);
      `, [
        ['id', sql.NVarChar(40), text(note.id, 40)],
        ['userId', sql.NVarChar(80), text(note.userId, 80)],
        ['at', sql.NVarChar(40), text(note.at, 40)],
        ['documentId', sql.NVarChar(40), text(note.docId, 40)],
        ['message', sql.NVarChar(500), text(note.message, 500)],
        ['isRead', sql.Bit, note.read ? 1 : 0],
      ]);
    }
    for (const email of (delta.emails || []).slice(0, 100)) {
      const id = text(email.id, 40);
      const docId = email.docId ? text(email.docId, 40) : '';
      const assigned = docId ? refs[docId] : '';
      const clientRef = docId ? clientRefs.get(docId) || '' : '';
      const stored = assigned ? {
        ...email,
        subject: replaceRef(String(email.subject ?? ''), clientRef, assigned),
        body: replaceRef(String(email.body ?? ''), clientRef, assigned),
        details: (email.details || []).map((item) => ({ ...item, value: replaceRef(String(item.value ?? ''), clientRef, assigned) })),
      } : email;
      const inserted = await run(tx, `
        INSERT INTO [docctl].[Emails] ([Id], [At], [ToAddress], [ToName], [Subject], [Body], [LinkUrl], [DocumentId], [DetailJson], [DeliveryStatus])
        SELECT @id, @at, @toAddress, @toName, @subject, @body, @link, @documentId, @detailJson, N'queued'
        WHERE NOT EXISTS (SELECT 1 FROM [docctl].[Emails] WHERE [Id] = @id);
        SELECT @@ROWCOUNT AS inserted;
      `, [
        ['id', sql.NVarChar(40), id],
        ['at', sql.NVarChar(40), text(stored.at, 40)],
        ['toAddress', sql.NVarChar(200), text(stored.to, 200)],
        ['toName', sql.NVarChar(160), text(stored.toName, 160)],
        ['subject', sql.NVarChar(300), text(stored.subject, 300)],
        ['body', sql.NVarChar(sql.MAX), String(stored.body ?? '').slice(0, 8000)],
        ['link', sql.NVarChar(500), stored.link ? text(stored.link, 500) : null],
        ['documentId', sql.NVarChar(40), docId || null],
        ['detailJson', sql.NVarChar(sql.MAX), templateJson(stored)],
      ]);
      if (Number(inserted.recordset?.[0]?.inserted) > 0) pendingEmails.push({ ...stored, id });
    }
    for (const signature of (delta.signatures || []).slice(0, 5)) {
      if (!same(signature.userId, me.id)) continue;
      await run(tx, `
        MERGE [docctl].[Signatures] AS target
        USING (SELECT @userId AS [UserId]) AS source ON target.[UserId] = source.[UserId]
        WHEN MATCHED THEN UPDATE SET [DataUrl] = @dataUrl, [Method] = @method, [UpdatedAt] = @updatedAt
        WHEN NOT MATCHED THEN INSERT ([UserId], [DataUrl], [Method], [UpdatedAt]) VALUES (@userId, @dataUrl, @method, @updatedAt);
      `, [
        ['userId', sql.NVarChar(80), me.id],
        ['dataUrl', sql.NVarChar(sql.MAX), String(signature.dataUrl ?? '')],
        ['method', sql.NVarChar(20), text(signature.method, 20) || 'draw'],
        ['updatedAt', sql.NVarChar(40), text(signature.updatedAt, 40)],
      ]);
    }
    for (const userId of delta.removedSignatureUserIds || []) {
      if (!same(String(userId), me.id)) continue;
      await run(tx, `DELETE FROM [docctl].[Signatures] WHERE [UserId] = @userId`, [['userId', sql.NVarChar(80), me.id]]);
    }
    await tx.commit();
  } catch (error) {
    await tx.rollback().catch(() => undefined);
    if (error instanceof DocumentRuleError) throw error;
    if (sqlErrorNumber(error) === 2627 || sqlErrorNumber(error) === 2601) {
      throw new DocumentRuleError(409, 'A document with that reference already exists. Reload and try again.');
    }
    throw error;
  }
  const deliveries: EmailDeliveryResult[] = [];
  for (const email of pendingEmails) {
    let sent = false;
    let reason = 'The approval email could not be sent.';
    try {
      const attachment = email.attachmentVersionId ? await completionAttachment(connection, email) : null;
      const result = await deliverDocumentEmail(email, attachment);
      sent = result.sent;
      reason = result.reason || reason;
    } catch (error) {
      reason = error instanceof Error ? error.message : reason;
    }
    const delivery: EmailDeliveryResult['delivery'] = sent ? 'sent' : 'failed';
    await run(connection, `
      UPDATE [docctl].[Emails]
      SET [DeliveryStatus] = @status, [DeliveryError] = @error, [SentAt] = @sentAt
      WHERE [Id] = @id
    `, [
      ['id', sql.NVarChar(40), text(email.id, 40)],
      ['status', sql.NVarChar(20), delivery],
      ['error', sql.NVarChar(500), sent ? null : text(reason, 500)],
      ['sentAt', sql.NVarChar(40), sent ? new Date().toISOString() : null],
    ]).catch((error) => {
      console.warn('[document-management] could not record email delivery:', error instanceof Error ? error.message : error);
    });
    deliveries.push({ id: text(email.id, 40), delivery, deliveryError: sent ? undefined : reason });
  }
  return { deliveries, refs };
}

async function fileDocument(connection: sql.ConnectionPool, versionId: string) {
  const result = await run(connection, `
    SELECT d.*
    FROM [docctl].[Versions] v
    INNER JOIN [docctl].[Documents] d ON d.[Id] = v.[DocumentId]
    WHERE v.[Id] = @id
  `, [['id', sql.NVarChar(40), versionId]]);
  const row = result.recordset?.[0] as Record<string, unknown> | undefined;
  return row ? mapDocument(row, []) : null;
}

export async function saveDocumentFile(actor: DocumentActor, versionId: string, file: { name: string; type: string; bytes: Buffer }) {
  const access = documentAccess(actor.permissions, actor.isGlobalAdmin);
  if (!access.upload && !access.approve) throw new DocumentRuleError(403, 'You cannot store a document file.');
  if (!file.bytes.length) throw new DocumentRuleError(400, 'The file is empty.');
  if (file.bytes.length > 15 * 1024 * 1024) throw new DocumentRuleError(400, 'Files must be 15 MB or smaller.');
  const { connection } = await documentActorProfile(actor);
  await run(connection, `
    MERGE [docctl].[Files] AS target
    USING (SELECT @id AS [VersionId]) AS source ON target.[VersionId] = source.[VersionId]
    WHEN MATCHED THEN UPDATE SET [FileName] = @fileName, [MimeType] = @mimeType, [Content] = @content, [UpdatedAt] = @updatedAt
    WHEN NOT MATCHED THEN INSERT ([VersionId], [FileName], [MimeType], [Content], [UpdatedAt])
    VALUES (@id, @fileName, @mimeType, @content, @updatedAt);
  `, [
    ['id', sql.NVarChar(40), text(versionId, 40)],
    ['fileName', sql.NVarChar(260), text(file.name, 260) || 'document'],
    ['mimeType', sql.NVarChar(160), text(file.type, 160) || 'application/octet-stream'],
    ['content', sql.VarBinary(sql.MAX), file.bytes],
    ['updatedAt', sql.NVarChar(40), new Date().toISOString()],
  ]);
}

export async function readDocumentFile(actor: DocumentActor, versionId: string) {
  if (!documentAccess(actor.permissions, actor.isGlobalAdmin).enter) throw new DocumentRuleError(403, 'You cannot open Document Management.');
  const { connection, me } = await documentActorProfile(actor);
  const linked = await fileDocument(connection, text(versionId, 40));
  if (linked && !canView(linked, me)) throw new DocumentRuleError(404, 'File not found.');
  const result = await run(connection, `SELECT [FileName], [MimeType], [Content] FROM [docctl].[Files] WHERE [VersionId] = @id`, [['id', sql.NVarChar(40), text(versionId, 40)]]);
  const row = result.recordset?.[0] as { FileName?: string; MimeType?: string; Content?: Buffer } | undefined;
  if (!row?.Content) throw new DocumentRuleError(404, 'File not found.');
  return { fileName: text(row.FileName, 260) || 'document', mimeType: text(row.MimeType, 160) || 'application/octet-stream', content: row.Content };
}

export async function deleteDocumentFiles(actor: DocumentActor, ids: string[]) {
  const access = documentAccess(actor.permissions, actor.isGlobalAdmin);
  if (!access.upload && !access.approve) throw new DocumentRuleError(403, 'You cannot remove a document file.');
  const { connection, me } = await documentActorProfile(actor);
  for (const id of ids.slice(0, 40)) {
    const versionId = text(id, 40);
    if (!versionId) continue;
    const linked = await fileDocument(connection, versionId);
    if (linked && !canView(linked, me)) continue;
    await run(connection, `DELETE FROM [docctl].[Files] WHERE [VersionId] = @id`, [['id', sql.NVarChar(40), versionId]]);
  }
}

export type ExternalSignBrief = {
  ref: string;
  title: string;
  signerName: string;
  requireSignature: boolean;
  placement: Placement | null;
  expiresAt: string;
  fileName: string;
  canPreview: boolean;
};

const externalFailures = new Map<string, { count: number; until: number }>();

const newId = (prefix: string) => `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`.slice(0, 40);
const linkToken = () => randomInt(0, 36 ** 9).toString(36).padStart(9, '0') + randomInt(0, 36 ** 9).toString(36).padStart(9, '0') + randomInt(0, 36 ** 9).toString(36).padStart(9, '0');
const accessCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0');
const shortDate = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

const codesMatch = (expected: string, given: string) => {
  const left = Buffer.from(expected);
  const right = Buffer.from(given);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
};

const assertExternalAttempt = (token: string) => {
  const row = externalFailures.get(token);
  if (row && row.until > Date.now()) throw new DocumentRuleError(429, 'Too many attempts. Wait a few minutes and try again.');
};

const noteExternalFailure = (token: string) => {
  const row = externalFailures.get(token) || { count: 0, until: 0 };
  row.count += 1;
  if (row.count >= 8) {
    row.until = Date.now() + 15 * 60 * 1000;
    row.count = 0;
  }
  externalFailures.set(token, row);
};

async function versionsFor(executor: sql.Transaction | sql.ConnectionPool, documentId: string) {
  const result = await run(executor, `SELECT * FROM [docctl].[Versions] WHERE [DocumentId] = @id ORDER BY [Number]`, [['id', sql.NVarChar(40), documentId]]);
  return ((result.recordset || []) as Record<string, unknown>[]).map((row) => mapVersion(row));
}

async function documentById(executor: sql.Transaction | sql.ConnectionPool, id: string, lock = false) {
  const result = await run(executor, `SELECT * FROM [docctl].[Documents] ${lock ? 'WITH (UPDLOCK, ROWLOCK)' : ''} WHERE [Id] = @id`, [['id', sql.NVarChar(40), id]]);
  const row = result.recordset?.[0] as Record<string, unknown> | undefined;
  if (!row) return null;
  return mapDocument(row, await versionsFor(executor, text(row.Id, 40)));
}

async function findExternal(connection: sql.ConnectionPool, token: string) {
  if (!/^[0-9a-z]{20,40}$/.test(token)) return null;
  const result = await run(connection, `
    SELECT * FROM [docctl].[Documents]
    WHERE [WorkflowJson] LIKE @needle
  `, [['needle', sql.NVarChar(80), `%"token":"${token}"%`]]);
  for (const row of (result.recordset || []) as Record<string, unknown>[]) {
    const doc = mapDocument(row, await versionsFor(connection, text(row.Id, 40)));
    const step = doc.workflow?.steps.find((item) => item.external?.token === token);
    if (step?.external) return { doc, step };
  }
  return null;
}

async function gateExternal(connection: sql.ConnectionPool, token: string, code: string) {
  const hit = await findExternal(connection, token);
  if (!hit) throw new DocumentRuleError(404, 'This link is not valid.');
  assertExternalAttempt(token);
  const given = code.trim();
  const expected = hit.step.external?.code || '';
  if (!/^\d{6}$/.test(given) || !codesMatch(expected, given)) {
    noteExternalFailure(token);
    throw new DocumentRuleError(400, 'That access code is not correct. Check the email you received.');
  }
  externalFailures.delete(token);
  const problem = linkProblem(hit.doc, hit.step);
  if (problem) throw new DocumentRuleError(409, problem);
  return hit;
}

function externalBrief(doc: DcDocument, step: ApprovalStep): ExternalSignBrief {
  const file = workingVersion(doc);
  const preview = isPdfNameFile(file);
  return {
    ref: doc.ref,
    title: doc.title,
    signerName: step.external?.name || step.external?.email || 'Signer',
    requireSignature: step.requireSignature,
    placement: step.placement ?? null,
    expiresAt: step.external?.expiresAt || '',
    fileName: preview ? file.fileName : '',
    canPreview: preview,
  };
}

const isPdfNameFile = (file: DocVersion) => file.fileName.toLowerCase().endsWith('.pdf') || file.mimeType.toLowerCase() === 'application/pdf';

export async function ensureDocumentStore() {
  return pool();
}

export async function readStoredDocument(connection: sql.ConnectionPool | sql.Transaction, id: string, lock = false) {
  return documentById(connection, id, lock);
}

export async function lineManagersForDocument(connection: sql.ConnectionPool, ownerId: string, department: string) {
  const people = await readPeople(connection);
  const supervisorDepartments = await readSupervisorDepartments(connection);
  const owner = people.find((person) => same(person.code, ownerId));
  const found = new Map<string, { code: string; name: string; email: string }>();
  if (owner) {
    for (const person of people) {
      if (same(person.code, owner.code)) continue;
      const reports = employeeReportsToManager(
        { managerName: owner.reportingManager, functionalManager: owner.functionalManager, departmentHead: owner.departmentHead },
        { fullName: person.name, employeeCode: person.code, employeeId: person.code },
      );
      if (reports) found.set(person.code, { code: person.code, name: person.name, email: person.email });
    }
  }
  if (!found.size && department.trim()) {
    const { departmentsMatch } = await import('@/lib/it-asset-department');
    for (const person of people) {
      if (same(person.code, ownerId)) continue;
      const managed = departmentsManagedBy(person, people, supervisorDepartments);
      if (managed.some((item) => departmentsMatch(item, department))) found.set(person.code, { code: person.code, name: person.name, email: person.email });
    }
  }
  return [...found.values()];
}

async function personByCode(connection: sql.ConnectionPool, code: string) {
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

function detailRows(doc: DcDocument, extra: { label: string; value: string }[] = []) {
  return [
    { label: 'Document', value: doc.title },
    { label: 'Reference', value: doc.ref },
    { label: 'Department', value: doc.department || '—' },
    { label: 'Category', value: doc.category || '—' },
    ...extra,
  ];
}

async function insertAudit(tx: sql.Transaction | sql.ConnectionPool, event: AuditEvent) {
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

async function insertNote(tx: sql.Transaction | sql.ConnectionPool, note: DcNotification) {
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
    let reason = 'The approval email could not be sent.';
    try {
      const attachment = email.attachmentVersionId ? await completionAttachment(connection, email) : null;
      const result = await deliverDocumentEmail(email, attachment);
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

/** Checks the private link and access code, then returns only this signing step. */
export async function openExternalSign(token: string, code: string): Promise<ExternalSignBrief> {
  const connection = await pool();
  const hit = await gateExternal(connection, token, code);
  const at = new Date().toISOString();
  const actorId = externalActor(hit.step.external!.name, hit.step.external!.email);
  await insertAudit(connection, {
    id: newId('a'),
    at,
    actorId,
    action: 'external_access',
    docId: hit.doc.id,
    docRef: hit.doc.ref,
    versionNumber: workingVersion(hit.doc).number,
    detail: 'Opened the approval link (access code verified).',
  }).catch((error) => {
    console.warn('[document-management] could not record external access:', error instanceof Error ? error.message : error);
  });
  return externalBrief(hit.doc, hit.step);
}

/** The PDF this link is allowed to sign. No other file on the document is returned. */
export async function readExternalSignFile(token: string, code: string) {
  const connection = await pool();
  const hit = await gateExternal(connection, token, code);
  const version = workingVersion(hit.doc);
  if (!isPdfNameFile(version)) throw new DocumentRuleError(404, 'This document has no PDF to sign.');
  const result = await run(connection, `
    SELECT f.[Content], v.[FileName] AS VersionName, f.[MimeType]
    FROM [docctl].[Files] f
    INNER JOIN [docctl].[Versions] v ON v.[Id] = f.[VersionId]
    WHERE f.[VersionId] = @id AND v.[DocumentId] = @documentId
  `, [
    ['id', sql.NVarChar(40), text(version.id, 40)],
    ['documentId', sql.NVarChar(40), text(hit.doc.id, 40)],
  ]);
  const row = result.recordset?.[0] as { Content?: Buffer; VersionName?: string; MimeType?: string } | undefined;
  if (!row?.Content?.length) throw new DocumentRuleError(404, 'This document has no PDF to sign.');
  const content = Buffer.isBuffer(row.Content) ? row.Content : Buffer.from(row.Content);
  return { fileName: text(row.VersionName, 260) || 'document.pdf', content };
}

export async function submitExternalDecision(input: {
  token: string;
  code: string;
  action: 'approve' | 'reject' | 'changes';
  comment: string;
  method?: string;
  file?: Buffer;
}) {
  const connection = await pool();
  const preview = await gateExternal(connection, input.token, input.code);
  const comment = input.comment.trim().slice(0, 2000);
  if (input.action !== 'approve' && !comment) throw new DocumentRuleError(400, 'Enter a reason.');
  if (input.action === 'approve' && preview.step.requireSignature) {
    if (!input.file?.length) throw new DocumentRuleError(400, 'A signature is required before this document can be approved.');
    if (input.file.length > 15 * 1024 * 1024) throw new DocumentRuleError(400, 'Files must be 15 MB or smaller.');
    if (input.file.subarray(0, 5).toString() !== '%PDF-') throw new DocumentRuleError(400, 'The signed document must be a PDF.');
  }
  const tx = new sql.Transaction(connection);
  await tx.begin();
  const emails: OutboxEmail[] = [];
  let outcome: 'approved' | 'rejected' | 'changes_requested' | 'completed' = input.action === 'changes' ? 'changes_requested' : input.action === 'reject' ? 'rejected' : 'approved';
  try {
    const locked = await documentById(tx, preview.doc.id, true);
    const step = locked?.workflow?.steps.find((item) => item.external?.token === input.token);
    if (!locked || !step?.external || !codesMatch(step.external.code || '', input.code.trim())) throw new DocumentRuleError(409, 'This link is not valid.');
    const problem = linkProblem(locked, step);
    if (problem) throw new DocumentRuleError(409, problem);
    const at = new Date().toISOString();
    const actorId = externalActor(step.external.name, step.external.email);
    const actorName = step.external.name || step.external.email;
    const events: AuditEvent[] = [];
    let signedVersion: DocVersion | null = null;
    if (input.action === 'approve' && input.file?.length && step.requireSignature) {
      const working = workingVersion(locked);
      const method: SignMethod = input.method === 'typed' || input.method === 'upload' || input.method === 'drawn' ? input.method : 'drawn';
      signedVersion = {
        id: newId('v'),
        number: locked.versions.length + 1,
        kind: 'signed',
        fileName: `${sourceVersion(locked).fileName.replace(/\.[^.]+$/, '')}_signed_v${locked.versions.length + 1}.pdf`.slice(0, 260),
        mimeType: 'application/pdf',
        size: input.file.length,
        createdAt: at,
        createdBy: externalId(step.external.email).slice(0, 80),
        round: locked.workflow!.round,
        basedOn: working.number,
      };
      await run(tx, `
        MERGE [docctl].[Files] AS target
        USING (SELECT @id AS [VersionId]) AS source ON target.[VersionId] = source.[VersionId]
        WHEN MATCHED THEN UPDATE SET [FileName] = @fileName, [MimeType] = @mimeType, [Content] = @content, [UpdatedAt] = @updatedAt
        WHEN NOT MATCHED THEN INSERT ([VersionId], [FileName], [MimeType], [Content], [UpdatedAt])
        VALUES (@id, @fileName, @mimeType, @content, @updatedAt);
      `, [
        ['id', sql.NVarChar(40), signedVersion.id],
        ['fileName', sql.NVarChar(260), signedVersion.fileName],
        ['mimeType', sql.NVarChar(160), 'application/pdf'],
        ['content', sql.VarBinary(sql.MAX), input.file],
        ['updatedAt', sql.NVarChar(40), at],
      ]);
      events.push({ id: newId('a'), at, actorId, action: 'signed', docId: locked.id, docRef: locked.ref, versionNumber: signedVersion.number, detail: `Applied ${method} signature on page ${step.placement?.page ?? 1} at the position set by the submitter; signed output v${signedVersion.number} from v${signedVersion.basedOn}.` });
    }
    const decision = input.action === 'approve' ? 'approved' : input.action === 'reject' ? 'rejected' : 'changes_requested';
    const next: DcDocument = {
      ...locked,
      versions: signedVersion ? [...locked.versions, signedVersion] : locked.versions,
      updatedAt: at,
      status: decision === 'approved' ? locked.status : decision,
      workflow: {
        ...locked.workflow!,
        steps: locked.workflow!.steps.map((item) => item.id === step.id ? {
          ...item,
          decision,
          decidedAt: at,
          comment: comment || undefined,
          signature: signedVersion ? { versionId: signedVersion.id, method: (input.method === 'typed' || input.method === 'upload' || input.method === 'drawn' ? input.method : 'drawn'), placement: step.placement ?? { page: 1, x: 0.55, y: 0.75, w: 0.32, h: 0.12 } } : undefined,
        } : item),
      },
    };
    if (decision === 'approved') {
      events.push({ id: newId('a'), at, actorId, action: 'approved', docId: next.id, docRef: next.ref, versionNumber: workingVersion(next).number, detail: comment ? `Approved: ${comment}` : 'Approved.' });
    } else if (decision === 'rejected') {
      events.push({ id: newId('a'), at, actorId, action: 'rejected', docId: next.id, docRef: next.ref, detail: `Rejected: ${comment}` });
    } else {
      events.push({ id: newId('a'), at, actorId, action: 'changes_requested', docId: next.id, docRef: next.ref, detail: `Requested changes: ${comment}` });
    }
    const owner = await personByCode(connection, next.ownerId);
    const notify = async (userId: string, message: string) => {
      const id = text(userId, 80);
      if (!id || id.startsWith('ext:')) return;
      await insertNote(tx, { id: newId('n'), userId: id, at, docId: next.id, message, read: false });
    };
    if (decision !== 'approved') {
      next.status = decision;
      await notify(next.ownerId, decision === 'rejected' ? `${actorName} rejected ${next.title}.` : `${actorName} asked for changes to ${next.title}.`);
      if (owner?.email) {
        emails.push(ownerMail(next, owner, at, {
          subject: decision === 'rejected' ? 'Rejected' : 'Changes requested',
          headline: decision === 'rejected' ? 'Document rejected' : 'Changes requested',
          intro: decision === 'rejected' ? `${actorName} rejected the document.` : `${actorName} asked for changes before approving.`,
          tone: decision === 'rejected' ? 'danger' : 'warning',
          statusBadge: decision === 'rejected' ? 'Rejected' : 'Changes requested',
          comment,
          actorName,
        }));
      }
    } else if (next.workflow!.steps.every((item) => item.decision === 'approved')) {
      const pdf = isPdfDoc(next);
      next.status = pdf ? 'completed' : 'approved';
      next.completedAt = at;
      outcome = pdf ? 'completed' : 'approved';
      const final = workingVersion(next);
      events.push({ id: newId('a'), at, actorId, action: 'completed', docId: next.id, docRef: next.ref, versionNumber: final.number, detail: pdf ? `All approvals complete. Final document v${final.number}.` : 'All approvals complete (no signed output for Word / Excel files).' });
      await notify(next.ownerId, pdf ? `${next.title} is complete. The signed document has been emailed to everyone who signed.` : `${next.title} has been approved.`);
      for (const item of next.workflow!.steps) {
        if (!item.external && item.approverId && item.approverId !== next.ownerId) await notify(item.approverId, pdf ? `${next.title} is complete. The signed document has been emailed to everyone who signed.` : `${next.title} has been approved.`);
      }
      emails.push(...await completionMails(connection, next, actorName, at, final));
    } else {
      await notify(next.ownerId, `${actorName} approved ${next.title}.`);
      if (owner?.email) {
        emails.push(ownerMail(next, owner, at, {
          subject: 'Approved',
          headline: 'Approval recorded',
          intro: `${actorName} approved the document${signedVersion ? ' and signed it' : ''}.`,
          tone: 'success',
          statusBadge: 'Approved',
          comment,
          actorName,
        }));
      }
      emails.push(...await requestNextApprovals(tx, connection, next, at));
    }
    await saveDocument(tx, next);
    for (const event of events) await insertAudit(tx, event);
    for (const email of emails) {
      await insertAudit(tx, { id: newId('a'), at, actorId, action: 'email_sent', docId: next.id, docRef: next.ref, detail: `Email “${email.subject}” queued for ${email.toName}${email.to ? ` <${email.to}>` : ''}.` });
      await insertEmail(tx, email);
    }
    await tx.commit();
  } catch (error) {
    await tx.rollback().catch(() => undefined);
    if (error instanceof DocumentRuleError) throw error;
    throw error;
  }
  await sendQueued(connection, emails);
  return { outcome };
}

function ownerMail(doc: DcDocument, owner: { name: string; email: string; code: string }, at: string, input: { subject: string; headline: string; intro: string; tone: NonNullable<OutboxEmail['tone']>; statusBadge: string; comment: string; actorName: string }): OutboxEmail {
  return {
    id: newId('e'),
    at,
    to: owner.email,
    toName: owner.name,
    recipientId: owner.code,
    subject: `${input.subject}: ${doc.title}`,
    body: `Dear ${owner.name},\n\n${input.intro}\n\nReference: ${doc.ref}${input.comment ? `\n\nComment: ${input.comment}` : ''}`,
    link: `/document-management/documents/${doc.id}`,
    docId: doc.id,
    headline: input.headline,
    intro: input.intro,
    tone: input.tone,
    statusBadge: input.statusBadge,
    details: detailRows(doc, [{ label: 'Updated by', value: input.actorName }, ...(input.comment ? [{ label: 'Comment', value: input.comment }] : [])]),
    actionLabel: 'Open document',
    delivery: 'queued',
  };
}

async function completionMails(connection: sql.ConnectionPool, doc: DcDocument, actorName: string, at: string, final: DocVersion) {
  const pdf = isPdfNameFile(final) ? final : null;
  const intro = pdf ? 'All approvals are complete. The final PDF is attached to this email.' : 'All approvals are complete.';
  const emails: OutboxEmail[] = [];
  const seen = new Set<string>();
  const add = (person: { to: string; toName: string; recipientId?: string }) => {
    const key = (person.recipientId || person.to).trim().toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    emails.push({
      id: newId('e'),
      at,
      to: person.to,
      toName: person.toName,
      recipientId: person.recipientId,
      subject: `${pdf ? 'Completed' : 'Approved'}: ${doc.title}`,
      body: `Dear ${person.toName},\n\n${intro}\n\nReference: ${doc.ref}${pdf ? `\n\nFile: ${pdf.fileName}` : ''}`,
      link: person.recipientId ? `/document-management/documents/${doc.id}` : undefined,
      docId: doc.id,
      headline: pdf ? 'Document approval completed' : 'Document approved',
      intro,
      tone: 'success',
      statusBadge: pdf ? 'Completed' : 'Approved',
      details: detailRows(doc, [{ label: 'Completed by', value: actorName }, ...(pdf ? [{ label: 'Attached file', value: pdf.fileName }] : [])]),
      note: pdf ? 'The final PDF is attached to this email.' : undefined,
      actionLabel: person.recipientId ? 'Open document' : undefined,
      attachmentVersionId: pdf?.id,
      delivery: 'queued',
    });
  };
  const owner = await personByCode(connection, doc.ownerId);
  if (owner?.email) add({ to: owner.email, toName: owner.name, recipientId: owner.code });
  for (const step of doc.workflow?.steps || []) {
    if (step.external?.email) add({ to: step.external.email, toName: step.external.name || step.external.email });
    else if (step.approverId) {
      const approver = await personByCode(connection, step.approverId);
      if (approver?.email) add({ to: approver.email, toName: approver.name, recipientId: approver.code });
    }
  }
  return emails;
}

async function requestNextApprovals(tx: sql.Transaction, connection: sql.ConnectionPool, doc: DcDocument, at: string) {
  const emails: OutboxEmail[] = [];
  const owner = await personByCode(connection, doc.ownerId);
  const requester = owner?.name || 'The submitter';
  const expires = new Date(Date.now() + EXTERNAL_LINK_DAYS * 86_400_000).toISOString();
  for (const step of outstandingSteps(doc)) {
    if (step.requestedAt) continue;
    const sign = step.requireSignature ? 'review and sign' : 'review and approve';
    if (step.external) {
      step.external = {
        ...step.external,
        token: step.external.token || linkToken().slice(0, 28),
        code: step.external.code || accessCode(),
        invitedAt: step.external.invitedAt || at,
        expiresAt: step.external.expiresAt || expires,
      };
      const intro = `${requester} has asked you to ${sign} “${doc.title}”.`;
      emails.push({
        id: newId('e'),
        at,
        to: step.external.email,
        toName: step.external.name,
        subject: `Please ${sign}: ${doc.title}`,
        body: `Dear ${step.external.name},\n\n${intro}\n\nOpen the secure link and enter this access code: ${step.external.code}\n\nThe link expires on ${shortDate(step.external.expiresAt!)}. You do not need an account.`,
        link: `/document-management/external/sign/${step.external.token}`,
        docId: doc.id,
        headline: 'Your approval is requested',
        intro,
        tone: 'info',
        statusBadge: 'Pending approval',
        details: detailRows(doc, [
          { label: 'Requested by', value: requester },
          { label: 'Your action', value: step.requireSignature ? 'Review and sign' : 'Review and approve' },
          { label: 'Access code', value: step.external.code! },
          { label: 'Link expires', value: shortDate(step.external.expiresAt!) },
        ]),
        note: 'Open the secure link and enter the access code. You do not need a DLE Connect account.',
        actionLabel: 'Open approval link',
        delivery: 'queued',
      });
      step.requestedAt = at;
      continue;
    }
    const approver = await personByCode(connection, step.approverId);
    if (!approver) continue;
    const intro = `${requester} has asked you to ${sign} “${doc.title}”.`;
    if (approver.email) {
      emails.push({
        id: newId('e'),
        at,
        to: approver.email,
        toName: approver.name,
        recipientId: approver.code,
        subject: `Approval needed: ${doc.title}`,
        body: `Dear ${approver.name},\n\n${intro}\n\nOpen the document in Document Management to respond.`,
        link: `/document-management/documents/${doc.id}`,
        docId: doc.id,
        headline: 'Approval needed',
        intro,
        tone: 'info',
        statusBadge: 'Pending approval',
        details: detailRows(doc, [
          { label: 'Requested by', value: requester },
          { label: 'Your action', value: step.requireSignature ? 'Review and sign' : 'Review and approve' },
        ]),
        actionLabel: step.requireSignature ? 'Review and sign' : 'Review and approve',
        delivery: 'queued',
      });
    }
    await insertNote(tx, { id: newId('n'), userId: approver.code, at, docId: doc.id, message: `${doc.title} is waiting for your approval.`, read: false });
    step.requestedAt = at;
  }
  return emails;
}
