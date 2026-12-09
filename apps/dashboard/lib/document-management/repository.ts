import sql from 'mssql';
import type { SessionPayload } from '@/lib/auth/session';
import { isSuperActor } from '@/lib/auth/role-delegation';
import { isItDepartmentEmployee } from '@/lib/access/projects-engineering-access';
import { getDleEnterpriseDbPool } from '@/lib/dle-enterprise-db';
import { canonicalDepartmentKey } from '@/lib/it-asset-department';
import { employeeReportsToManager } from '@/lib/reporting-manager-match';
import { deliverDocumentEmail } from '@/lib/document-management/mail';
import { hasRole } from '@/app/(document-management)/document-management/lib/meta';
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
  UserSignature,
  VersionKind,
  Workflow,
} from '@/app/(document-management)/document-management/lib/types';
import { canView } from '@/app/(document-management)/document-management/lib/workflow';

const STATUSES = new Set<DocStatus>(['draft', 'in_review', 'changes_requested', 'rejected', 'approved', 'completed']);
const KINDS = new Set<VersionKind>(['original', 'revision', 'converted', 'signed']);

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
    schemaReady = true;
  }
  return connected;
}

function seesEverything(department: string, actor: DocumentActor) {
  if (actor.isGlobalAdmin || isSuperActor(actor.session)) return true;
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

export async function documentActorProfile(actor: DocumentActor) {
  const connection = await pool();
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
    department,
    email: match?.email || '',
    roles: portalRoles(department, actor),
    managedDepartments,
  };
  const directory = people.map((person): DcUser => ({
    id: person.code,
    name: person.name,
    designation: person.designation || person.jobTitle,
    department: person.department,
    email: person.email,
    roles: same(person.code, me.id) ? me.roles : ['submitter', 'approver'],
    managedDepartments: same(person.code, me.id) ? me.managedDepartments : undefined,
  }));
  if (!directory.some((user) => same(user.id, me.id))) directory.unshift(me);
  directory.sort((a, b) => a.name.localeCompare(b.name));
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
  const [documents, versions, audit, notifications, emails, signatures] = await Promise.all([
    run(connection, `SELECT * FROM [docctl].[Documents]`),
    run(connection, `SELECT * FROM [docctl].[Versions] ORDER BY [Number]`),
    run(connection, `SELECT * FROM [docctl].[Audit] ORDER BY [At] DESC`),
    run(connection, `SELECT * FROM [docctl].[Notifications] WHERE [UserId] = @userId ORDER BY [At] DESC`, [['userId', sql.NVarChar(80), me.id]]),
    run(connection, `SELECT * FROM [docctl].[Emails] ORDER BY [At] DESC`),
    run(connection, `SELECT [UserId], [DataUrl], [Method], [UpdatedAt] FROM [docctl].[Signatures] WHERE [UserId] = @userId`, [['userId', sql.NVarChar(80), me.id]]),
  ]);
  const byDocument = new Map<string, DocVersion[]>();
  for (const row of versions.recordset || []) {
    const version = mapVersion(row);
    const documentId = text(row.DocumentId, 40);
    const list = byDocument.get(documentId) || [];
    list.push(version);
    byDocument.set(documentId, list);
  }
  const visible = ((documents.recordset || []) as Record<string, unknown>[])
    .map((row) => mapDocument(row, byDocument.get(text(row.Id, 40)) || []))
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
  return { state, me, directory };
}

function emailTemplate(value: unknown): Pick<OutboxEmail, 'headline' | 'intro' | 'tone' | 'statusBadge' | 'details' | 'note' | 'actionLabel'> {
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
  });
}

export type EmailDeliveryResult = { id: string; delivery: 'sent' | 'failed'; deliveryError?: string };

export async function applyDocumentDelta(actor: DocumentActor, delta: DocumentDelta): Promise<EmailDeliveryResult[]> {
  const { connection, me } = await documentActorProfile(actor);
  const tx = new sql.Transaction(connection);
  await tx.begin();
  const pendingEmails: OutboxEmail[] = [];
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
      const ownerId = existing ? text(doc.ownerId, 80) : me.id;
      if (!canMutate(me, existing, ownerId)) throw new DocumentRuleError(403, 'You cannot change this document.');
      await saveDocument(tx, { ...doc, ownerId, id: text(doc.id, 40) });
    }
    for (const event of (delta.audit || []).slice(0, 200)) {
      const actorId = event.actorId?.startsWith('ext:') ? text(event.actorId, 200) : me.id;
      await run(tx, `
        IF NOT EXISTS (SELECT 1 FROM [docctl].[Audit] WHERE [Id] = @id)
        INSERT INTO [docctl].[Audit] ([Id], [At], [ActorId], [ActionName], [DocumentId], [DocRef], [VersionNumber], [Detail])
        VALUES (@id, @at, @actorId, @action, @documentId, @docRef, @versionNumber, @detail)
      `, [
        ['id', sql.NVarChar(40), text(event.id, 40)],
        ['at', sql.NVarChar(40), text(event.at, 40)],
        ['actorId', sql.NVarChar(200), actorId],
        ['action', sql.NVarChar(40), text(event.action, 40)],
        ['documentId', sql.NVarChar(40), event.docId ? text(event.docId, 40) : null],
        ['docRef', sql.NVarChar(40), event.docRef ? text(event.docRef, 40) : null],
        ['versionNumber', sql.Int, event.versionNumber == null ? null : Number(event.versionNumber)],
        ['detail', sql.NVarChar(sql.MAX), String(event.detail ?? '').slice(0, 4000)],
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
      const inserted = await run(tx, `
        INSERT INTO [docctl].[Emails] ([Id], [At], [ToAddress], [ToName], [Subject], [Body], [LinkUrl], [DocumentId], [DetailJson], [DeliveryStatus])
        SELECT @id, @at, @toAddress, @toName, @subject, @body, @link, @documentId, @detailJson, N'queued'
        WHERE NOT EXISTS (SELECT 1 FROM [docctl].[Emails] WHERE [Id] = @id);
        SELECT @@ROWCOUNT AS inserted;
      `, [
        ['id', sql.NVarChar(40), id],
        ['at', sql.NVarChar(40), text(email.at, 40)],
        ['toAddress', sql.NVarChar(200), text(email.to, 200)],
        ['toName', sql.NVarChar(160), text(email.toName, 160)],
        ['subject', sql.NVarChar(300), text(email.subject, 300)],
        ['body', sql.NVarChar(sql.MAX), String(email.body ?? '').slice(0, 8000)],
        ['link', sql.NVarChar(500), email.link ? text(email.link, 500) : null],
        ['documentId', sql.NVarChar(40), email.docId ? text(email.docId, 40) : null],
        ['detailJson', sql.NVarChar(sql.MAX), templateJson(email)],
      ]);
      if (Number(inserted.recordset?.[0]?.inserted) > 0) pendingEmails.push({ ...email, id });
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
      const result = await deliverDocumentEmail(email);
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
  return deliveries;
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
  const { connection, me } = await documentActorProfile(actor);
  const linked = await fileDocument(connection, text(versionId, 40));
  if (linked && !canView(linked, me)) throw new DocumentRuleError(404, 'File not found.');
  const result = await run(connection, `SELECT [FileName], [MimeType], [Content] FROM [docctl].[Files] WHERE [VersionId] = @id`, [['id', sql.NVarChar(40), text(versionId, 40)]]);
  const row = result.recordset?.[0] as { FileName?: string; MimeType?: string; Content?: Buffer } | undefined;
  if (!row?.Content) throw new DocumentRuleError(404, 'File not found.');
  return { fileName: text(row.FileName, 260) || 'document', mimeType: text(row.MimeType, 160) || 'application/octet-stream', content: row.Content };
}

export async function deleteDocumentFiles(actor: DocumentActor, ids: string[]) {
  const { connection, me } = await documentActorProfile(actor);
  for (const id of ids.slice(0, 40)) {
    const versionId = text(id, 40);
    if (!versionId) continue;
    const linked = await fileDocument(connection, versionId);
    if (linked && !canView(linked, me)) continue;
    await run(connection, `DELETE FROM [docctl].[Files] WHERE [VersionId] = @id`, [['id', sql.NVarChar(40), versionId]]);
  }
}
