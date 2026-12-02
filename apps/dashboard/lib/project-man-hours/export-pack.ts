import { buildSimpleWorkbook } from '@/lib/project-labour-export';
import {
  group,
  matrix,
  performance,
  totals,
  type Allocation,
  type MatrixCell,
  type Plan,
} from '@/lib/project-man-hours/report';

export type SummaryMatrix = {
  cols: string[];
  rows: Array<{ name: string; cells: MatrixCell[]; total: MatrixCell }>;
  total: MatrixCell[];
  grand: MatrixCell;
};

const naira = (kobo: number | null | undefined) => (kobo == null ? null : Math.round(kobo) / 100);
const hours = (value: number | null | undefined) => (value == null ? null : Math.round(value * 100) / 100);

export function matrixSheetRows(summary: SummaryMatrix): Array<Array<string | number | null>> {
  return [
    ['Trade', ...summary.cols.flatMap((project) => [project, '', '', '']), 'Grand Total', '', '', ''],
    ['', ...[...summary.cols, 'Total'].flatMap(() => ['PERS', 'REG', 'OVT', 'MH'])],
    ...summary.rows.map((row) => [row.name, ...[...row.cells, row.total].flatMap((cell) => [cell.pers, hours(cell.reg), hours(cell.ovt), hours(cell.mh)])]),
    ['TOTAL', ...[...summary.total, summary.grand].flatMap((cell) => [cell.pers, hours(cell.reg), hours(cell.ovt), hours(cell.mh)])],
  ];
}

function labourCentreSheet(rows: Allocation[], costAccess: boolean): Array<Array<string | number | null>> {
  const centreOf = (row: Allocation) => row.workCenter || 'Unclassified';
  const months = [...new Set(rows.map((row) => row.date.slice(0, 7)).filter((month) => /^\d{4}-\d{2}$/.test(month)))].sort();
  const centres = [...new Set(rows.map(centreOf))].sort((left, right) => (left === 'Unclassified' ? 1 : right === 'Unclassified' ? -1 : left.localeCompare(right)));
  const money = (value: number | null) => (costAccess ? naira(value) : null);
  const matching = (centre: string, month?: string) => totals(rows.filter((row) => centreOf(row) === centre && (!month || row.date.slice(0, 7) === month)));
  const monthTotal = (month: string) => totals(rows.filter((row) => row.date.slice(0, 7) === month));
  const grand = totals(rows);
  return [
    ['Work Centre', ...months.flatMap((month) => [month, '', '']), 'Total Sum', '', ''],
    ['', ...[...months, 'Total'].flatMap(() => ['Amount NGN', 'Hours', 'Personnel'])],
    ...centres.map((centre) => {
      const sum = matching(centre);
      return [
        centre,
        ...months.flatMap((month) => {
          const item = matching(centre, month);
          return [item.mh ? money(item.cost) : null, item.mh ? hours(item.mh) : null, item.mh ? item.pers : null];
        }),
        money(sum.cost),
        hours(sum.mh),
        sum.pers,
      ];
    }),
    ['TOTAL', ...months.flatMap((month) => {
      const item = monthTotal(month);
      return [money(item.cost), hours(item.mh), item.pers];
    }), money(grand.cost), hours(grand.mh), grand.pers],
  ];
}

export function workbook(summary: SummaryMatrix) {
  return buildSimpleWorkbook([{ name: 'Daily Summary', rows: matrixSheetRows(summary) }]);
}

const detailRows = (rows: Allocation[], costAccess: boolean): Array<Array<string | number | null>> => [
  ['Employee', 'Person', 'Date', 'Project', 'Trade', 'WBS', 'Supervisor', 'Location', 'Status', 'REG', 'OVT', 'MH', 'Night', ...(costAccess ? ['Labour cost NGN'] : [])],
  ...rows.map((row) => [
    row.employee || row.person,
    row.person,
    row.date,
    row.project,
    row.trade,
    row.wbs,
    row.supervisor,
    row.location,
    row.status,
    hours(row.reg),
    hours(row.ovt),
    hours(row.reg + row.ovt),
    hours(row.night),
    ...(costAccess ? [naira(row.costKobo)] : []),
  ]),
];

export type ExportTab =
  | 'overview'
  | 'control'
  | 'labour'
  | 'utilization'
  | 'wbs'
  | 'forecast'
  | 'approvals'
  | 'daily';

const TAB_NAME: Record<ExportTab, string> = {
  overview: 'Overview',
  control: 'Man-Hour Control',
  labour: 'Labour Cost',
  utilization: 'Resource Utilization',
  wbs: 'Discipline and WBS',
  forecast: 'Forecast',
  approvals: 'Approvals',
  daily: 'Daily Summary',
};

export function exportTabFrom(value: string | null | undefined): ExportTab {
  const key = String(value || '').toLowerCase();
  if (key in TAB_NAME) return key as ExportTab;
  if (key.includes('control')) return 'control';
  if (key.includes('labour') || key.includes('cost')) return 'labour';
  if (key.includes('util')) return 'utilization';
  if (key.includes('wbs') || key.includes('discipline')) return 'wbs';
  if (key.includes('forecast')) return 'forecast';
  if (key.includes('approv')) return 'approvals';
  if (key.includes('daily')) return 'daily';
  return 'overview';
}

export function reportWorkbook(input: {
  rows: Allocation[];
  plans: Plan[];
  tab: ExportTab;
  groupBy?: string;
  costAccess: boolean;
  title: string;
}) {
  const summary = matrix(input.rows, 'trade', ['supervisor', 'location', 'project'].includes(String(input.groupBy)) ? input.groupBy as 'project' : 'project');
  const groupedBy = input.groupBy === 'supervisor' || input.groupBy === 'location' ? input.groupBy : 'project';
  const daily = matrix(input.rows, 'trade', groupedBy);
  const projects = performance(input.rows, input.plans);
  const money = (value: number | null) => (input.costAccess ? naira(value) : null);
  const projectSheet: Array<Array<string | number | null>> = [
    ['Project', 'PERS', 'REG', 'OVT', 'MH', 'Planned MH', 'Remaining MH', 'Consumption', ...(input.costAccess ? ['Labour cost NGN', 'Labour budget NGN', 'Variance NGN'] : [])],
    ...projects.map((row) => [
      row.name,
      row.pers,
      hours(row.reg),
      hours(row.ovt),
      hours(row.mh),
      hours(row.budget),
      hours(row.remaining),
      row.consumption == null ? null : hours(row.consumption),
      ...(input.costAccess ? [money(row.cost), money(row.costBudget), money(row.variance)] : []),
    ]),
  ];
  const forecastSheet: Array<Array<string | number | null>> = [
    ['Project', 'Actual MH', 'Earned MH', 'Efficiency', ...(input.costAccess ? ['Labour budget NGN', 'Actual cost NGN', 'Variance NGN', 'EAC NGN'] : [])],
    ...projects.map((row) => [
      row.name,
      hours(row.mh),
      hours(row.earned),
      row.efficiency == null ? null : hours(row.efficiency),
      ...(input.costAccess ? [money(row.costBudget), money(row.cost), money(row.variance), money(row.forecast)] : []),
    ]),
  ];
  const tradeSheet: Array<Array<string | number | null>> = [
    ['Trade', 'PERS', 'REG', 'OVT', 'MH'],
    ...group(input.rows, 'trade').map((row) => [row.name, row.pers, hours(row.reg), hours(row.ovt), hours(row.mh)]),
  ];
  const wbsSheet: Array<Array<string | number | null>> = [
    ['WBS', 'PERS', 'REG', 'OVT', 'MH', ...(input.costAccess ? ['Labour cost NGN'] : [])],
    ...group(input.rows, 'wbs').map((row) => [row.name, row.pers, hours(row.reg), hours(row.ovt), hours(row.mh), ...(input.costAccess ? [money(row.cost)] : [])]),
  ];
  const approvalSheet: Array<Array<string | number | null>> = [
    ['Reference', 'Project', 'Work date', 'Employee', 'Status', 'REG', 'OVT', 'MH'],
    ...input.rows.map((row) => [row.reference || row.id, row.project, row.date, row.employee || row.person, row.status, hours(row.reg), hours(row.ovt), hours(row.reg + row.ovt)]),
  ];
  const lead = input.tab === 'daily'
    ? { name: 'Daily Summary', rows: matrixSheetRows(daily) }
    : input.tab === 'forecast'
      ? { name: 'Forecast', rows: forecastSheet }
      : input.tab === 'utilization'
        ? { name: 'Utilization', rows: tradeSheet }
        : input.tab === 'wbs'
          ? { name: 'WBS', rows: wbsSheet }
          : input.tab === 'approvals'
            ? { name: 'Approvals', rows: approvalSheet }
            : input.tab === 'labour'
              ? { name: 'Labour Cost', rows: labourCentreSheet(input.rows, input.costAccess) }
              : { name: TAB_NAME[input.tab].slice(0, 31), rows: projectSheet };
  return buildSimpleWorkbook([
    lead,
    { name: 'PERS REG OVT MH', rows: matrixSheetRows(input.tab === 'daily' ? daily : summary) },
    { name: 'Bookings', rows: detailRows(input.rows, input.costAccess) },
  ]);
}

const pdfEscape = (value: string) => value.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)').replace(/[^\x20-\x7E]/g, ' ');

export function reportPdf(lines: string[]) {
  const pages: string[][] = [];
  for (let index = 0; index < lines.length; index += 42) pages.push(lines.slice(index, index + 42));
  if (!pages.length) pages.push(['No matching records for the selected filters.']);
  const objects: string[] = [];
  const pageIds: number[] = [];
  let next = 4;
  const fontId = 3;
  for (const page of pages) {
    const contentId = next + 1;
    pageIds.push(next);
    const commands = page.map((line, lineIndex) => `BT /F1 9 Tf 36 ${800 - lineIndex * 16} Td (${pdfEscape(line)}) Tj ET`).join('\n');
    objects[next] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${contentId} 0 R /Resources << /Font << /F1 ${fontId} 0 R >> >> >>`;
    objects[contentId] = `<< /Length ${Buffer.byteLength(commands)} >>\nstream\n${commands}\nendstream`;
    next += 2;
  }
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Count ${pageIds.length} /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] >>`;
  objects[fontId] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (let id = 1; id < next; id += 1) {
    offsets[id] = Buffer.byteLength(pdf);
    pdf += `${id} 0 obj\n${objects[id] || '<< >>'}\nendobj\n`;
  }
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${next}\n0000000000 65535 f \n`;
  for (let id = 1; id < next; id += 1) pdf += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer << /Size ${next} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(pdf);
}

export function reportPdfLines(input: {
  rows: Allocation[];
  plans: Plan[];
  tab: ExportTab;
  costAccess: boolean;
  title: string;
  basis: string;
}) {
  const summary = matrix(input.rows);
  const projects = performance(input.rows, input.plans);
  const lines = [
    'DLE Connect  |  Timesheets and Man-Hours',
    input.title,
    `Basis: ${input.basis}`,
    'PERS | REG | OVT | MH',
    `${summary.grand.pers} | ${hours(summary.grand.reg)} | ${hours(summary.grand.ovt)} | ${hours(summary.grand.mh)}`,
    `Night hours (included in REG/OVT): ${hours(summary.grand.night)}`,
    input.costAccess ? `Labour cost NGN: ${naira(summary.grand.cost) ?? 'Not available'}` : 'Labour cost: restricted',
    'No pay rates are included.',
    '',
    TAB_NAME[input.tab],
  ];
  if (input.tab === 'daily' || input.tab === 'overview' || input.tab === 'control' || input.tab === 'labour') {
    for (const row of summary.rows.slice(0, 40)) {
      lines.push(`${row.name}  PERS ${row.total.pers}  REG ${hours(row.total.reg)}  OVT ${hours(row.total.ovt)}  MH ${hours(row.total.mh)}`);
    }
  }
  if (input.tab === 'forecast' || input.tab === 'control' || input.tab === 'overview') {
    lines.push('');
    for (const row of projects.slice(0, 40)) {
      lines.push(`${row.name}  MH ${hours(row.mh)}  Planned ${hours(row.budget) ?? 'Not available'}  Earned ${hours(row.earned) ?? 'Not available'}`);
    }
  }
  if (input.tab === 'wbs') {
    for (const row of group(input.rows, 'wbs').slice(0, 40)) lines.push(`${row.name}  PERS ${row.pers}  MH ${hours(row.mh)}`);
  }
  if (input.tab === 'utilization') {
    for (const row of group(input.rows, 'trade').slice(0, 40)) lines.push(`${row.name}  PERS ${row.pers}  REG ${hours(row.reg)}  OVT ${hours(row.ovt)}  MH ${hours(row.mh)}`);
  }
  if (input.tab === 'approvals') {
    for (const row of input.rows.slice(0, 50)) lines.push(`${row.reference || row.id}  ${row.project}  ${row.date}  ${row.status}  MH ${hours(row.reg + row.ovt)}`);
  }
  return lines;
}
