import XLSX from 'xlsx';

const wb = XLSX.readFile('G:/Files Implementations/ENQUIRY REGISTER.xlsx', { cellDates: true });
const raw = XLSX.utils.sheet_to_json(wb.Sheets.Sheet1, { header: 1, defval: '', raw: false });
const data = raw.slice(3).filter((r) => String(r[1] || '').trim());
console.log('rows', data.length);
for (const r of data) {
  console.log([r[1], r[2], r[3], String(r[5] || '').slice(0, 60), r[6], r[7]].join(' | '));
}
