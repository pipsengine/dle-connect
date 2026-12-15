import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import sql from 'mssql';

for (const file of [resolve('deployment/iis/site/.env'), resolve('apps/dashboard/.env')]) {
  try {
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
      if (!m || process.env[m[1]]) continue;
      let v = m[2].trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      process.env[m[1]] = v;
    }
  } catch { /* ignore */ }
}

const pool = await sql.connect({
  server: process.env.DLE_ENTERPRISE_DB_HOST,
  database: process.env.DLE_ENTERPRISE_DB_NAME || 'DLE_Enterprise',
  user: process.env.DLE_ENTERPRISE_DB_USER,
  password: process.env.DLE_ENTERPRISE_DB_PASSWORD,
  options: { encrypt: true, trustServerCertificate: true },
});

const recent = await pool.request().query(`
  SELECT TOP 15 ReferenceNo, EnquiryRef, ClientName, LEFT(Title,80) AS Title, Status, Stage, SourceName,
    OpportunityType, TenderType, CommercialKind, OwnerName, InvitationDate, SubmissionDeadline, ClosingDate, CreatedBy
  FROM commercial.TenderOpportunities
  ORDER BY CreatedAt DESC`);
console.log('recent', JSON.stringify(recent.recordset, null, 2));

const counts = await pool.request().query(`
  SELECT
    COUNT(*) AS Total,
    SUM(CASE WHEN OpportunityType=N'Enquiry' OR TenderType=N'Enquiry' OR Stage=N'Enquiry' THEN 1 ELSE 0 END) AS Enquiries,
    SUM(CASE WHEN SourceName LIKE N'%Enquiry%' OR CreatedBy LIKE N'%Enquiry%' THEN 1 ELSE 0 END) AS EnquirySource,
    SUM(CASE WHEN SourceName=N'Proposal Register 2026' OR Status=N'Historical' THEN 1 ELSE 0 END) AS Historicalish,
    SUM(CASE WHEN ReferenceNo LIKE N'DLE-T-%' THEN 1 ELSE 0 END) AS DleT,
    SUM(CASE WHEN ReferenceNo LIKE N'PST-%' THEN 1 ELSE 0 END) AS Pst,
    SUM(CASE WHEN ReferenceNo LIKE N'ENQ-%' THEN 1 ELSE 0 END) AS Enq
  FROM commercial.TenderOpportunities`);
console.log('counts', counts.recordset[0]);

const match = await pool.request().query(`
  SELECT ReferenceNo, EnquiryRef, ClientName, LEFT(Title,100) AS Title, SourceName, Status, Stage
  FROM commercial.TenderOpportunities
  WHERE ClientName LIKE N'%Marine Platforms%'
     OR Title LIKE N'%J-TUBE%'
     OR EnquiryRef IN (N'2876', N'2964', N'ENQ-2876')
     OR ReferenceNo LIKE N'%2876%'
     OR SourceName LIKE N'%Enquiry Register%'`);
console.log('matches', JSON.stringify(match.recordset, null, 2));

await pool.close();
