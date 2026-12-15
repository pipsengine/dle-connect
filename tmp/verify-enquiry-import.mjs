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

const sample = await pool.request().query(`
  SELECT TOP 8 ReferenceNo, EnquiryRef, ClientName, LEFT(Title,70) AS Title, InvitationDate, SubmissionDeadline, OwnerName, Status, Stage
  FROM commercial.TenderOpportunities
  WHERE SourceName = N'Enquiry Register 2026'
  ORDER BY EnquiryRef`);
console.log(JSON.stringify(sample.recordset, null, 2));

const counts = await pool.request().query(`
  SELECT
    SUM(CASE WHEN SourceName=N'Enquiry Register 2026' THEN 1 ELSE 0 END) AS EnquiryRegister,
    SUM(CASE WHEN ReferenceNo LIKE N'DLE-T-%' THEN 1 ELSE 0 END) AS LiveDleT,
    SUM(CASE WHEN ReferenceNo LIKE N'PST-%' THEN 1 ELSE 0 END) AS PreSubmission,
    COUNT(*) AS Total
  FROM commercial.TenderOpportunities`);
console.log(counts.recordset[0]);
await pool.close();
