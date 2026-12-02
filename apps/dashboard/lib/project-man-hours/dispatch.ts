import { matrix, selectRows, type Allocation, type Filters } from '@/lib/project-man-hours/report';
import { workbook } from '@/lib/project-man-hours/export-pack';

export type ReportRecipient = {
  id: string;
  email: string;
  active: boolean;
  role: string;
  projects?: string[] | null;
};

export type DeliveryMeta = {
  email?: string;
  role?: string;
  date?: string;
  basis?: string;
  revision?: string;
  recipientId?: string;
};

export type ManHourMail = {
  to: string;
  subject: string;
  text: string;
  html: string;
  attachments: Array<{ filename: string; content: Buffer }>;
  idempotencyKey: string;
};

export type DispatchRepository = {
  allocations: (filters: Filters) => Promise<Allocation[]>;
  reportRecipients: (date: string) => Promise<ReportRecipient[]>;
  claimDelivery: (key: string, meta?: DeliveryMeta) => Promise<boolean>;
  finishDelivery: (key: string, status: string, error?: string) => Promise<void>;
};

const round = (value: number) => Math.round(value * 100) / 100;

export function dailySummaryText(input: {
  pers: number;
  reg: number;
  ovt: number;
  mh: number;
  basis: string;
  projects: string[] | null;
}) {
  const scope = input.projects?.length ? `Projects: ${input.projects.join(', ')}` : 'All projects (Cost Control consolidated)';
  const basisLine = input.basis === 'approved'
    ? 'Approved actual: HR Approved, Payroll Ready, and Payroll Posted.'
    : 'Booked basis may include pending approvals and is not finalized expenditure.';
  return [
    'PERS | REG | OVT | MH',
    `${input.pers} | ${round(input.reg)} | ${round(input.ovt)} | ${round(input.mh)}`,
    scope,
    basisLine,
    'Night hours are included in REG and OVT. PERS is a distinct headcount.',
    'Pay rates are not included in this message.',
  ].join('\n');
}

export function dailySummaryHtml(text: string) {
  const [heading, figures, ...rest] = text.split('\n');
  const cells = figures.split('|').map((part) => part.trim());
  const labels = heading.split('|').map((part) => part.trim());
  const head = labels.map((label) => `<th style="padding:8px 12px;background:#1454c7;color:#fff">${label}</th>`).join('');
  const body = cells.map((value) => `<td style="padding:8px 12px;text-align:right;font-weight:700">${value}</td>`).join('');
  const notes = rest.map((line) => `<p style="color:#475569;font-size:13px">${line}</p>`).join('');
  return `<div style="font-family:Segoe UI,Arial,sans-serif;color:#14233d"><p>DLE daily man-hour summary</p><table cellspacing="0" cellpadding="0" style="border-collapse:collapse"><tr>${head}</tr><tr>${body}</tr></table>${notes}</div>`;
}

export async function dispatchDaily(input: {
  date: string;
  revision: string;
  basis?: string;
  repo: DispatchRepository;
  mailer: { send: (message: ManHourMail) => Promise<unknown> };
}) {
  const basis = input.basis === 'approved' ? 'approved' : 'booked';
  const rows = await input.repo.allocations({ from: input.date, to: input.date });
  const recipients = await input.repo.reportRecipients(input.date);
  const results: Array<{ key: string; status: string }> = [];
  for (const recipient of recipients) {
    if (!['PM', 'COST_CONTROL'].includes(recipient.role) || !recipient.email || !recipient.active) continue;
    const scope = recipient.role === 'PM' ? recipient.projects || [] : null;
    if (recipient.role === 'PM' && (!Array.isArray(scope) || !scope.length)) continue;
    const selected = selectRows(rows, { from: input.date, to: input.date, basis }, scope);
    const summary = matrix(selected, 'trade', 'project');
    if (summary.grand.mh <= 0 && summary.grand.pers <= 0) continue;
    const key = `daily:${input.date}:${basis}:${input.revision}:${recipient.id}`;
    const claimed = await input.repo.claimDelivery(key, {
      email: recipient.email,
      role: recipient.role,
      date: input.date,
      basis,
      revision: input.revision,
      recipientId: recipient.id,
    });
    if (!claimed) {
      results.push({ key, status: 'skipped' });
      continue;
    }
    const projectList = recipient.role === 'PM' ? summary.cols : null;
    const text = dailySummaryText({
      pers: summary.grand.pers,
      reg: summary.grand.reg,
      ovt: summary.grand.ovt,
      mh: summary.grand.mh,
      basis,
      projects: projectList,
    });
    try {
      await input.mailer.send({
        to: recipient.email,
        subject: `DLE Daily Man-Hours | ${input.date} | ${basis} | revision ${input.revision}`,
        text,
        html: dailySummaryHtml(text),
        attachments: [{ filename: `Daily-${input.date}.xlsx`, content: workbook(summary) }],
        idempotencyKey: key,
      });
      await input.repo.finishDelivery(key, 'sent');
      results.push({ key, status: 'sent' });
    } catch (error) {
      await input.repo.finishDelivery(key, 'failed', String(error));
      results.push({ key, status: 'failed' });
    }
  }
  return results;
}
