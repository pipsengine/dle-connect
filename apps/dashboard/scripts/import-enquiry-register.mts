/**
 * Load old Enquiry Register rows onto Commercial Opportunities (historical register).
 * They appear on the Opportunities page for records/trends and stay out of live approval queues.
 *
 *   npx tsx --tsconfig apps/dashboard/tsconfig.json apps/dashboard/scripts/import-enquiry-register.mts --dry-run
 *   npx tsx --tsconfig apps/dashboard/tsconfig.json apps/dashboard/scripts/import-enquiry-register.mts
 *   npx tsx --tsconfig apps/dashboard/tsconfig.json apps/dashboard/scripts/import-enquiry-register.mts --file="G:/Files Implementations/ENQUIRY REGISTER.xlsx"
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import XLSX from 'xlsx';

const dryRun = process.argv.includes('--dry-run');
const workbookPath = process.argv.find((arg) => arg.startsWith('--file='))?.slice('--file='.length)
  || 'G:/Files Implementations/ENQUIRY REGISTER.xlsx';

for (const file of [
  resolve('deployment/iis/site/.env'),
  resolve('.env'),
  resolve('apps/dashboard/.env'),
]) {
  try {
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let value = trimmed.slice(eq + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      if (!process.env[key]) process.env[key] = value;
    }
  } catch { /* ignore */ }
}

const ACTOR = 'Enquiry Register Import';
const SOURCE = 'Enquiry Register 2026';
const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

const cellText = (ws: XLSX.WorkSheet, row: number, column: number) => {
  const cell = ws[XLSX.utils.encode_cell({ r: row, c: column })];
  if (!cell) return '';
  // Prefer the workbook display text so mixed DD/MM and MM/DD strings stay intact.
  // Excel serial dates via cellDates=true can shift by a day and hide the original format.
  if (cell.w != null && String(cell.w).trim()) return String(cell.w).replace(/\s+/g, ' ').trim();
  if (cell.t === 'd' && cell.v instanceof Date && !Number.isNaN(cell.v.getTime())) {
    const year = cell.v.getUTCFullYear();
    const month = String(cell.v.getUTCMonth() + 1).padStart(2, '0');
    const day = String(cell.v.getUTCDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }
  return String(cell.v ?? '').replace(/\s+/g, ' ').trim();
};

const pad = (value: number) => String(value).padStart(2, '0');

const buildIso = (year: number, month: number, day: number) => {
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return '';
  if (year < 100) year += 2000;
  if (month < 1 || month > 12 || day < 1 || day > 31) return '';
  const stamp = Date.UTC(year, month - 1, day);
  const check = new Date(stamp);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return '';
  return `${year}-${pad(month)}-${pad(day)}`;
};

/**
 * Mixed register dates: DD/MM, MM/DD, and DD-MM.
 * Unambiguous parts win. Dashes and 4-digit years prefer DD/MM.
 * Ambiguous slash dates flip to MM/DD from S/No 2908 onward (US-style cluster in this workbook).
 */
const isoDate = (display: string, preferUsSlash = false) => {
  const value = display.trim();
  if (!value) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;

  const named = value.match(/^(\d{1,2})[-/ ]([A-Za-z]{3})[-/ ]?(\d{2,4})?$/);
  if (named) {
    const month = MONTHS[named[2].toLowerCase()];
    let year = named[3] ? Number(named[3]) : 2026;
    if (!month) return '';
    return buildIso(year, month, Number(named[1]));
  }

  const numeric = value.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/);
  if (!numeric) return '';
  const a = Number(numeric[1]);
  const b = Number(numeric[2]);
  let year = Number(numeric[3]);
  if (year < 100) year += 2000;
  const dashed = value.includes('-');
  if (a > 12 && b >= 1 && b <= 12) return buildIso(year, b, a);
  if (b > 12 && a >= 1 && a <= 12) return buildIso(year, a, b);
  if (dashed) return buildIso(year, b, a);
  // Four-digit years in this register are written DD/MM/YYYY (e.g. 23/01/2026).
  if (String(numeric[3]).length === 4) return buildIso(year, b, a);
  if (preferUsSlash) return buildIso(year, a, b);
  return buildIso(year, b, a);
};

const kindOf = (text: string) => {
  const value = text.toLowerCase();
  if (/\beoi\b|expression of interest|pre-?qualif|collaboration/.test(value)) return 'EOI';
  if (/\bitt\b|invitation to tender|\bepci\b|\bepcic\b|\bepc\b/.test(value)) return 'ITT';
  return 'RFQ';
};

const contactOf = (raw: string) => {
  const text = raw.trim();
  if (!text) return { email: '', phone: '', contactPerson: '' };
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) return { email: text, phone: '', contactPerson: '' };
  if (/^[\d+\s()-]{7,}$/.test(text)) return { email: '', phone: text, contactPerson: '' };
  return { email: '', phone: '', contactPerson: text.slice(0, 180) };
};

type EnquiryRow = {
  serial: string;
  reference: string;
  received: string;
  receivedText: string;
  client: string;
  contactRaw: string;
  description: string;
  deadline: string;
  deadlineText: string;
  team: string;
};

const wb = XLSX.readFile(workbookPath, { cellDates: true });
const sheetName = wb.SheetNames[0];
const ws = wb.Sheets[sheetName];
if (!ws?.['!ref']) throw new Error(`No sheet found in ${workbookPath}.`);
const range = XLSX.utils.decode_range(ws['!ref']);

let headerRow = -1;
for (let r = 0; r <= Math.min(range.e.r, 20); r += 1) {
  const marker = cellText(ws, r, 1).toLowerCase();
  if (marker === 's/no' || marker === 's/n' || marker === 'sno') {
    headerRow = r;
    break;
  }
}
if (headerRow < 0) throw new Error('Could not find the S/No header row in the Enquiry Register.');

const rows: EnquiryRow[] = [];
for (let r = headerRow + 1; r <= range.e.r; r += 1) {
  const serial = cellText(ws, r, 1);
  const client = cellText(ws, r, 3);
  const description = cellText(ws, r, 5);
  if (!serial && !client && !description) continue;
  if (!/^[0-9]+[A-Za-z]?$/.test(serial)) continue;
  if (!client || !description) continue;

  const receivedText = cellText(ws, r, 2);
  const deadlineText = cellText(ws, r, 6);
  const serialNumber = Number(String(serial).replace(/[A-Za-z]+$/g, ''));
  const preferUsSlash = Number.isFinite(serialNumber) && serialNumber >= 2908;
  const received = /^\d{4}-\d{2}-\d{2}$/.test(receivedText) ? receivedText : isoDate(receivedText, preferUsSlash);
  const deadline = /^\d{4}-\d{2}-\d{2}$/.test(deadlineText) ? deadlineText : isoDate(deadlineText, preferUsSlash);
  rows.push({
    serial,
    reference: `ENQ-2026-${serial}`,
    received,
    receivedText,
    client,
    contactRaw: cellText(ws, r, 4),
    description,
    deadline,
    deadlineText,
    team: cellText(ws, r, 7),
  });
}

const seen = new Set<string>();
const problems: string[] = [];
for (const row of rows) {
  if (seen.has(row.reference)) problems.push(`Duplicate enquiry reference ${row.reference}.`);
  seen.add(row.reference);
  if (row.receivedText && !row.received) problems.push(`Enquiry ${row.serial} date "${row.receivedText}" was not read.`);
  if (row.deadlineText && !row.deadline) problems.push(`Enquiry ${row.serial} due date "${row.deadlineText}" was not read.`);
}
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}

console.log(`Enquiry Register rows: ${rows.length}`);
console.log({
  withReceived: rows.filter((row) => row.received).length,
  withDeadline: rows.filter((row) => row.deadline).length,
  withTeam: rows.filter((row) => row.team).length,
  rfq: rows.filter((row) => kindOf(row.description) === 'RFQ').length,
  itt: rows.filter((row) => kindOf(row.description) === 'ITT').length,
  eoi: rows.filter((row) => kindOf(row.description) === 'EOI').length,
});
console.log(rows.slice(0, 5).map((row) => `${row.reference} | ${row.receivedText || '-'} -> ${row.received || '-'} | ${row.client}`).join('\n'));
console.log(rows.slice(-3).map((row) => `${row.reference} | ${row.receivedText || '-'} -> ${row.received || '-'} | ${row.client}`).join('\n'));

if (dryRun) {
  console.log('Dry run only. Nothing was written.');
  process.exit(0);
}

process.chdir(resolve('apps/dashboard'));
const [{ saveOpportunity, recordOpportunityAudit }, { getDleEnterpriseDbPool }, mssqlModule] = await Promise.all([
  import('@/lib/commercial/tender-store'),
  import('@/lib/dle-enterprise-db'),
  import('mssql'),
]);
const sql = (mssqlModule as { default?: typeof import('mssql') }).default ?? mssqlModule;
const pool = await getDleEnterpriseDbPool();
if (!pool) throw new Error('Enterprise database is not configured.');

let inserted = 0;
let updated = 0;
for (const row of rows) {
  const existing = await pool.request()
    .input('ReferenceNo', sql.NVarChar(80), row.reference)
    .input('EnquiryRef', sql.NVarChar(80), row.serial)
    .input('Source', sql.NVarChar(80), SOURCE)
    .query(`
      SELECT TOP 1 [OpportunityId]
      FROM [commercial].[TenderOpportunities]
      WHERE [ReferenceNo]=@ReferenceNo
         OR ([SourceName]=@Source AND [EnquiryRef]=@EnquiryRef)
    `);
  const currentId = existing.recordset[0]?.OpportunityId as string | undefined;
  const kind = kindOf(row.description);
  const contact = contactOf(row.contactRaw);
  const notes = [
    `Enquiry Register 2026, S/No ${row.serial}.`,
    row.team ? `Handling team: ${row.team}.` : '',
    row.contactRaw && !contact.email ? `Contact details: ${row.contactRaw}.` : '',
    !row.received ? 'Date received was blank on the register.' : '',
    !row.deadline ? 'Due date was blank on the register.' : '',
  ].filter(Boolean).join(' ');

  const saved = await saveOpportunity({
    id: currentId || '',
    title: row.description.slice(0, 300),
    description: row.description,
    clientName: row.client,
    source: SOURCE,
    commercialKind: kind,
    opportunityType: kind,
    tenderType: kind,
    category: 'Unspecified',
    referenceNo: row.reference,
    enquiryRef: row.serial,
    invitationDate: row.received,
    submissionDeadline: row.deadline,
    closingDate: row.deadline ? undefined : '',
    email: contact.email,
    phone: contact.phone,
    contactPerson: contact.contactPerson,
    ownerName: row.team,
    ownerEmployeeCode: '',
    priority: 'Medium',
    estimatedValue: 0,
    currency: '',
    stage: 'Historical Register',
    teamNotes: notes,
    saveMode: 'draft',
  }, ACTOR);
  if (!saved?.id) throw new Error(`Enquiry ${row.serial} was not saved.`);

  await pool.request()
    .input('Id', sql.NVarChar(40), saved.id)
    .input('Kind', sql.NVarChar(10), kind)
    .input('Source', sql.NVarChar(80), SOURCE)
    .input('Received', sql.Date, row.received || null)
    .input('Due', sql.Date, row.deadline || null)
    .input('Officer', sql.NVarChar(180), row.team)
    .input('Email', sql.NVarChar(180), contact.email)
    .input('Phone', sql.NVarChar(80), contact.phone)
    .input('ContactPerson', sql.NVarChar(180), contact.contactPerson)
    .input('Notes', sql.NVarChar(sql.MAX), notes)
    .input('Actor', sql.NVarChar(120), ACTOR)
    .query(`
      UPDATE [commercial].[TenderOpportunities]
      SET [Status]=N'Historical',
          [Stage]=N'Historical Register',
          [CommercialReview]=N'Reviewed',
          [CommercialKind]=@Kind,
          [OpportunityType]=@Kind,
          [TenderType]=@Kind,
          [SourceName]=@Source,
          [Category]=N'Unspecified',
          [InvitationDate]=@Received,
          [SubmissionDeadline]=@Due,
          [ClosingDate]=NULL,
          [OwnerName]=@Officer,
          [OwnerEmployeeCode]=N'',
          [Email]=@Email,
          [Phone]=@Phone,
          [ContactPerson]=@ContactPerson,
          [Priority]=N'Medium',
          [BidDecision]=NULL,
          [GmBidDecision]=NULL,
          [PreparationStatus]=N'Not Started',
          [ClientStatus]=N'Pending',
          [AwardedToDle]=N'Pending Decision',
          [UrgentException]=0,
          [EstimatedValue]=0,
          [Currency]=N'',
          [TeamNotes]=@Notes,
          [CreatedAt]=COALESCE(CAST(@Received AS DATETIME2), [CreatedAt]),
          [UpdatedAt]=SYSUTCDATETIME(),
          [UpdatedBy]=@Actor,
          [CreatedBy]=CASE WHEN [CreatedBy] IS NULL OR [CreatedBy]=N'' THEN @Actor ELSE [CreatedBy] END
      WHERE [OpportunityId]=@Id
    `);

  if (!currentId) {
    await recordOpportunityAudit(saved.id, ACTOR, 'ENQUIRY_REGISTER_IMPORT', `Loaded from Enquiry Register 2026. S/No ${row.serial}.`);
    inserted += 1;
  } else {
    updated += 1;
  }
}

const check = await pool.request().query(`
  SELECT
    SUM(CASE WHEN [SourceName]=N'Enquiry Register 2026' OR [ReferenceNo] LIKE N'ENQ-2026-%' THEN 1 ELSE 0 END) AS EnquiryRegisterRows,
    SUM(CASE WHEN [Status]=N'Historical' THEN 1 ELSE 0 END) AS HistoricalRows,
    COUNT(*) AS TotalRows
  FROM [commercial].[TenderOpportunities]
`);
console.log(`Inserted ${inserted}, updated ${updated}.`);
console.log(check.recordset[0]);
process.exit(0);
