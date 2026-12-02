'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AlertTriangle,
  Briefcase,
  Calendar,
  ChevronDown,
  Clock,
  Download,
  ExternalLink,
  Filter,
  FolderKanban,
  HardHat,
  MapPin,
  Moon,
  RefreshCw,
  RotateCcw,
  Timer,
  UserRound,
  Users,
  Wallet,
} from 'lucide-react';
import {
  availableHours,
  group,
  isApprovedStage,
  matrix,
  performance,
  searchRows,
  selectRows,
  totals,
  type Allocation,
  type Plan,
  type Totals,
} from '@/lib/project-man-hours/report';
import './man-hours-workspace.css';

const tabs = [
  'Overview',
  'Man-Hour Control',
  'Labour Cost',
  'Resource Utilization',
  'Discipline & WBS Analysis',
  'Forecast & Performance',
  'Timesheet Approvals',
  'Daily Summary',
] as const;

type Tab = (typeof tabs)[number];

const tabSlug: Record<Tab, string> = {
  Overview: 'overview',
  'Man-Hour Control': 'control',
  'Labour Cost': 'labour',
  'Resource Utilization': 'utilization',
  'Discipline & WBS Analysis': 'wbs',
  'Forecast & Performance': 'forecast',
  'Timesheet Approvals': 'approvals',
  'Daily Summary': 'daily',
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const IDLE = 'DL1949';

type Payload = {
  rows: Allocation[];
  plans: Plan[];
  holidays?: string[];
  months?: string[];
  costAccess: boolean;
  canAdminister: boolean;
  error?: string;
};

type Applied = {
  from: string;
  to: string;
  project: string;
  trade: string;
  workCenter: string;
  supervisor: string;
  location: string;
  manager: string;
  wbs: string;
  employee: string;
  workDate: string;
  approval: string;
};

type Delivery = {
  key: string;
  role: string;
  email: string;
  reportDate: string;
  basis: string;
  revision: string;
  status: string;
  error: string;
};

const blank = (): Applied => ({
  from: '', to: '', project: '', trade: '', workCenter: '', supervisor: '', location: '', manager: '', wbs: '', employee: '', workDate: '', approval: '',
});

const hrs = (value: number | null | undefined, digits = 1) => {
  if (value == null || !Number.isFinite(value)) return '—';
  const rounded = Math.round(value * 10) / 10;
  const fraction = Math.abs(rounded - Math.round(rounded)) < 0.05 ? 0 : digits;
  return rounded.toLocaleString('en-NG', { minimumFractionDigits: fraction, maximumFractionDigits: fraction });
};

const naira = (kobo: number | null | undefined, access: boolean) => {
  if (!access) return 'Restricted';
  if (kobo == null) return 'Not available';
  return `₦${(kobo / 100).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

const pct = (value: number | null | undefined) => (value == null || !Number.isFinite(value) ? '—' : `${(value * 100).toFixed(1)}%`);

const prettyDate = (iso: string) => {
  if (!iso) return '—';
  const [year, month, day] = iso.split('-');
  return `${Number(day)} ${MONTHS[Number(month) - 1]} ${year}`;
};

const shortMonth = (key: string) => `${MONTHS[Number(key.slice(5, 7)) - 1]}-${key.slice(2, 4)}`;

const shiftDate = (iso: string, days: number) => {
  const date = new Date(`${iso}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

const lagosToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

const defaultWindow = () => {
  const to = lagosToday();
  const start = new Date(`${to}T12:00:00Z`);
  start.setUTCMonth(start.getUTCMonth() - 5);
  const from = `${start.getUTCFullYear()}-${String(start.getUTCMonth() + 1).padStart(2, '0')}-01`;
  return { from, to };
};

const lastDay = (month: string) => String(new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate()).padStart(2, '0');

const periodLabel = (from: string, to: string) => {
  if (!from || !to) return 'All periods';
  const start = `${MONTHS[Number(from.slice(5, 7)) - 1]} ${from.slice(0, 4)}`;
  const end = `${MONTHS[Number(to.slice(5, 7)) - 1]} ${to.slice(0, 4)}`;
  if (from.slice(0, 7) === to.slice(0, 7)) return `${start} (01 – ${to.slice(8, 10)} ${MONTHS[Number(to.slice(5, 7)) - 1]} ${to.slice(0, 4)})`;
  return `${start} – ${end}`;
};

const priorWindow = (from: string, to: string) => {
  if (!from || !to || from > to) return null;
  const start = new Date(`${from}T12:00:00Z`).getTime();
  const end = new Date(`${to}T12:00:00Z`).getTime();
  const span = Math.round((end - start) / 86400000) + 1;
  const prevTo = shiftDate(from, -1);
  return { from: shiftDate(prevTo, -(span - 1)), to: prevTo };
};

const changeHint = (current: number, prior: number, label: string) => {
  if (!prior && !current) return { text: `No ${label}`, tone: 'flat' };
  if (!prior) return { text: `New vs ${label}`, tone: 'up' };
  const delta = ((current - prior) / prior) * 100;
  const tone = delta > 0.05 ? 'up' : delta < -0.05 ? 'down' : 'flat';
  return { text: `${delta > 0 ? '+' : ''}${delta.toFixed(1)}% vs ${label}`, tone };
};

const budgetStatus = (actual: number, plan: number | null | undefined) => {
  if (plan == null || plan <= 0) return 'Not Configured';
  const ratio = actual / plan;
  if (ratio > 1) return 'Over Budget';
  if (ratio >= 0.85) return 'Approaching';
  return 'On Track';
};

const pillTone = (status: string) => {
  if (status === 'Over Budget' || status === 'Rejected' || status === 'Returned') return 'bad';
  if (status === 'Approaching' || status === 'In Review' || status === 'PM Partially Approved') return 'warn';
  if (status === 'Not Configured' || status === 'Not Available' || status === 'Draft') return 'muted';
  if (status === 'Supervisor Approved') return 'purple';
  if (status === 'Cost Control Approved' || status === 'Submitted') return 'warn';
  if (status === 'PM Approved' || status === 'Consolidation') return 'info';
  return 'ok';
};

const sheets = (rows: Allocation[]) => new Set(rows.map((row) => row.timesheetId || row.id)).size;

const nameOf = (plans: Plan[], rows: Allocation[], code: string) => {
  const named = rows.find((row) => row.project === code && row.projectName && row.projectName !== code)?.projectName
    || plans.find((plan) => plan.project === code)?.name
    || '';
  return named && named !== code ? named : '';
};

const titleOf = (plans: Plan[], rows: Allocation[], code: string) => {
  const name = nameOf(plans, rows, code);
  return name ? `${code} – ${name}` : code;
};

const managerOf = (plans: Plan[], row: Allocation) => row.manager || plans.find((plan) => plan.project === row.project)?.manager || '';

const narrow = (rows: Allocation[], applied: Applied, plans: Plan[], dates?: { from?: string; to?: string }) => {
  const selected = selectRows(rows, {
    from: dates?.from ?? applied.from,
    to: dates?.to ?? applied.to,
    project: applied.project,
    trade: applied.trade,
    supervisor: applied.supervisor,
    location: applied.location,
    includeReturned: true,
    basis: 'booked',
  }, null).filter((row) => {
    if (applied.manager && managerOf(plans, row) !== applied.manager) return false;
    if (applied.wbs && row.wbs !== applied.wbs) return false;
    if (applied.workCenter && (row.workCenter || 'Unclassified') !== applied.workCenter) return false;
    if (applied.employee && row.person !== applied.employee && row.employee !== applied.employee) return false;
    if (applied.approval && row.status !== applied.approval) return false;
    return true;
  });
  return selected;
};

const bookedOnly = (rows: Allocation[]) => rows.filter((row) => row.status !== 'Returned');

const splitKinds = (rows: Allocation[], holidays: Set<string>) => {
  const parts = { regular: 0, overtime: 0, sunday: 0, ph: 0, night: 0 };
  for (const row of rows) {
    const mh = row.reg + row.ovt;
    const night = Math.min(row.night, mh);
    const overtime = Math.min(row.ovt, mh - night);
    const regular = mh - night - overtime;
    const day = new Date(`${row.date}T12:00:00Z`).getUTCDay();
    parts.night += night;
    if (holidays.has(row.date)) parts.ph += regular + overtime;
    else if (day === 0) parts.sunday += regular + overtime;
    else {
      parts.regular += regular;
      parts.overtime += overtime;
    }
  }
  return parts;
};

const monthKeys = (from: string, to: string, rows: Allocation[]) => {
  const start = (from || rows.reduce((min, row) => (row.date && row.date < min ? row.date : min), '9999-99-99')).slice(0, 7);
  const end = (to || rows.reduce((max, row) => (row.date > max ? row.date : max), '0000-00')).slice(0, 7);
  if (start.length !== 7 || end.length !== 7 || start > end) {
    return [...new Set(rows.map((row) => row.date.slice(0, 7)).filter((key) => key.length === 7))].sort();
  }
  const keys: string[] = [];
  let year = Number(start.slice(0, 4));
  let month = Number(start.slice(5, 7));
  const endYear = Number(end.slice(0, 4));
  const endMonth = Number(end.slice(5, 7));
  while ((year < endYear || (year === endYear && month <= endMonth)) && keys.length < 18) {
    keys.push(`${year}-${String(month).padStart(2, '0')}`);
    month += 1;
    if (month === 13) { month = 1; year += 1; }
  }
  return keys;
};

const series = (rows: Allocation[], from: string, to: string) => {
  const span = from && to ? Math.round((Date.parse(to) - Date.parse(from)) / 86400000) : rows.length;
  const mode: 'day' | 'week' | 'month' = span > 120 ? 'month' : span > 45 ? 'week' : 'day';
  const buckets = new Map<string, { label: string; approved: number; productive: number; sort: string }>();
  for (const row of rows) {
    if (row.status === 'Returned') continue;
    const key = mode === 'month' ? row.date.slice(0, 7) : mode === 'week' ? shiftDate(row.date, -new Date(`${row.date}T12:00:00Z`).getUTCDay()) : row.date;
    const current = buckets.get(key) || {
      label: mode === 'month' ? shortMonth(key) : mode === 'week' ? prettyDate(key) : key.slice(8),
      approved: 0,
      productive: 0,
      sort: key,
    };
    const mh = row.reg + row.ovt;
    if (isApprovedStage(row.status)) current.approved += mh;
    if (row.project !== IDLE) current.productive += mh;
    buckets.set(key, current);
  }
  return [...buckets.values()].sort((a, b) => a.sort.localeCompare(b.sort));
};

const hourly = (rows: Allocation[]) => {
  const buckets = Array.from({ length: 17 }, (_, index) => ({ hour: `${String(index + 6).padStart(2, '0')}:00`, hours: 0 }));
  const spread = (hours: number, from: number, to: number) => {
    const slice = hours / (to - from + 1);
    for (let hour = from; hour <= to; hour += 1) {
      const bucket = buckets[hour - 6];
      if (bucket) bucket.hours += slice;
    }
  };
  for (const row of bookedOnly(rows)) {
    const night = Math.min(row.night, row.reg + row.ovt);
    spread(row.reg + row.ovt - night, 7, 16);
    spread(night, 18, 22);
  }
  return buckets;
};

const lastDays = (rows: Allocation[], end: string) => {
  if (!end) return [];
  return Array.from({ length: 7 }, (_, index) => {
    const date = shiftDate(end, index - 6);
    const mh = bookedOnly(rows.filter((row) => row.date === date)).reduce((sum, row) => sum + row.reg + row.ovt, 0);
    return { label: prettyDate(date).slice(0, 6), hours: Math.round(mh * 10) / 10 };
  });
};

function Kpi({ icon, tone, label, value, hint, hintTone }: { icon: React.ReactNode; tone: string; label: string; value: string; hint?: string; hintTone?: string }) {
  return (
    <article className="mh-kpi">
      <span className={`mh-kpi-icon ${tone}`}>{icon}</span>
      <div>
        <p>{label}</p>
        <strong>{value}</strong>
        {hint ? <small className={hintTone}>{hint}</small> : null}
      </div>
    </article>
  );
}

function Field({ label, value, onChange, options, icon }: { label: string; value: string; onChange: (value: string) => void; options: { value: string; label: string }[]; icon: React.ReactNode }) {
  return (
    <label className="mh-field">
      <span>{label}</span>
      <div className="mh-select">
        <span className="lead">{icon}</span>
        <select value={value} onChange={(event) => onChange(event.target.value)}>
          {options.map((option) => <option key={option.value || 'all'} value={option.value}>{option.label}</option>)}
        </select>
        <ChevronDown className="chev" size={14} />
      </div>
    </label>
  );
}

function Seg({ value, options, onChange }: { value: string; options: string[]; onChange: (value: string) => void }) {
  return (
    <div className="mh-seg">
      {options.map((option) => <button key={option} type="button" className={value === option ? 'on' : ''} onClick={() => onChange(option)}>{option}</button>)}
    </div>
  );
}

function Pill({ status }: { status: string }) {
  return <span className={`mh-pill ${pillTone(status)}`}>{status}</span>;
}

function ChartBox({ height, children }: { height: number; children: React.ReactNode }) {
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  if (!ready) return <div style={{ height }} />;
  return <div style={{ width: '100%', height }}>{children}</div>;
}

function Donut({ slices, center, sub }: { slices: { name: string; value: number; color: string }[]; center: string; sub: string }) {
  const data = slices.filter((slice) => slice.value > 0);
  const total = slices.reduce((sum, slice) => sum + slice.value, 0) || 1;
  return (
    <div className="mh-donut-wrap">
      <div className="mh-donut-chart">
        <ChartBox height={176}>
          <ResponsiveContainer>
            <PieChart>
              <Pie data={data.length ? data : [{ name: 'None', value: 1, color: '#e2e8f0' }]} dataKey="value" nameKey="name" innerRadius={58} outerRadius={78} paddingAngle={2} stroke="none">
                {(data.length ? data : [{ name: 'None', value: 1, color: '#e2e8f0' }]).map((slice) => <Cell key={slice.name} fill={slice.color} />)}
              </Pie>
              <Tooltip formatter={(value) => hrs(Number(value))} />
            </PieChart>
          </ResponsiveContainer>
        </ChartBox>
        <div className="mh-donut-center"><strong>{center}</strong><span>{sub}</span></div>
      </div>
      <ul className="mh-legend">
        {slices.map((slice) => (
          <li key={slice.name}><i style={{ background: slice.color }} />{slice.name}<b>{hrs(slice.value)} ({((slice.value / total) * 100).toFixed(1)}%)</b></li>
        ))}
      </ul>
    </div>
  );
}

function Gauge({ value, caption }: { value: number | null; caption: string }) {
  const ratio = value == null ? 0 : Math.max(0, Math.min(value, 1));
  const length = Math.PI * 70;
  return (
    <div>
      <svg viewBox="0 0 180 110" className="mh-gauge">
        <path d="M20 95 A70 70 0 0 1 160 95" fill="none" stroke="#e8eef6" strokeWidth="14" strokeLinecap="round" />
        <path d="M20 95 A70 70 0 0 1 160 95" fill="none" stroke="#22c55e" strokeWidth="14" strokeLinecap="round" strokeDasharray={`${length * ratio} ${length}`} />
        <text x="90" y="86" textAnchor="middle" fontSize="22" fontWeight="700" fill="#0f172a">{value == null ? '—' : `${(ratio * 100).toFixed(1)}%`}</text>
      </svg>
      <p className="mh-gauge-caption">{caption}</p>
    </div>
  );
}

function HBars({ rows, color }: { rows: { label: string; value: number; text?: string }[]; color: string }) {
  const max = Math.max(...rows.map((row) => row.value), 1);
  if (!rows.length) return <p className="mh-empty">No figures in this selection.</p>;
  return (
    <div className="mh-hbars">
      {rows.map((row) => (
        <div key={row.label} className="mh-hbar">
          <span title={row.label}>{row.label}</span>
          <div><i style={{ width: `${(row.value / max) * 100}%`, background: color }} /></div>
          <b>{row.text || hrs(row.value)}</b>
        </div>
      ))}
    </div>
  );
}

function Spark({ values }: { values: number[] }) {
  if (values.length < 2) return <span>—</span>;
  const max = Math.max(...values, 1);
  const points = values.map((value, index) => `${(index / (values.length - 1)) * 72},${22 - (value / max) * 18}`).join(' ');
  return <svg width="72" height="24" className="mh-spark"><polyline points={points} fill="none" stroke="#22c55e" strokeWidth="1.8" /></svg>;
}

function Pager({ page, pages, total, onPage }: { page: number; pages: number; total: number; onPage: (page: number) => void }) {
  const from = total ? (page - 1) * 10 + 1 : 0;
  const to = Math.min(total, page * 10);
  const buttons = Array.from({ length: Math.min(pages, 5) }, (_, index) => index + 1);
  return (
    <div className="mh-pager">
      <span>Showing {from} to {to} of {total.toLocaleString('en-NG')}</span>
      <div className="mh-pager-btns">
        <button type="button" onClick={() => onPage(Math.max(1, page - 1))} aria-label="Previous page">‹</button>
        {buttons.map((item) => <button key={item} type="button" className={item === page ? 'on' : ''} onClick={() => onPage(item)}>{item}</button>)}
        {pages > 5 ? <button type="button" onClick={() => onPage(pages)}>{pages}</button> : null}
        <button type="button" onClick={() => onPage(Math.min(pages, page + 1))} aria-label="Next page">›</button>
      </div>
      <span>10 / page</span>
    </div>
  );
}

const axis = { fontSize: 11, fill: '#64748b' };

export function ManHoursWorkspace() {
  const [tab, setTab] = useState<Tab>('Overview');
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const opening = defaultWindow();
  const [draft, setDraft] = useState<Applied>({ ...blank(), ...opening, workDate: opening.to });
  const [applied, setApplied] = useState<Applied>({ ...blank(), ...opening, workDate: opening.to });
  const [exportOpen, setExportOpen] = useState(false);
  const [drill, setDrill] = useState<Allocation[] | null>(null);
  const [needle, setNeedle] = useState('');
  const [mail, setMail] = useState<Delivery[]>([]);
  const [mailDate, setMailDate] = useState('');
  const [mailRevision, setMailRevision] = useState('2');
  const [mailNote, setMailNote] = useState('');
  const [sending, setSending] = useState(false);
  const loaded = useRef(false);
  const rangeRef = useRef(opening);
  const covered = useRef<{ from: string; to: string } | null>(null);

  const load = async (fresh = false) => {
    const visible = rangeRef.current;
    const earlier = priorWindow(visible.from, visible.to);
    const from = earlier?.from || visible.from;
    const to = visible.to;
    if (!loaded.current || fresh) setLoading(true);
    const params = new URLSearchParams({ basis: 'booked', includeReturned: '1', from, to });
    if (fresh) params.set('fresh', '1');
    try {
      const response = await fetch(`/api/project-man-hours/data?${params}`, { cache: 'no-store' });
      const body = await response.json() as Payload;
      if (!response.ok) throw new Error(body.error || 'Unable to load man-hours.');
      setData(body);
      setError('');
      loaded.current = true;
      covered.current = { from, to };
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to load man-hours.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 120000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!data?.rows.length || !applied.from) return;
    const latest = data.rows.reduce((max, row) => (row.date >= applied.from && (!applied.to || row.date <= applied.to) && row.date > max ? row.date : max), '');
    if (!latest) return;
    const currentDate = applied.workDate;
    const currentIsVisible = Boolean(currentDate && currentDate >= applied.from && (!applied.to || currentDate <= applied.to) && data.rows.some((row) => row.date === currentDate));
    if (currentIsVisible) return;
    setApplied((current) => ({ ...current, workDate: latest }));
    setDraft((current) => ({ ...current, workDate: latest }));
    setMailDate(latest);
  }, [data, applied.from, applied.to, applied.workDate]);

  useEffect(() => {
    if (tab !== 'Daily Summary') return;
    void fetch('/api/project-man-hours/deliveries', { cache: 'no-store' })
      .then((response) => response.json())
      .then((body: { rows?: Delivery[] }) => setMail(body.rows || []))
      .catch(() => setMail([]));
  }, [tab]);

  const plans = data?.plans || [];
  const holidays = useMemo(() => new Set((data?.holidays || []).map((date) => date.slice(0, 10))), [data?.holidays]);
  const costAccess = Boolean(data?.costAccess);
  const rows = useMemo(() => narrow(data?.rows || [], applied, plans), [data?.rows, applied, plans]);
  const prior = useMemo(() => {
    const window = priorWindow(applied.from, applied.to);
    return window ? bookedOnly(narrow(data?.rows || [], applied, plans, window)) : [];
  }, [data?.rows, applied, plans]);
  const live = useMemo(() => bookedOnly(rows), [rows]);
  const workDate = applied.workDate || live.reduce((max, row) => (row.date > max ? row.date : max), '');
  const dayRows = useMemo(() => {
    if (applied.from && workDate && (workDate < applied.from || (applied.to && workDate > applied.to))) return [];
    return bookedOnly(narrow(data?.rows || [], { ...applied, from: '', to: '' }, plans).filter((row) => row.date === workDate));
  }, [data?.rows, applied, plans, workDate]);
  const priorDay = useMemo(() => bookedOnly((data?.rows || []).filter((row) => row.date === shiftDate(workDate, -1) && (!applied.project || row.project === applied.project))), [data?.rows, workDate, applied.project]);

  const options = useMemo(() => {
    const all = data?.rows || [];
    const unique = (values: string[]) => [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b));
    const months = (data?.months?.length ? data.months : unique(all.map((row) => row.date.slice(0, 7)))).filter((month) => /^\d{4}-\d{2}$/.test(month));
    const window = defaultWindow();
    const periods = [...new Map([
      [`${window.from}|${window.to}`, periodLabel(window.from, window.to)],
      ...months.map((month) => [`${month}-01|${month}-${lastDay(month)}`, periodLabel(`${month}-01`, `${month}-${lastDay(month)}`)] as const),
    ]).entries()].map(([value, label]) => ({ value, label }));
    return {
      periods,
      projects: unique(all.map((row) => row.project)).map((code) => ({ value: code, label: titleOf(plans, all, code) })),
      trades: unique(all.map((row) => row.trade)),
      workCentres: unique(all.map((row) => row.workCenter || 'Unclassified')),
      supervisors: unique(all.map((row) => row.supervisor)),
      locations: unique(all.map((row) => row.location)),
      managers: unique([...all.map((row) => managerOf(plans, row)), ...plans.map((plan) => plan.manager || '')]),
      wbs: unique(all.map((row) => row.wbs)),
      people: unique(all.map((row) => row.employee || row.person)),
      statuses: unique(all.map((row) => row.status)),
      dates: unique(all.filter((row) => (!applied.from || row.date >= applied.from) && (!applied.to || row.date <= applied.to)).map((row) => row.date)).reverse(),
    };
  }, [data, applied.from, applied.to, plans]);

  const set = (key: keyof Applied, value: string) => setDraft((current) => ({ ...current, [key]: value }));

  const exportHref = (format: 'xlsx' | 'pdf') => {
    const params = new URLSearchParams({ format, tab: tabSlug[tab], basis: 'booked', includeReturned: '1' });
    const from = tab === 'Daily Summary' || tab === 'Man-Hour Control' ? workDate : applied.from;
    const to = tab === 'Daily Summary' || tab === 'Man-Hour Control' ? workDate : applied.to;
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    if (applied.project) params.set('project', applied.project);
    if (applied.trade) params.set('trade', applied.trade);
    if (applied.workCenter) params.set('workCenter', applied.workCenter);
    if (applied.supervisor) params.set('supervisor', applied.supervisor);
    if (applied.location) params.set('location', applied.location);
    return `/api/project-man-hours/export?${params}`;
  };

  const sendMail = async (event: React.FormEvent) => {
    event.preventDefault();
    setSending(true);
    setMailNote('');
    try {
      const response = await fetch('/api/project-man-hours/deliveries', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date: mailDate, revision: mailRevision, basis: 'booked' }),
      });
      const body = await response.json() as { error?: string; results?: { status: string }[] };
      if (!response.ok) throw new Error(body.error || 'Unable to send the summary.');
      const sent = (body.results || []).filter((item) => item.status === 'sent').length;
      setMailNote(sent ? `Sent ${sent} summary ${sent === 1 ? 'mail' : 'mails'}.` : 'No new mail was sent. Recipients were already delivered, or the day has no hours.');
      const listed = await fetch('/api/project-man-hours/deliveries', { cache: 'no-store' }).then((item) => item.json()) as { rows?: Delivery[] };
      setMail(listed.rows || []);
    } catch (cause) {
      setMailNote(cause instanceof Error ? cause.message : 'Unable to send the summary.');
    } finally {
      setSending(false);
    }
  };

  const periodValue = draft.from && draft.to ? `${draft.from}|${draft.to}` : '';
  const choosePeriod = (value: string) => {
    const [from, to] = value.split('|');
    setDraft((current) => ({ ...current, from: from || '', to: to || '' }));
  };

  const view = {
    rows: live,
    all: rows,
    prior,
    plans,
    holidays,
    costAccess,
    capacity: availableHours(live, applied.from, applied.to, [...holidays]),
    workDate,
    dayRows,
    priorDay,
    open: setDrill,
  };

  return (
    <div className="mh-page">
      <header className="mh-head">
        <div>
          <p className="mh-kicker">PROJECTS & ENGINEERING</p>
          <h1>Timesheets & Man-Hours</h1>
          <p>Project man-hours, labour cost and performance control. Actual hours are sourced from Timesheet Management (approved records).</p>
        </div>
        <div className="mh-head-actions">
          <Link className="mh-btn" href="/timesheet-management">Open Timesheet Management <ExternalLink size={14} /></Link>
          <div className="mh-export">
            <button type="button" className="mh-btn" onClick={() => setExportOpen((open) => !open)}>
              <Download size={14} /> Export <ChevronDown size={14} />
            </button>
            {exportOpen ? (
              <div className="mh-menu">
                <a href={exportHref('xlsx')} onClick={() => setExportOpen(false)}>Excel workbook</a>
                <a href={exportHref('pdf')} onClick={() => setExportOpen(false)}>PDF summary</a>
              </div>
            ) : null}
          </div>
          <button type="button" className="mh-btn primary" onClick={() => void load(true)} disabled={loading}>
            <RefreshCw size={14} /> Refresh
          </button>
        </div>
      </header>

      <nav className="mh-tabs">
        {tabs.map((item) => <button key={item} type="button" className={tab === item ? 'on' : ''} onClick={() => setTab(item)}>{item}</button>)}
      </nav>

      <form className="mh-filters" onSubmit={(event) => {
        event.preventDefault();
        const next = draft.from && draft.to ? draft : { ...draft, ...defaultWindow() };
        const earlier = priorWindow(next.from, next.to);
        const needFrom = earlier?.from || next.from;
        const have = covered.current;
        rangeRef.current = { from: next.from, to: next.to };
        setDraft(next);
        setApplied(next);
        if (!have || needFrom < have.from || next.to > have.to) void load(true);
      }}>
        {tab === 'Daily Summary' ? <Field label="Work Date" icon={<Calendar size={14} />} value={draft.workDate} onChange={(value) => set('workDate', value)} options={[{ value: '', label: 'Latest work date' }, ...options.dates.slice(0, 60).map((date) => ({ value: date, label: prettyDate(date) }))]} /> : null}
        {tab === 'Man-Hour Control' ? <Field label="Project" icon={<FolderKanban size={14} />} value={draft.project} onChange={(value) => set('project', value)} options={[{ value: '', label: 'All Projects' }, ...options.projects]} /> : null}
        {tab === 'Man-Hour Control' ? <Field label="Date" icon={<Calendar size={14} />} value={draft.workDate} onChange={(value) => set('workDate', value)} options={[{ value: '', label: 'Latest work date' }, ...options.dates.slice(0, 60).map((date) => ({ value: date, label: prettyDate(date) }))]} /> : null}
        {tab !== 'Man-Hour Control' ? (
          <Field
            label={tab === 'Labour Cost' || tab === 'Resource Utilization' || tab === 'Discipline & WBS Analysis' || tab === 'Forecast & Performance' ? 'Reporting Period' : 'Timesheet Period'}
            icon={<Calendar size={14} />}
            value={periodValue}
            onChange={choosePeriod}
            options={options.periods}
          />
        ) : null}
        {tab !== 'Man-Hour Control' ? <Field label="Project" icon={<FolderKanban size={14} />} value={draft.project} onChange={(value) => set('project', value)} options={[{ value: '', label: 'All Projects' }, ...options.projects]} /> : null}
        {tab === 'Overview' || tab === 'Resource Utilization' || tab === 'Forecast & Performance' ? <Field label="Project Manager" icon={<UserRound size={14} />} value={draft.manager} onChange={(value) => set('manager', value)} options={[{ value: '', label: 'All Project Managers' }, ...options.managers.map((item) => ({ value: item, label: item }))]} /> : null}
        {tab === 'Discipline & WBS Analysis' || tab === 'Forecast & Performance' ? <Field label="WBS Level" icon={<Briefcase size={14} />} value={draft.wbs} onChange={(value) => set('wbs', value)} options={[{ value: '', label: 'All Levels' }, ...options.wbs.map((item) => ({ value: item, label: item }))]} /> : null}
        {tab === 'Labour Cost' ? <Field label="Work Centre" icon={<HardHat size={14} />} value={draft.workCenter} onChange={(value) => set('workCenter', value)} options={[{ value: '', label: 'All Work Centres' }, ...options.workCentres.map((item) => ({ value: item, label: item }))]} /> : null}
        {tab !== 'Overview' && tab !== 'Forecast & Performance' && tab !== 'Labour Cost' ? <Field label={tab === 'Man-Hour Control' || tab === 'Timesheet Approvals' ? 'Discipline / Trade' : 'Trade / Discipline'} icon={<HardHat size={14} />} value={draft.trade} onChange={(value) => set('trade', value)} options={[{ value: '', label: 'All Trades' }, ...options.trades.map((item) => ({ value: item, label: item }))]} /> : null}
        {tab === 'Daily Summary' || tab === 'Man-Hour Control' ? <Field label="Supervisor" icon={<UserRound size={14} />} value={draft.supervisor} onChange={(value) => set('supervisor', value)} options={[{ value: '', label: 'All Supervisors' }, ...options.supervisors.map((item) => ({ value: item, label: item }))]} /> : null}
        {tab === 'Timesheet Approvals' ? <Field label="Approval Status" icon={<Filter size={14} />} value={draft.approval} onChange={(value) => set('approval', value)} options={[{ value: '', label: 'All Statuses' }, ...options.statuses.map((item) => ({ value: item, label: item }))]} /> : null}
        {tab === 'Timesheet Approvals' ? <Field label="Submitted By" icon={<Users size={14} />} value={draft.employee} onChange={(value) => set('employee', value)} options={[{ value: '', label: 'All Employees' }, ...options.people.map((item) => ({ value: item, label: item }))]} /> : null}
        {tab === 'Labour Cost' ? <Field label="Cost Category" icon={<Wallet size={14} />} value="Labour Cost" onChange={() => undefined} options={[{ value: 'Labour Cost', label: 'Labour Cost' }]} /> : null}
        {tab !== 'Labour Cost' && tab !== 'Timesheet Approvals' ? <Field label={tab === 'Man-Hour Control' ? 'Work Centre / Location' : 'Location / Site'} icon={<MapPin size={14} />} value={draft.location} onChange={(value) => set('location', value)} options={[{ value: '', label: 'All Locations' }, ...options.locations.map((item) => ({ value: item, label: item }))]} /> : null}
        {tab === 'Overview' ? <Field label="Discipline" icon={<HardHat size={14} />} value={draft.trade} onChange={(value) => set('trade', value)} options={[{ value: '', label: 'All Disciplines' }, ...options.trades.map((item) => ({ value: item, label: item }))]} /> : null}
        <div className="mh-filter-actions">
          <button type="button" className="mh-btn" onClick={() => {
            const next = { ...blank(), ...defaultWindow() };
            rangeRef.current = { from: next.from, to: next.to };
            setDraft(next);
            setApplied(next);
            const earlier = priorWindow(next.from, next.to);
            const needFrom = earlier?.from || next.from;
            const have = covered.current;
            if (!have || needFrom < have.from || next.to > have.to) void load(true);
          }}><RotateCcw size={14} /> Reset</button>
          <button type="submit" className="mh-btn primary"><Filter size={14} /> Apply Filters</button>
        </div>
      </form>

      {error ? <p className="mh-note">{error}</p> : null}
      {loading && !data ? <p className="mh-loading">Loading this reporting period…</p> : null}

      {tab === 'Overview' ? <Overview view={view} /> : null}
      {tab === 'Man-Hour Control' ? <Control view={view} source={bookedOnly(narrow(data?.rows || [], { ...applied, from: '', to: '' }, plans))} /> : null}
      {tab === 'Labour Cost' ? <Labour view={view} from={applied.from} to={applied.to} /> : null}
      {tab === 'Resource Utilization' ? <Resource view={view} from={applied.from} to={applied.to} /> : null}
      {tab === 'Discipline & WBS Analysis' ? <Wbs view={view} /> : null}
      {tab === 'Forecast & Performance' ? <Forecast view={view} from={applied.from} to={applied.to} /> : null}
      {tab === 'Timesheet Approvals' ? <Approvals view={view} /> : null}
      {tab === 'Daily Summary' ? <Daily view={view} /> : null}
      {tab === 'Daily Summary' ? (
        <section className="mh-card mh-mail">
          <h3>Daily summary mail</h3>
          <p>Project managers receive their projects. Cost Control receives every project. The workbook is PERS, REG, OVT and MH only.</p>
          {data?.canAdminister ? (
            <form onSubmit={sendMail}>
              <label>Work date<input type="date" value={mailDate} onChange={(event) => setMailDate(event.target.value)} required /></label>
              <label>Revision<input value={mailRevision} onChange={(event) => setMailRevision(event.target.value)} required /></label>
              <button className="mh-btn primary" type="submit" disabled={sending}>{sending ? 'Sending…' : 'Send correction'}</button>
            </form>
          ) : <p>Cost Control sends a corrected copy. The morning run is automatic.</p>}
          {mailNote ? <p>{mailNote}</p> : null}
          {mail.length ? (
            <table className="mh-log">
              <thead><tr><th>Date</th><th>Role</th><th>Status</th><th>Revision</th></tr></thead>
              <tbody>
                {mail.slice(0, 8).map((item) => (
                  <tr key={item.key}><td>{prettyDate(item.reportDate)}</td><td>{item.role}</td><td>{item.status}</td><td>{item.revision}</td></tr>
                ))}
              </tbody>
            </table>
          ) : null}
        </section>
      ) : null}

      {drill ? (
        <>
          <button type="button" className="mh-drawer-back" aria-label="Close details" onClick={() => setDrill(null)} />
          <aside className="mh-drawer">
            <header>
              <h3>Booking details</h3>
              <button type="button" className="mh-btn" onClick={() => setDrill(null)}>Close</button>
            </header>
            <input type="search" placeholder="Search employee, project, trade, reference" value={needle} onChange={(event) => setNeedle(event.target.value)} />
            <div className="mh-scroll">
              <table className="mh-table">
                <thead><tr><th>Date</th><th>Employee</th><th>Project</th><th>Trade</th><th className="num">REG</th><th className="num">OVT</th><th>Status</th></tr></thead>
                <tbody>
                  {searchRows(drill, needle).slice(0, 300).map((row) => (
                    <tr key={row.id}>
                      <td>{prettyDate(row.date)}</td>
                      <td>{row.employee || row.person}</td>
                      <td>{row.project}</td>
                      <td>{row.trade}</td>
                      <td className="num">{hrs(row.reg)}</td>
                      <td className="num">{hrs(row.ovt)}</td>
                      <td><Pill status={row.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </aside>
        </>
      ) : null}
    </div>
  );
}

type View = {
  rows: Allocation[];
  all: Allocation[];
  prior: Allocation[];
  plans: Plan[];
  holidays: Set<string>;
  costAccess: boolean;
  capacity: number | null;
  workDate: string;
  dayRows: Allocation[];
  priorDay: Allocation[];
  open: (rows: Allocation[]) => void;
};

function Overview({ view }: { view: View }) {
  const current = totals(view.rows);
  const previous = totals(view.prior);
  const approvedRows = view.rows.filter((row) => isApprovedStage(row.status));
  const approved = totals(approvedRows);
  const priorApproved = totals(view.prior.filter((row) => isApprovedStage(row.status)));
  const productive = view.rows.filter((row) => row.project !== IDLE).reduce((sum, row) => sum + row.reg + row.ovt, 0);
  const priorProductive = view.prior.filter((row) => row.project !== IDLE).reduce((sum, row) => sum + row.reg + row.ovt, 0);
  const people = new Set(view.rows.map((row) => row.person)).size;
  const priorPeople = new Set(view.prior.map((row) => row.person)).size;
  const ratio = approved.mh > 0 ? productive / approved.mh : current.mh > 0 ? productive / current.mh : null;
  const priorRatio = priorApproved.mh > 0 ? priorProductive / priorApproved.mh : null;
  const kinds = splitKinds(view.rows, view.holidays);
  const points = series(view.rows, '', '');
  const byProject = performance(view.rows, view.plans);
  const hoursTop = [...byProject].sort((a, b) => b.mh - a.mh).slice(0, 5).map((row) => ({ label: titleOf(view.plans, view.rows, row.name), value: row.mh }));
  const costTop = view.costAccess
    ? [...byProject].filter((row) => row.cost != null).sort((a, b) => (b.cost || 0) - (a.cost || 0)).slice(0, 5).map((row) => ({ label: titleOf(view.plans, view.rows, row.name), value: (row.cost || 0) / 100, text: naira(row.cost, true) }))
    : [];
  const buckets = { within: 0, approaching: 0, over: 0 };
  for (const row of byProject) {
    const status = budgetStatus(row.mh, row.budget);
    if (status === 'Over Budget') buckets.over += 1;
    else if (status === 'Approaching') buckets.approaching += 1;
    else if (status === 'On Track') buckets.within += 1;
  }
  const budgetKnown = byProject.some((row) => row.costBudget != null);
  const actualCost = current.cost;
  const budgetCost = byProject.reduce((sum, row) => (row.costBudget == null ? sum : (sum || 0) + row.costBudget), null as number | null);
  const variance = budgetCost != null && actualCost != null ? budgetCost - actualCost : null;
  const approvedHint = changeHint(approved.mh, priorApproved.mh, 'prior period');
  const productiveHint = changeHint(productive, priorProductive, 'prior period');
  const peopleHint = changeHint(people, priorPeople, 'prior period');
  const ratioHint = ratio != null && priorRatio != null ? { text: `${((ratio - priorRatio) * 100) >= 0 ? '+' : ''}${((ratio - priorRatio) * 100).toFixed(1)} pp`, tone: ratio >= (priorRatio || 0) ? 'up' : 'down' } : { text: 'No prior period', tone: 'flat' };
  const util = view.capacity ? current.mh / view.capacity : null;

  return (
    <>
      <section className="mh-kpis cols-7">
        <Kpi icon={<Clock size={16} />} tone="blue" label="Approved Hours" value={`${hrs(approved.mh, 1)} hrs`} hint={approvedHint.text} hintTone={approvedHint.tone} />
        <Kpi icon={<Timer size={16} />} tone="green" label="Productive Hours" value={`${hrs(productive)} hrs`} hint={productiveHint.text} hintTone={productiveHint.tone} />
        <Kpi icon={<Users size={16} />} tone="purple" label="Employees Utilized" value={people.toLocaleString('en-NG')} hint={peopleHint.text} hintTone={peopleHint.tone} />
        <Kpi icon={<Briefcase size={16} />} tone="indigo" label="Productive Hours Ratio" value={pct(ratio)} hint={ratioHint.text} hintTone={ratioHint.tone} />
        <Kpi icon={<AlertTriangle size={16} />} tone="red" label="Labour Budget" value={!view.costAccess ? 'Restricted' : budgetKnown && budgetCost != null ? naira(budgetCost, true) : 'Not Configured'} hint={budgetKnown ? 'Approved labour budget' : 'No approved budget'} />
        <Kpi icon={<Wallet size={16} />} tone="amber" label="Actual Labour Cost" value={!view.costAccess ? 'Restricted' : actualCost == null ? 'Not Available' : naira(actualCost, true)} hint={actualCost == null ? 'Configure cost rates' : 'From approved rates'} hintTone={actualCost == null ? 'down' : 'up'} />
        <Kpi icon={<Timer size={16} />} tone="green" label="Budget Variance" value={!view.costAccess ? 'Restricted' : variance == null ? 'Not Configured' : naira(variance, true)} hint={variance == null ? 'Budget not configured' : variance >= 0 ? 'Under budget' : 'Over budget'} hintTone={variance == null ? 'flat' : variance >= 0 ? 'up' : 'down'} />
      </section>
      <section className="mh-grid-3">
        <article className="mh-card">
          <div className="mh-card-head"><h3>Man-Hours Trend</h3></div>
          <div className="mh-card-body">
            <ChartBox height={240}>
              <ResponsiveContainer>
                <BarChart data={points}>
                  <CartesianGrid stroke="#eef2f7" vertical={false} />
                  <XAxis dataKey="label" tick={axis} axisLine={false} tickLine={false} />
                  <YAxis tick={axis} axisLine={false} tickLine={false} />
                  <Tooltip />
                  <Legend />
                  <Bar dataKey="approved" name="Approved Hours" fill="#2563eb" radius={[3, 3, 0, 0]} />
                  <Bar dataKey="productive" name="Productive Hours" fill="#93c5fd" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </ChartBox>
          </div>
        </article>
        <article className="mh-card">
          <div className="mh-card-head"><h3>Hours by Work Type</h3></div>
          <div className="mh-card-body">
            <Donut
              center={hrs(current.mh)}
              sub="Total Hours"
              slices={[
                { name: 'Regular', value: kinds.regular, color: '#2563eb' },
                { name: 'Overtime', value: kinds.overtime, color: '#f59e0b' },
                { name: 'Sunday', value: kinds.sunday, color: '#8b5cf6' },
                { name: 'Public Holiday', value: kinds.ph, color: '#ec4899' },
                { name: 'Night', value: kinds.night, color: '#6366f1' },
              ]}
            />
          </div>
        </article>
        <article className="mh-card">
          <div className="mh-card-head"><h3>Man-Hour Utilization</h3></div>
          <div className="mh-card-body">
            <Gauge value={util} caption={view.capacity ? `Actual ${hrs(current.mh)} hrs · Capacity ${hrs(view.capacity)} hrs` : 'Available capacity needs a reporting period'} />
          </div>
        </article>
      </section>
      <section className="mh-grid-3">
        <article className="mh-card"><div className="mh-card-head"><h3>Top 5 Projects by Man-Hours</h3></div><div className="mh-card-body"><HBars rows={hoursTop} color="#2563eb" /></div></article>
        <article className="mh-card"><div className="mh-card-head"><h3>Top 5 Projects by Labour Cost</h3></div><div className="mh-card-body">{view.costAccess ? <HBars rows={costTop} color="#7c3aed" /> : <p className="mh-empty">Labour cost is restricted for this role.</p>}</div></article>
        <article className="mh-card">
          <div className="mh-card-head"><h3>Project Budget Performance</h3></div>
          <div className="mh-card-body">
            <Donut
              center={naira(actualCost, view.costAccess)}
              sub={variance == null ? 'Budget not configured' : `Variance ${naira(variance, view.costAccess)}`}
              slices={[
                { name: 'Within Budget', value: buckets.within, color: '#22c55e' },
                { name: 'Approaching Budget', value: buckets.approaching, color: '#f59e0b' },
                { name: 'Over Budget', value: buckets.over, color: '#ef4444' },
              ]}
            />
          </div>
        </article>
      </section>
      <Register view={view} />
    </>
  );
}

function Register({ view }: { view: View }) {
  const rows = performance(view.rows, view.plans);
  const months = monthKeys('', '', view.rows);
  return (
    <article className="mh-card">
      <div className="mh-card-head">
        <h3>Project Performance Register</h3>
        <button type="button" className="mh-btn" onClick={() => view.open(view.rows)}>View Details</button>
      </div>
      <div className="mh-scroll">
        <table className="mh-table">
          <thead>
            <tr>
              <th>Project Code</th><th>Project Name</th><th>Project Manager</th><th className="num">Planned MH</th><th className="num">Actual MH</th><th className="num">Utilization</th>
              <th className="num">Labour Budget</th><th className="num">Actual Labour Cost</th><th className="num">Variance (₦)</th><th className="num">Budget %</th><th>Status</th><th>Trend</th>
            </tr>
          </thead>
          <tbody>
            {rows.length ? rows.map((row) => {
              const plan = view.plans.find((item) => item.project === row.name);
              const status = budgetStatus(row.mh, row.budget);
              const budgetPct = row.costBudget && row.cost != null ? row.cost / row.costBudget : null;
              const spark = months.map((month) => view.rows.filter((item) => item.project === row.name && item.date.slice(0, 7) === month).reduce((sum, item) => sum + item.reg + item.ovt, 0));
              return (
                <tr key={row.name}>
                  <td>{row.name}</td>
                  <td>{nameOf(view.plans, view.rows, row.name) || row.name}</td>
                  <td>{plan?.manager || '—'}</td>
                  <td className="num">{row.budget == null ? '—' : `${hrs(row.budget)} hrs`}</td>
                  <td className="num">{hrs(row.mh)} hrs</td>
                  <td className="num">{row.consumption == null ? '—' : <Pill status={`${(row.consumption * 100).toFixed(1)}%`} />}</td>
                  <td className="num">{naira(row.costBudget, view.costAccess)}</td>
                  <td className="num">{naira(row.cost, view.costAccess)}</td>
                  <td className="num">{naira(row.variance, view.costAccess)}</td>
                  <td className="num">{pct(budgetPct)}</td>
                  <td><Pill status={status} /></td>
                  <td><Spark values={spark} /></td>
                </tr>
              );
            }) : <tr><td colSpan={12} className="mh-empty">No bookings in this selection.</td></tr>}
          </tbody>
        </table>
      </div>
    </article>
  );
}

function Control({ view, source }: { view: View; source: Allocation[] }) {
  const [mode, setMode] = useState('By Project');
  const day = totals(view.dayRows);
  const previous = totals(view.priorDay);
  const peopleHint = changeHint(day.pers, previous.pers, 'prior day');
  const hourHint = changeHint(day.mh, previous.mh, 'prior day');
  const trades = new Set(view.dayRows.map((row) => row.trade)).size;
  const projects = new Set(view.dayRows.map((row) => row.project)).size;
  const byTrade = group(view.dayRows, 'trade').sort((a, b) => b.mh - a.mh);
  const top = byTrade.slice(0, 5);
  const other = byTrade.slice(5).reduce((sum, row) => sum + row.mh, 0);
  const scoped = source.filter((row) => row.status !== 'Returned');
  const grain = mode === 'By Trade' ? 'trade' : mode === 'By Supervisor' ? 'supervisor' : mode === 'By Work Centre' ? 'location' : 'project';
  const grouped = group(view.dayRows, grain).sort((a, b) => b.mh - a.mh);
  const grand = day.mh || 1;

  return (
    <>
      <section className="mh-kpis cols-6">
        <Kpi icon={<Clock size={16} />} tone="blue" label="Total Man-Hours (Day)" value={`${hrs(day.mh)} hrs`} hint={hourHint.text} hintTone={hourHint.tone} />
        <Kpi icon={<Users size={16} />} tone="green" label="Personnel on Site" value={String(day.pers)} hint={peopleHint.text} hintTone={peopleHint.tone} />
        <Kpi icon={<HardHat size={16} />} tone="purple" label="Trades / Disciplines" value={String(trades)} hint="On this work date" />
        <Kpi icon={<FolderKanban size={16} />} tone="indigo" label="Projects Active" value={String(projects)} hint="With booked hours" />
        <Kpi icon={<Timer size={16} />} tone="orange" label="Overtime (OVT)" value={`${hrs(day.ovt)} hrs`} hint={day.mh ? `${((day.ovt / day.mh) * 100).toFixed(1)}% of total` : 'No hours'} />
        <Kpi icon={<Moon size={16} />} tone="indigo" label="Night Work" value={`${hrs(day.night)} hrs`} hint={day.mh ? `${((day.night / day.mh) * 100).toFixed(1)}% of total` : 'No hours'} />
      </section>
      <section className="mh-grid-3">
        <article className="mh-card">
          <div className="mh-card-head"><h3>Hourly Man-Hour Distribution ({prettyDate(view.workDate)})</h3></div>
          <div className="mh-card-body">
            <ChartBox height={220}>
              <ResponsiveContainer>
                <BarChart data={hourly(view.dayRows)}>
                  <CartesianGrid stroke="#eef2f7" vertical={false} />
                  <XAxis dataKey="hour" tick={axis} axisLine={false} tickLine={false} interval={1} />
                  <YAxis tick={axis} axisLine={false} tickLine={false} />
                  <Tooltip formatter={(value) => hrs(Number(value))} />
                  <Bar dataKey="hours" name="Hours" fill="#3b82f6" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </ChartBox>
          </div>
        </article>
        <article className="mh-card">
          <div className="mh-card-head"><h3>Man-Hours by Discipline</h3></div>
          <div className="mh-card-body">
            <Donut
              center={hrs(day.mh)}
              sub="Total (Day)"
              slices={[
                ...top.map((row, index) => ({ name: row.name, value: row.mh, color: ['#2563eb', '#16a34a', '#f59e0b', '#8b5cf6', '#06b6d4'][index] })),
                ...(other ? [{ name: 'Other', value: other, color: '#94a3b8' }] : []),
              ]}
            />
          </div>
        </article>
        <article className="mh-card">
          <div className="mh-card-head"><h3>Daily Trend (Last 7 Days)</h3></div>
          <div className="mh-card-body">
            <ChartBox height={220}>
              <ResponsiveContainer>
                <AreaChart data={lastDays(scoped, view.workDate)}>
                  <CartesianGrid stroke="#eef2f7" vertical={false} />
                  <XAxis dataKey="label" tick={axis} axisLine={false} tickLine={false} />
                  <YAxis tick={axis} axisLine={false} tickLine={false} />
                  <Tooltip />
                  <Area type="monotone" dataKey="hours" name="Man-hours" stroke="#2563eb" fill="#dbeafe" strokeWidth={2} />
                </AreaChart>
              </ResponsiveContainer>
            </ChartBox>
          </div>
        </article>
      </section>
      <article className="mh-card">
        <div className="mh-card-head">
          <h3>Project / Trade Breakdown ({prettyDate(view.workDate)})</h3>
          <Seg value={mode} options={['By Project', 'By Trade', 'By Supervisor', 'By Work Centre']} onChange={setMode} />
        </div>
        <div className="mh-scroll">
          <table className="mh-table">
            <thead>
              <tr>
                <th>#</th><th>{grain === 'project' ? 'Project Code' : grain === 'trade' ? 'Trade / Discipline' : grain === 'supervisor' ? 'Supervisor' : 'Work Centre'}</th>
                {grain === 'project' ? <th>Project Name</th> : null}
                <th className="num">Personnel</th><th className="num">REG</th><th className="num">OVT</th><th className="num">Night</th><th className="num">Total Hours</th><th className="num">% of Total</th><th>Status</th>
              </tr>
            </thead>
            <tbody>
              {grouped.length ? grouped.map((row, index) => {
                const lines = view.dayRows.filter((item) => String(item[grain] || 'Unclassified') === row.name);
                const status = lines.every((item) => isApprovedStage(item.status)) ? 'Approved' : lines.some((item) => item.status === 'Returned') ? 'Rejected' : 'In Review';
                return (
                  <tr key={row.name}>
                    <td>{index + 1}</td>
                    <td>{grain === 'project' ? row.name : row.name}</td>
                    {grain === 'project' ? <td>{nameOf(view.plans, view.dayRows, row.name) || row.name}</td> : null}
                    <td className="num">{row.pers}</td>
                    <td className="num">{hrs(row.reg)}</td>
                    <td className="num">{hrs(row.ovt)}</td>
                    <td className="num">{hrs(row.night)}</td>
                    <td className="num">{hrs(row.mh)}</td>
                    <td className="num">{((row.mh / grand) * 100).toFixed(1)}%</td>
                    <td><Pill status={status} /></td>
                  </tr>
                );
              }) : <tr><td colSpan={9} className="mh-empty">No bookings on this work date.</td></tr>}
            </tbody>
            <tfoot>
              <tr className="total">
                <td />
                <td>Total</td>
                {grain === 'project' ? <td /> : null}
                <td className="num">{day.pers}</td>
                <td className="num">{hrs(day.reg)}</td>
                <td className="num">{hrs(day.ovt)}</td>
                <td className="num">{hrs(day.night)}</td>
                <td className="num">{hrs(day.mh)}</td>
                <td className="num">100%</td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      </article>
    </>
  );
}

function Labour({ view, from, to }: { view: View; from: string; to: string }) {
  const [chart, setChart] = useState(false);
  const months = monthKeys(from, to, view.rows);
  const centreOf = (row: Allocation) => row.workCenter || 'Unclassified';
  const centres = [...new Set(view.rows.map(centreOf))].sort((left, right) => {
    if (left === 'Unclassified') return 1;
    if (right === 'Unclassified') return -1;
    return left.localeCompare(right);
  });
  const cell = (centre: string, month: string): Totals => totals(view.rows.filter((row) => centreOf(row) === centre && row.date.slice(0, 7) === month));
  const monthTotal = (month: string) => totals(view.rows.filter((row) => row.date.slice(0, 7) === month));
  const grand = totals(view.rows);
  const title = view.rows.length
    ? `${[...new Set(view.rows.map((row) => row.project))].length === 1 ? titleOf(view.plans, view.rows, view.rows[0].project) : 'All Projects'} — Break Down of Personnel, Cost & Hours`
    : 'Break Down of Personnel, Cost & Hours';
  const chartData = months.map((month) => ({ label: shortMonth(month), cost: (monthTotal(month).cost || 0) / 100, hours: monthTotal(month).mh }));

  return (
    <>
      <section className="mh-kpis cols-6">
        <Kpi icon={<Wallet size={16} />} tone="blue" label="Total Labour Cost" value={naira(grand.cost, view.costAccess)} hint={view.costAccess ? 'Approved day rates' : 'Hidden for this role'} />
        <Kpi icon={<Clock size={16} />} tone="green" label="Total Work Hours" value={`${hrs(grand.mh)} hrs`} hint="REG + OVT" />
        <Kpi icon={<Users size={16} />} tone="purple" label="Total Personnel" value={String(grand.pers)} hint="Distinct employees" />
        <Kpi icon={<Calendar size={16} />} tone="indigo" label="Reporting Months" value={String(months.length)} hint={months.length ? `${shortMonth(months[0])} – ${shortMonth(months[months.length - 1])}` : 'No months'} />
        <Kpi icon={<Wallet size={16} />} tone="orange" label="Avg. Monthly Cost" value={naira(grand.cost != null && months.length ? grand.cost / months.length : null, view.costAccess)} hint="Across reporting months" />
        <Kpi icon={<HardHat size={16} />} tone="amber" label="Work Centres" value={String(centres.length)} hint="Centres in period" />
      </section>
      <article className="mh-card">
        <div className="mh-card-head">
          <h3>{title}</h3>
          <Seg value={chart ? 'Chart View' : 'Monthly Breakdown'} options={['Monthly Breakdown', 'Chart View']} onChange={(value) => setChart(value === 'Chart View')} />
        </div>
        {chart ? (
          <div className="mh-card-body">
            <ChartBox height={280}>
              <ResponsiveContainer>
                <ComposedChart data={chartData}>
                  <CartesianGrid stroke="#eef2f7" vertical={false} />
                  <XAxis dataKey="label" tick={axis} axisLine={false} tickLine={false} />
                  <YAxis yAxisId="h" tick={axis} axisLine={false} tickLine={false} />
                  {view.costAccess ? <YAxis yAxisId="c" orientation="right" tick={axis} axisLine={false} tickLine={false} /> : null}
                  <Tooltip />
                  <Legend />
                  <Bar yAxisId="h" dataKey="hours" name="Hours" fill="#2563eb" radius={[3, 3, 0, 0]} />
                  {view.costAccess ? <Line yAxisId="c" dataKey="cost" name="Cost (₦)" stroke="#f59e0b" strokeWidth={2} dot={false} /> : null}
                </ComposedChart>
              </ResponsiveContainer>
            </ChartBox>
          </div>
        ) : (
          <div className="mh-scroll mh-labour-scroll">
            <table className="mh-table mh-matrix mh-labour">
              <thead>
                <tr>
                  <th className="sticky" rowSpan={2}>Work Centre</th>
                  {months.map((month, index) => <th key={month} className={`proj band ${index % 2 ? 'alt' : ''}`} colSpan={3}>{shortMonth(month)}</th>)}
                  <th className="grand" colSpan={3}>Total Sum</th>
                </tr>
                <tr>
                  {months.map((month, index) => (
                    <React.Fragment key={`${month}-sub`}>
                      <th className={`sub amt band ${index % 2 ? 'alt' : ''}`}>Amount (₦)</th>
                      <th className={`sub hrs band ${index % 2 ? 'alt' : ''}`}>Hours</th>
                      <th className={`sub ppl band ${index % 2 ? 'alt' : ''}`}>Personnel</th>
                    </React.Fragment>
                  ))}
                  <th className="sub amt">Amount (₦)</th><th className="sub hrs">Hours</th><th className="sub ppl">Personnel</th>
                </tr>
              </thead>
              <tbody>
                {centres.length ? centres.map((centre) => {
                  const sum = totals(view.rows.filter((row) => centreOf(row) === centre));
                  return (
                    <tr key={centre}>
                      <td className="sticky">{centre}</td>
                      {months.map((month, index) => {
                        const item = cell(centre, month);
                        const tone = index % 2 ? 'alt' : '';
                        const money = !view.costAccess ? 'Restricted' : item.cost == null ? '—' : naira(item.cost, true);
                        return (
                          <React.Fragment key={`${centre}-${month}`}>
                            <td className={`num amt band ${tone}`}>{item.mh ? money : '—'}</td>
                            <td className={`num hrs ${tone}`}>{item.mh ? hrs(item.mh) : '—'}</td>
                            <td className={`num ppl ${tone}`}>{item.mh ? item.pers.toLocaleString('en-NG') : '—'}</td>
                          </React.Fragment>
                        );
                      })}
                      <td className="num amt sum">{!view.costAccess ? 'Restricted' : sum.cost == null ? '—' : naira(sum.cost, true)}</td>
                      <td className="num hrs sum">{hrs(sum.mh)}</td>
                      <td className="num ppl sum">{sum.pers.toLocaleString('en-NG')}</td>
                    </tr>
                  );
                }) : <tr><td className="mh-empty">No labour bookings in this selection.</td></tr>}
              </tbody>
              <tfoot>
                <tr className="total">
                  <td className="sticky">Total</td>
                  {months.map((month) => {
                    const item = monthTotal(month);
                    return (
                      <React.Fragment key={`total-${month}`}>
                        <td className="num amt">{naira(item.cost, view.costAccess)}</td>
                        <td className="num hrs">{hrs(item.mh)}</td>
                        <td className="num ppl">{item.pers.toLocaleString('en-NG')}</td>
                      </React.Fragment>
                    );
                  })}
                  <td className="num amt">{naira(grand.cost, view.costAccess)}</td>
                  <td className="num hrs">{hrs(grand.mh)}</td>
                  <td className="num ppl">{grand.pers.toLocaleString('en-NG')}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </article>
    </>
  );
}

function Resource({ view, from, to }: { view: View; from: string; to: string }) {
  const [mode, setMode] = useState('By Trade');
  const current = totals(view.rows);
  const previous = totals(view.prior);
  const people = current.pers;
  const priorPeople = previous.pers;
  const peopleHint = changeHint(people, priorPeople, 'prior period');
  const hourHint = changeHint(current.mh, previous.mh, 'prior period');
  const months = monthKeys(from, to, view.rows);
  const util = view.capacity ? current.mh / view.capacity : null;
  const priorCapacity = availableHours(view.prior, priorWindow(from, to)?.from, priorWindow(from, to)?.to, [...view.holidays]);
  const priorUtil = priorCapacity ? previous.mh / priorCapacity : null;
  const utilHint = util != null && priorUtil != null ? { text: `${((util - priorUtil) * 100) >= 0 ? '+' : ''}${((util - priorUtil) * 100).toFixed(1)} pp`, tone: util >= priorUtil ? 'up' : 'down' } : { text: 'No prior period', tone: 'flat' };
  const monthlyPeople = months.map((month) => new Set(view.rows.filter((row) => row.date.slice(0, 7) === month).map((row) => row.person)).size);
  const avgPeople = monthlyPeople.length ? monthlyPeople.reduce((sum, value) => sum + value, 0) / monthlyPeople.length : 0;
  const grain = mode === 'By Project' ? 'project' : mode === 'By Location' ? 'location' : 'trade';
  const grouped = group(view.rows, grain);
  const trend = months.map((month) => {
    const lines = view.rows.filter((row) => row.date.slice(0, 7) === month);
    const actual = totals(lines).mh;
    const capacity = availableHours(lines, `${month}-01`, `${month}-${lastDay(month)}`, [...view.holidays]);
    return { label: shortMonth(month), actual, capacity: capacity || 0, utilization: capacity ? Math.round((actual / capacity) * 1000) / 10 : 0, personnel: new Set(lines.map((row) => row.person)).size };
  });
  const tradeSlices = group(view.rows, 'trade').sort((a, b) => b.mh - a.mh);

  return (
    <>
      <section className="mh-kpis cols-7">
        <Kpi icon={<Users size={16} />} tone="blue" label="Unique Employees" value={people.toLocaleString('en-NG')} hint={peopleHint.text} hintTone={peopleHint.tone} />
        <Kpi icon={<Clock size={16} />} tone="green" label="Actual Project Hours" value={`${hrs(current.mh)} hrs`} hint={hourHint.text} hintTone={hourHint.tone} />
        <Kpi icon={<Briefcase size={16} />} tone="indigo" label="Available Capacity" value={view.capacity == null ? '—' : `${hrs(view.capacity)} hrs`} hint="Weekdays × 8 × personnel" />
        <Kpi icon={<Timer size={16} />} tone="purple" label="Workforce Utilization" value={pct(util)} hint={utilHint.text} hintTone={utilHint.tone} />
        <Kpi icon={<HardHat size={16} />} tone="orange" label="Trades / Disciplines" value={String(new Set(view.rows.map((row) => row.trade)).size)} hint="In the reporting period" />
        <Kpi icon={<Users size={16} />} tone="amber" label="Avg. Monthly Personnel" value={hrs(avgPeople, 0)} hint={`${months.length} reporting months`} />
        <Kpi icon={<Timer size={16} />} tone="orange" label="OVT Ratio" value={current.mh ? pct(current.ovt / current.mh) : '—'} hint={`${hrs(current.ovt)} overtime hours`} />
      </section>
      <section className="mh-grid-3">
        <article className="mh-card">
          <div className="mh-card-head"><h3>Workforce Utilization Trend</h3></div>
          <div className="mh-card-body">
            <ChartBox height={230}>
              <ResponsiveContainer>
                <ComposedChart data={trend}>
                  <CartesianGrid stroke="#eef2f7" vertical={false} />
                  <XAxis dataKey="label" tick={axis} axisLine={false} tickLine={false} />
                  <YAxis yAxisId="h" tick={axis} axisLine={false} tickLine={false} />
                  <YAxis yAxisId="p" orientation="right" tick={axis} axisLine={false} tickLine={false} unit="%" />
                  <Tooltip />
                  <Legend />
                  <Bar yAxisId="h" dataKey="actual" name="Actual Hours" fill="#3b82f6" radius={[3, 3, 0, 0]} />
                  <Line yAxisId="h" dataKey="capacity" name="Available Capacity" stroke="#94a3b8" strokeWidth={2} dot={false} />
                  <Line yAxisId="p" dataKey="utilization" name="Utilization %" stroke="#16a34a" strokeWidth={2} dot={false} />
                </ComposedChart>
              </ResponsiveContainer>
            </ChartBox>
          </div>
        </article>
        <article className="mh-card">
          <div className="mh-card-head"><h3>Hours by Trade / Discipline</h3></div>
          <div className="mh-card-body">
            <Donut
              center={hrs(current.mh)}
              sub="Total Hours"
              slices={tradeSlices.slice(0, 6).map((row, index) => ({ name: row.name, value: row.mh, color: ['#2563eb', '#16a34a', '#f59e0b', '#8b5cf6', '#06b6d4', '#94a3b8'][index] }))}
            />
          </div>
        </article>
        <article className="mh-card">
          <div className="mh-card-head"><h3>Personnel Trend</h3></div>
          <div className="mh-card-body">
            <ChartBox height={230}>
              <ResponsiveContainer>
                <AreaChart data={trend}>
                  <CartesianGrid stroke="#eef2f7" vertical={false} />
                  <XAxis dataKey="label" tick={axis} axisLine={false} tickLine={false} />
                  <YAxis tick={axis} axisLine={false} tickLine={false} />
                  <Tooltip />
                  <Area type="monotone" dataKey="personnel" name="Personnel" stroke="#7c3aed" fill="#ede9fe" strokeWidth={2} />
                </AreaChart>
              </ResponsiveContainer>
            </ChartBox>
          </div>
        </article>
      </section>
      <article className="mh-card">
        <div className="mh-card-head">
          <h3>Resource Utilization by {mode.replace('By ', '')}</h3>
          <div style={{ display: 'flex', gap: 8 }}>
            <Seg value={mode} options={['By Trade', 'By Project', 'By Location', 'By Department']} onChange={setMode} />
            <button type="button" className="mh-btn" onClick={() => view.open(view.rows)}>View Details</button>
          </div>
        </div>
        <div className="mh-scroll">
          <table className="mh-table">
            <thead>
              <tr>
                <th>#</th><th>{grain === 'project' ? 'Project' : grain === 'location' ? 'Location' : 'Trade / Discipline'}</th>
                <th className="num">Total Personnel</th><th className="num">Avg. Monthly Personnel</th><th className="num">Actual Hours</th>
                <th className="num">Available Capacity</th><th className="num">Utilization %</th><th className="num">OVT Hours</th><th className="num">OVT Ratio</th><th>Remarks</th>
              </tr>
            </thead>
            <tbody>
              {grouped.length ? grouped.map((row, index) => {
                const lines = view.rows.filter((item) => String(item[grain] || '') === row.name);
                const capacity = availableHours(lines, from, to, [...view.holidays]);
                const monthly = months.map((month) => new Set(lines.filter((item) => item.date.slice(0, 7) === month && item.reg + item.ovt > 0).map((item) => item.person)).size);
                const average = monthly.length ? monthly.reduce((sum, value) => sum + value, 0) / monthly.length : 0;
                const utilization = capacity ? row.mh / capacity : null;
                return (
                  <tr key={row.name}>
                    <td>{index + 1}</td>
                    <td>{grain === 'project' ? titleOf(view.plans, view.rows, row.name) : row.name}</td>
                    <td className="num">{row.pers}</td>
                    <td className="num">{hrs(average, 0)}</td>
                    <td className="num">{hrs(row.mh)} hrs</td>
                    <td className="num">{capacity == null ? '—' : `${hrs(capacity)} hrs`}</td>
                    <td className="num">{pct(utilization)}</td>
                    <td className="num">{hrs(row.ovt)} hrs</td>
                    <td className="num">{row.mh ? pct(row.ovt / row.mh) : '—'}</td>
                    <td><Pill status={budgetStatus(row.mh, capacity)} /></td>
                  </tr>
                );
              }) : <tr><td colSpan={10} className="mh-empty">No resources in this selection.</td></tr>}
            </tbody>
            <tfoot>
              <tr className="total">
                <td /><td>Total</td><td className="num">{people}</td><td className="num">{hrs(avgPeople, 0)}</td>
                <td className="num">{hrs(current.mh)} hrs</td><td className="num">{view.capacity == null ? '—' : `${hrs(view.capacity)} hrs`}</td>
                <td className="num">{pct(util)}</td><td className="num">{hrs(current.ovt)} hrs</td><td className="num">{current.mh ? pct(current.ovt / current.mh) : '—'}</td><td />
              </tr>
            </tfoot>
          </table>
        </div>
      </article>
    </>
  );
}

function Wbs({ view }: { view: View }) {
  const [mode, setMode] = useState('By Discipline / Trade');
  const current = totals(view.rows);
  const previous = totals(view.prior);
  const hourHint = changeHint(current.mh, previous.mh, 'prior period');
  const util = view.capacity ? current.mh / view.capacity : null;
  const priorCapacity = availableHours(view.prior, '', '', [...view.holidays]);
  const priorUtil = priorCapacity && previous.mh ? previous.mh / priorCapacity : null;
  const utilHint = util != null && priorUtil != null ? { text: `${((util - priorUtil) * 100) >= 0 ? '+' : ''}${((util - priorUtil) * 100).toFixed(1)} pp vs prior period`, tone: util >= priorUtil ? 'up' : 'down' } : { text: 'Needs a reporting period', tone: 'flat' };
  const grain = mode === 'By WBS (All Levels)' || mode === 'By WBS Level' ? 'wbs' : 'trade';
  const grouped = group(view.rows, grain).sort((a, b) => b.mh - a.mh);
  const activities = new Set(view.rows.map((row) => row.wbs).filter(Boolean)).size;
  const rate = current.cost != null && current.mh ? current.cost / current.mh / 100 : null;
  const colors = ['#2563eb', '#16a34a', '#f59e0b', '#8b5cf6', '#06b6d4', '#94a3b8'];
  const combo = grouped.slice(0, 8).map((row) => ({
    name: row.name,
    cost: row.cost != null ? row.cost / 100 / 1000000 : 0,
    rate: row.cost != null && row.mh ? (row.cost / row.mh) / 100 : 0,
    hours: row.mh,
  }));

  return (
    <>
      <section className="mh-kpis cols-6">
        <Kpi icon={<Clock size={16} />} tone="blue" label="Total Man-Hours" value={`${hrs(current.mh)} hrs`} hint={hourHint.text} hintTone={hourHint.tone} />
        <Kpi icon={<Wallet size={16} />} tone="green" label="Total Labour Cost" value={naira(current.cost, view.costAccess)} hint={view.costAccess ? 'From day rates' : 'Hidden for this role'} />
        <Kpi icon={<Timer size={16} />} tone="purple" label="Man-Hour Utilization" value={pct(util)} hint={utilHint.text} hintTone={utilHint.tone} />
        <Kpi icon={<HardHat size={16} />} tone="indigo" label="Disciplines / Trades" value={String(new Set(view.rows.map((row) => row.trade)).size)} hint="In this selection" />
        <Kpi icon={<Briefcase size={16} />} tone="orange" label="WBS Activities" value={String(activities)} hint="All levels" />
        <Kpi icon={<Wallet size={16} />} tone="amber" label="Avg. Labour Cost / Hour" value={rate == null ? naira(null, view.costAccess) : `₦${rate.toLocaleString('en-NG', { maximumFractionDigits: 2 })}`} hint="Actual cost ÷ hours" />
      </section>
      <section className="mh-grid-3">
        <article className="mh-card">
          <div className="mh-card-head"><h3>Man-Hours by Discipline</h3></div>
          <div className="mh-card-body">
            <Donut center={hrs(current.mh)} sub="Total Hours" slices={group(view.rows, 'trade').sort((a, b) => b.mh - a.mh).slice(0, 6).map((row, index) => ({ name: row.name, value: row.mh, color: colors[index] }))} />
          </div>
        </article>
        <article className="mh-card">
          <div className="mh-card-head"><h3>Man-Hours by WBS (Top 5)</h3></div>
          <div className="mh-card-body">
            <HBars rows={group(view.rows, 'wbs').sort((a, b) => b.mh - a.mh).slice(0, 5).map((row) => ({ label: row.name, value: row.mh, text: `${hrs(row.mh)} hrs` }))} color="#2563eb" />
          </div>
        </article>
        <article className="mh-card">
          <div className="mh-card-head"><h3>Labour Cost by Discipline</h3></div>
          <div className="mh-card-body">
            {view.costAccess && current.cost != null ? (
              <ChartBox height={220}>
                <ResponsiveContainer>
                  <ComposedChart data={combo}>
                    <CartesianGrid stroke="#eef2f7" vertical={false} />
                    <XAxis dataKey="name" tick={axis} axisLine={false} tickLine={false} interval={0} hide />
                    <YAxis yAxisId="c" tick={axis} axisLine={false} tickLine={false} />
                    <YAxis yAxisId="r" orientation="right" tick={axis} axisLine={false} tickLine={false} />
                    <Tooltip />
                    <Bar yAxisId="c" dataKey="cost" name="Labour cost (₦ m)" fill="#2563eb" radius={[3, 3, 0, 0]} />
                    <Line yAxisId="r" dataKey="rate" name="Cost / hour (₦)" stroke="#f59e0b" strokeWidth={2} dot={false} />
                  </ComposedChart>
                </ResponsiveContainer>
              </ChartBox>
            ) : <p className="mh-empty">{view.costAccess ? 'Labour cost is not available for every booking in this selection.' : 'Labour cost is restricted for this role.'}</p>}
          </div>
        </article>
      </section>
      <article className="mh-card">
        <div className="mh-card-head">
          <h3>Discipline & WBS Register</h3>
          <Seg value={mode} options={['By Discipline / Trade', 'By WBS (All Levels)', 'By WBS Level', 'Discipline × WBS']} onChange={setMode} />
        </div>
        <div className="mh-scroll">
          <table className="mh-table">
            <thead>
              <tr>
                <th>#</th><th>{mode === 'Discipline × WBS' ? 'Discipline × WBS' : grain === 'wbs' ? 'WBS' : 'Discipline / Trade'}</th><th className="num">WBS Activities</th><th className="num">Actual Man-Hours</th>
                <th className="num">% of Total</th><th className="num">Labour Cost</th><th className="num">Cost / Hour</th><th className="num">Planned Hours</th><th className="num">Variance</th><th className="num">Utilization</th><th>Status</th>
              </tr>
            </thead>
            <tbody>
              {(mode === 'Discipline × WBS' ? crossRows(view) : grouped).map((row, index) => {
                const share = current.mh ? row.mh / current.mh : 0;
                const costHour = row.cost != null && row.mh ? (row.cost / row.mh) / 100 : null;
                const planned = 'budget' in row ? (row as { budget: number | null }).budget : null;
                return (
                  <tr key={`${row.name}-${index}`}>
                    <td>{index + 1}</td>
                    <td>{row.name}</td>
                    <td className="num">{'activities' in row ? (row as { activities: number }).activities : new Set(view.rows.filter((item) => String(item[grain] || '') === row.name).map((item) => item.wbs)).size}</td>
                    <td className="num">{hrs(row.mh)} hrs</td>
                    <td className="num">{(share * 100).toFixed(1)}%</td>
                    <td className="num">{naira(row.cost, view.costAccess)}</td>
                    <td className="num">{costHour == null ? '—' : `₦${costHour.toLocaleString('en-NG', { maximumFractionDigits: 2 })}`}</td>
                    <td className="num">{planned == null ? '—' : hrs(planned)}</td>
                    <td className="num">{planned == null ? '—' : hrs(planned - row.mh)}</td>
                    <td className="num">{planned ? pct(row.mh / planned) : '—'}</td>
                    <td><Pill status={budgetStatus(row.mh, planned)} /></td>
                  </tr>
                );
              })}
              {!grouped.length ? <tr><td colSpan={11} className="mh-empty">No discipline or WBS bookings in this selection.</td></tr> : null}
            </tbody>
            <tfoot>
              <tr className="total">
                <td /><td>Total</td><td className="num">{activities}</td><td className="num">{hrs(current.mh)} hrs</td><td className="num">100%</td>
                <td className="num">{naira(current.cost, view.costAccess)}</td><td className="num">{rate == null ? '—' : `₦${rate.toLocaleString('en-NG', { maximumFractionDigits: 2 })}`}</td>
                <td /><td /><td /><td />
              </tr>
            </tfoot>
          </table>
        </div>
      </article>
    </>
  );
}

function crossRows(view: View) {
  const map = new Map<string, Allocation[]>();
  for (const row of view.rows) {
    const key = `${row.trade} · ${row.wbs || 'Unclassified'}`;
    map.set(key, [...(map.get(key) || []), row]);
  }
  return [...map.entries()].map(([name, lines]) => ({ name, ...totals(lines), activities: 1, budget: null as number | null })).sort((a, b) => b.mh - a.mh);
}

function Forecast({ view, from, to }: { view: View; from: string; to: string }) {
  const [mode, setMode] = useState('By Project');
  const current = totals(view.rows);
  const perf = performance(view.rows, view.plans);
  const planned = perf.reduce((sum, row) => sum + (row.budget || 0), 0);
  const budgetCost = perf.reduce((sum, row) => (row.costBudget == null ? sum : (sum || 0) + row.costBudget), null as number | null);
  const actualCost = current.cost;
  const earnedValue = perf.reduce((sum, row) => {
    if (row.earned == null || row.costBudget == null || row.budget == null || row.budget <= 0) return sum;
    return (sum || 0) + (row.earned / row.budget) * row.costBudget;
  }, null as number | null);
  const cpi = earnedValue != null && actualCost ? earnedValue / actualCost : null;
  const spi = perf.reduce((sum, row) => sum + (row.earned || 0), 0);
  const spiRatio = current.mh > 0 && spi ? spi / current.mh : null;
  const eac = cpi && budgetCost != null ? budgetCost / cpi : null;
  const vac = eac != null && budgetCost != null ? budgetCost - eac : null;
  const remaining = planned ? Math.max(0, planned - current.mh) : null;
  const progressWeight = perf.reduce((sum, row) => sum + (row.budget || 0), 0);
  const progress = progressWeight ? perf.reduce((sum, row) => sum + ((view.plans.find((plan) => plan.project === row.name)?.progress || 0) * (row.budget || 0)), 0) / progressWeight : null;
  const months = monthKeys(from, to, view.rows);
  let cumHours = 0;
  let cumCost = 0;
  const curve = months.map((month, index) => {
    const lines = totals(view.rows.filter((row) => row.date.slice(0, 7) === month));
    cumHours += lines.mh;
    cumCost += lines.cost || 0;
    const fraction = (index + 1) / months.length;
    return {
      label: shortMonth(month),
      pv: budgetCost != null ? (budgetCost * fraction) / 100 / 1000000 : 0,
      ac: (cumCost) / 100 / 1000000,
      ev: budgetCost != null && planned ? (budgetCost * Math.min(1, cumHours / planned)) / 100 / 1000000 : 0,
    };
  });
  const grain = mode === 'By Discipline' ? 'trade' : mode === 'By WBS' ? 'wbs' : 'project';
  const grouped = grain === 'project' ? perf : group(view.rows, grain).map((row) => ({ ...row, budget: null as number | null, remaining: null as number | null, consumption: null as number | null, earned: null as number | null, efficiency: null as number | null, costBudget: null as number | null, variance: null as number | null, forecast: null as number | null }));

  return (
    <>
      <section className="mh-kpis cols-6">
        <Kpi icon={<Wallet size={16} />} tone="blue" label="Actual Labour Cost" value={naira(actualCost, view.costAccess)} hint="AC" />
        <Kpi icon={<Wallet size={16} />} tone="green" label="Budget at Completion" value={naira(budgetCost, view.costAccess)} hint={budgetCost == null ? 'No approved budget' : 'BAC'} />
        <Kpi icon={<Timer size={16} />} tone="purple" label="Forecast at Completion" value={naira(eac, view.costAccess)} hint={eac == null ? 'Needs cost and budget' : 'EAC'} />
        <Kpi icon={<AlertTriangle size={16} />} tone="orange" label="Variance at Completion" value={naira(vac, view.costAccess)} hint={vac == null ? 'Not available' : vac >= 0 ? 'Favourable' : 'Unfavourable'} hintTone={vac == null ? 'flat' : vac >= 0 ? 'up' : 'down'} />
        <Kpi icon={<Briefcase size={16} />} tone="indigo" label="Cost Performance Index" value={cpi == null ? '—' : cpi.toFixed(2)} hint="CPI = EV / AC" />
        <Kpi icon={<Clock size={16} />} tone="amber" label="Schedule Performance Index" value={spiRatio == null ? '—' : spiRatio.toFixed(2)} hint="SPI = earned hours / actual hours" />
      </section>
      <section className="mh-grid-3">
        <article className="mh-card">
          <div className="mh-card-head"><h3>Earned Value Performance {view.costAccess && budgetCost != null ? '(₦ millions)' : ''}</h3></div>
          <div className="mh-card-body">
            {view.costAccess && budgetCost != null ? (
              <ChartBox height={230}>
                <ResponsiveContainer>
                  <ComposedChart data={curve}>
                    <CartesianGrid stroke="#eef2f7" vertical={false} />
                    <XAxis dataKey="label" tick={axis} axisLine={false} tickLine={false} />
                    <YAxis tick={axis} axisLine={false} tickLine={false} />
                    <Tooltip />
                    <Legend />
                    <Line dataKey="pv" name="Planned Value (PV)" stroke="#94a3b8" strokeWidth={2} dot={false} />
                    <Line dataKey="ev" name="Earned Value (EV)" stroke="#16a34a" strokeWidth={2} dot={false} />
                    <Line dataKey="ac" name="Actual Cost (AC)" stroke="#2563eb" strokeWidth={2} dot={false} />
                  </ComposedChart>
                </ResponsiveContainer>
              </ChartBox>
            ) : <p className="mh-empty">{view.costAccess ? 'Earned value needs an approved labour budget.' : 'Labour cost is restricted for this role.'}</p>}
          </div>
        </article>
        <article className="mh-card">
          <div className="mh-card-head"><h3>Man-Hour Forecast</h3></div>
          <div className="mh-card-body">
            <Donut
              center={hrs(remaining != null ? current.mh + remaining : current.mh)}
              sub={planned ? `Planned ${hrs(planned)} hrs` : 'No planned hours'}
              slices={[
                { name: 'Actual Hours', value: current.mh, color: '#2563eb' },
                { name: 'Remaining Hours', value: remaining || 0, color: '#93c5fd' },
              ]}
            />
          </div>
        </article>
        <article className="mh-card">
          <div className="mh-card-head"><h3>Project Progress & Completion Forecast</h3></div>
          <div className="mh-card-body">
            <div className="mh-meter green"><div><span>Physical Progress</span><b>{pct(progress)}</b></div><div className="mh-meter-track"><i style={{ width: `${Math.min(100, (progress || 0) * 100)}%` }} /></div></div>
            <div className="mh-meter"><div><span>Man-Hour Consumption</span><b>{planned ? pct(current.mh / planned) : '—'}</b></div><div className="mh-meter-track"><i style={{ width: `${planned ? Math.min(100, (current.mh / planned) * 100) : 0}%` }} /></div></div>
            <div className="mh-meter orange"><div><span>Cost Consumption</span><b>{budgetCost && actualCost != null ? pct(actualCost / budgetCost) : '—'}</b></div><div className="mh-meter-track"><i style={{ width: `${budgetCost && actualCost != null ? Math.min(100, (actualCost / budgetCost) * 100) : 0}%` }} /></div></div>
            <p className="mh-gauge-caption">Estimated completion and days remaining stay blank until a project finish date is on the plan.</p>
          </div>
        </article>
      </section>
      <article className="mh-card">
        <div className="mh-card-head">
          <h3>Project Forecast & Performance Register</h3>
          <Seg value={mode} options={['By Project', 'By Discipline', 'By WBS']} onChange={setMode} />
        </div>
        <div className="mh-scroll">
          <table className="mh-table">
            <thead>
              <tr>
                <th>#</th><th>Code</th><th>Name</th><th className="num">Planned MH</th><th className="num">Actual MH</th><th className="num">Remaining MH</th>
                <th className="num">Utilization</th><th className="num">EV</th><th className="num">AC</th><th className="num">CPI</th><th className="num">SPI</th><th className="num">EAC</th><th className="num">VAC</th><th>Status</th>
              </tr>
            </thead>
            <tbody>
              {grouped.map((row, index) => {
                const plan = view.plans.find((item) => item.project === row.name);
                const ev = row.earned != null && row.costBudget != null && row.budget ? (row.earned / row.budget) * row.costBudget : null;
                const rowCpi = ev != null && row.cost ? ev / row.cost : null;
                const rowSpi = row.efficiency;
                const rowEac = rowCpi && row.costBudget != null ? row.costBudget / rowCpi : null;
                const rowVac = rowEac != null && row.costBudget != null ? row.costBudget - rowEac : null;
                return (
                  <tr key={row.name}>
                    <td>{index + 1}</td>
                    <td>{grain === 'project' ? row.name : '—'}</td>
                    <td>{grain === 'project' ? (nameOf(view.plans, view.rows, row.name) || row.name) : row.name}</td>
                    <td className="num">{row.budget == null ? '—' : hrs(row.budget)}</td>
                    <td className="num">{hrs(row.mh)}</td>
                    <td className="num">{row.remaining == null ? '—' : hrs(row.remaining)}</td>
                    <td className="num">{pct(row.consumption)}</td>
                    <td className="num">{naira(ev, view.costAccess)}</td>
                    <td className="num">{naira(row.cost, view.costAccess)}</td>
                    <td className="num">{rowCpi == null ? '—' : rowCpi.toFixed(2)}</td>
                    <td className="num">{rowSpi == null ? '—' : rowSpi.toFixed(2)}</td>
                    <td className="num">{naira(rowEac, view.costAccess)}</td>
                    <td className="num">{naira(rowVac, view.costAccess)}</td>
                    <td><Pill status={budgetStatus(row.mh, row.budget ?? plan?.hours)} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </article>
    </>
  );
}

const STAGE_RANK: Record<string, number> = {
  Draft: 0,
  Submitted: 1,
  'Supervisor Approved': 2,
  'Cost Control Approved': 3,
  'PM Partially Approved': 4,
  'PM Approved': 5,
  Consolidation: 6,
  'HR Approved': 7,
  'Payroll Ready': 8,
  'Payroll Posted': 9,
};

function Approvals({ view }: { view: View }) {
  const [bucket, setBucket] = useState('Pending');
  const [page, setPage] = useState(1);
  const submitted = view.all.filter((row) => row.status !== 'Draft');
  const approved = submitted.filter((row) => isApprovedStage(row.status));
  const rejected = view.all.filter((row) => row.status === 'Returned');
  const pending = submitted.filter((row) => !isApprovedStage(row.status) && row.status !== 'Returned');
  const priorSubmitted = view.prior.filter((row) => row.status !== 'Draft');
  const priorApproved = priorSubmitted.filter((row) => isApprovedStage(row.status));
  const rate = sheets(submitted) ? sheets(approved) / sheets(submitted) : null;
  const priorRate = sheets(priorSubmitted) ? sheets(priorApproved) / sheets(priorSubmitted) : null;
  const submittedHint = changeHint(sheets(submitted), sheets(priorSubmitted), 'prior period');
  const approvedHint = changeHint(sheets(approved), sheets(priorApproved), 'prior period');
  const hours = totals(approved);
  const priorHours = totals(priorApproved);
  const hourHint = changeHint(hours.mh, priorHours.mh, 'prior period');
  const people = new Set(view.rows.map((row) => row.person)).size;
  const priorPeople = new Set(view.prior.map((row) => row.person)).size;
  const reached = (min: number) => sheets(view.all.filter((row) => (STAGE_RANK[row.status] ?? -1) >= min));
  const months = monthKeys('', '', view.all);
  const trend = months.map((month) => {
    const lines = view.all.filter((row) => row.date.slice(0, 7) === month && row.status !== 'Draft');
    const ok = lines.filter((row) => isApprovedStage(row.status));
    return { label: shortMonth(month), approved: totals(ok).mh, rate: sheets(lines) ? Math.round((sheets(ok) / sheets(lines)) * 1000) / 10 : 0 };
  });
  const listed = (bucket === 'Approved' ? approved : bucket === 'Rejected' ? rejected : bucket === 'All' ? view.all.filter((row) => row.status !== 'Draft') : pending)
    .slice()
    .sort((a, b) => b.date.localeCompare(a.date) || a.person.localeCompare(b.person));
  const pages = Math.max(1, Math.ceil(listed.length / 10));
  const visible = listed.slice((page - 1) * 10, page * 10);
  const today = lagosToday();

  return (
    <>
      <section className="mh-kpis cols-6">
        <Kpi icon={<FolderKanban size={16} />} tone="blue" label="Timesheets Submitted" value={sheets(submitted).toLocaleString('en-NG')} hint={submittedHint.text} hintTone={submittedHint.tone} />
        <Kpi icon={<Clock size={16} />} tone="green" label="Approved" value={sheets(approved).toLocaleString('en-NG')} hint={rate == null ? 'No submissions' : `${(rate * 100).toFixed(1)}% approval rate`} hintTone="up" />
        <Kpi icon={<Timer size={16} />} tone="amber" label="Pending Approval" value={sheets(pending).toLocaleString('en-NG')} hint={sheets(submitted) ? `${((sheets(pending) / sheets(submitted)) * 100).toFixed(1)}% of submissions` : 'No submissions'} />
        <Kpi icon={<AlertTriangle size={16} />} tone="red" label="Rejected" value={sheets(rejected).toLocaleString('en-NG')} hint={sheets(submitted) ? `${((sheets(rejected) / Math.max(1, sheets(submitted))) * 100).toFixed(1)}% rejection rate` : 'No submissions'} hintTone={sheets(rejected) ? 'down' : 'up'} />
        <Kpi icon={<Users size={16} />} tone="purple" label="Employees Booked" value={people.toLocaleString('en-NG')} hint={changeHint(people, priorPeople, 'prior period').text} hintTone={changeHint(people, priorPeople, 'prior period').tone} />
        <Kpi icon={<Clock size={16} />} tone="indigo" label="Approved Hours" value={`${hrs(hours.mh)} hrs`} hint={hourHint.text} hintTone={hourHint.tone} />
      </section>
      <section className="mh-grid-3">
        <article className="mh-card">
          <div className="mh-card-head"><h3>Timesheet Approval Trend</h3></div>
          <div className="mh-card-body">
            <ChartBox height={220}>
              <ResponsiveContainer>
                <ComposedChart data={trend}>
                  <CartesianGrid stroke="#eef2f7" vertical={false} />
                  <XAxis dataKey="label" tick={axis} axisLine={false} tickLine={false} />
                  <YAxis yAxisId="h" tick={axis} axisLine={false} tickLine={false} />
                  <YAxis yAxisId="p" orientation="right" tick={axis} axisLine={false} tickLine={false} unit="%" />
                  <Tooltip />
                  <Legend />
                  <Bar yAxisId="h" dataKey="approved" name="Approved Hours" fill="#3b82f6" radius={[3, 3, 0, 0]} />
                  <Line yAxisId="p" dataKey="rate" name="Approval Rate %" stroke="#16a34a" strokeWidth={2} dot={false} />
                </ComposedChart>
              </ResponsiveContainer>
            </ChartBox>
          </div>
        </article>
        <article className="mh-card">
          <div className="mh-card-head"><h3>Timesheet Status (Hours)</h3></div>
          <div className="mh-card-body">
            <Donut
              center={hrs(totals(view.all.filter((row) => row.status !== 'Draft')).mh)}
              sub="Total Hours"
              slices={[
                { name: 'Approved', value: hours.mh, color: '#16a34a' },
                { name: 'Pending', value: totals(pending).mh, color: '#f59e0b' },
                { name: 'Rejected', value: totals(rejected).mh, color: '#ef4444' },
              ]}
            />
          </div>
        </article>
        <article className="mh-card">
          <div className="mh-card-head"><h3>Approval Workflow (Current Period)</h3></div>
          <div className="mh-card-body">
            <ol className="mh-steps">
              <li><span>{reached(1).toLocaleString('en-NG')}</span><small>Submitted</small></li>
              <li><span>{reached(2).toLocaleString('en-NG')}</span><small>Supervisor</small></li>
              <li><span>{reached(3).toLocaleString('en-NG')}</span><small>Cost Control</small></li>
              <li><span>{reached(5).toLocaleString('en-NG')}</span><small>HR</small></li>
              <li><span>{sheets(approved).toLocaleString('en-NG')}</span><small>Final Approval</small></li>
            </ol>
            {priorRate != null ? <p className="mh-gauge-caption">Prior approval rate {(priorRate * 100).toFixed(1)}%</p> : null}
          </div>
        </article>
      </section>
      <article className="mh-card">
        <div className="mh-card-head">
          <h3>Timesheet Approval Register</h3>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <Seg value={bucket === 'Pending' ? `Pending (${sheets(pending)})` : bucket} options={[`Pending (${sheets(pending)})`, `Approved (${sheets(approved)})`, `Rejected (${sheets(rejected)})`, `All (${sheets(view.all.filter((row) => row.status !== 'Draft'))})`]} onChange={(value) => { setBucket(value.startsWith('Approved') ? 'Approved' : value.startsWith('Rejected') ? 'Rejected' : value.startsWith('All') ? 'All' : 'Pending'); setPage(1); }} />
            <button type="button" className="mh-btn" onClick={() => view.open(listed)}>View Details</button>
          </div>
        </div>
        <div className="mh-scroll">
          <table className="mh-table">
            <thead>
              <tr>
                <th>#</th><th>Project Code</th><th>Project Name</th><th>Employee</th><th>Trade</th><th>Period</th>
                <th className="num">REG</th><th className="num">OVT</th><th className="num">Total</th><th>Submitted On</th><th>Current Stage</th><th className="num">Days Pending</th><th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {visible.length ? visible.map((row, index) => {
                const age = isApprovedStage(row.status) || row.status === 'Returned' ? null : Math.max(0, Math.round((Date.parse(today) - Date.parse(row.date)) / 86400000));
                const href = row.source === 'hris' ? '/hris/time-and-logs/timesheet-approval' : '/timesheet-management?page=approvals';
                return (
                  <tr key={row.id}>
                    <td>{(page - 1) * 10 + index + 1}</td>
                    <td>{row.project}</td>
                    <td>{nameOf(view.plans, view.rows, row.project) || row.projectName || row.project}</td>
                    <td>{row.employee || row.person}</td>
                    <td>{row.trade}</td>
                    <td>{row.period || row.date.slice(0, 7)}</td>
                    <td className="num">{hrs(row.reg)}</td>
                    <td className="num">{hrs(row.ovt)}</td>
                    <td className="num">{hrs(row.reg + row.ovt)}</td>
                    <td>{prettyDate(row.date)}</td>
                    <td><Pill status={row.status} /></td>
                    <td className="num">{age == null ? '—' : age}</td>
                    <td><Link href={href}>Review</Link></td>
                  </tr>
                );
              }) : <tr><td colSpan={13} className="mh-empty">No timesheets in this queue.</td></tr>}
            </tbody>
          </table>
        </div>
        <Pager page={Math.min(page, pages)} pages={pages} total={listed.length} onPage={setPage} />
      </article>
    </>
  );
}

function Daily({ view }: { view: View }) {
  const [mode, setMode] = useState<'project' | 'trade' | 'supervisor' | 'location'>('project');
  const day = totals(view.dayRows);
  const previous = totals(view.priorDay);
  const peopleHint = changeHint(day.pers, previous.pers, 'prior day');
  const codes = [...new Set(view.dayRows.map((row) => row.project))];
  const rowKey = mode === 'trade' ? 'project' : 'workCenter';
  const grid = matrix(view.dayRows, rowKey, mode);
  const projectBars = grid.cols.map((code, index) => ({ name: code, reg: grid.total[index]?.reg || 0, ovt: grid.total[index]?.ovt || 0 })).sort((a, b) => (b.reg + b.ovt) - (a.reg + a.ovt)).slice(0, 8);

  return (
    <>
      <section className="mh-kpis cols-8">
        <Kpi icon={<Users size={16} />} tone="blue" label="Personnel Booked" value={String(day.pers)} hint={peopleHint.text} hintTone={peopleHint.tone} />
        <Kpi icon={<FolderKanban size={16} />} tone="indigo" label="Projects Worked" value={String(codes.length)} hint={codes.slice(0, 3).join(', ') || 'None'} />
        <Kpi icon={<Clock size={16} />} tone="green" label="Regular Hours" value={`${hrs(day.reg)} hrs`} hint={day.mh ? `${((day.reg / day.mh) * 100).toFixed(1)}% of total` : 'No hours'} />
        <Kpi icon={<Timer size={16} />} tone="orange" label="Overtime Hours" value={`${hrs(day.ovt)} hrs`} hint={day.mh ? `${((day.ovt / day.mh) * 100).toFixed(1)}% of total` : 'No hours'} />
        <Kpi icon={<Briefcase size={16} />} tone="purple" label="Total Man-Hours" value={`${hrs(day.mh)} hrs`} hint="REG + OVT" />
        <Kpi icon={<Moon size={16} />} tone="indigo" label="Night Work" value={`${hrs(day.night)} hrs`} hint={day.mh ? `${((day.night / day.mh) * 100).toFixed(1)}% of total` : 'No hours'} />
        <Kpi icon={<Wallet size={16} />} tone="green" label="Daily Labour Cost" value={naira(day.cost, view.costAccess)} hint={day.cost == null ? 'Not available' : 'Approved rates'} />
        <Kpi icon={<AlertTriangle size={16} />} tone={view.all.filter((row) => row.date === view.workDate && row.status === 'Returned').length ? 'red' : 'amber'} label="Booking Exceptions" value={String(view.all.filter((row) => row.date === view.workDate && row.status === 'Returned').length)} hint={view.all.some((row) => row.date === view.workDate && row.status === 'Returned') ? 'Returned bookings' : 'All bookings reconciled'} hintTone={view.all.some((row) => row.date === view.workDate && row.status === 'Returned') ? 'down' : 'up'} />
      </section>
      <section className="mh-grid-2">
        <article className="mh-card">
          <div className="mh-card-head">
            <h3>Daily Man-Hour Utilization by Project & Work Centre — {prettyDate(view.workDate)}</h3>
            <div style={{ display: 'flex', gap: 8 }}>
              <Seg value={mode === 'project' ? 'By Project' : mode === 'trade' ? 'By Trade' : mode === 'supervisor' ? 'By Supervisor' : 'By Location'} options={['By Project', 'By Trade', 'By Supervisor', 'By Location']} onChange={(value) => setMode(value === 'By Trade' ? 'trade' : value === 'By Supervisor' ? 'supervisor' : value === 'By Location' ? 'location' : 'project')} />
              <button type="button" className="mh-btn" onClick={() => view.open(view.dayRows)}>View Details</button>
            </div>
          </div>
          <div className="mh-scroll">
            <table className="mh-table mh-matrix">
              <thead>
                <tr>
                  <th rowSpan={2}>#</th>
                  <th className="sticky" rowSpan={2}>{rowKey === 'workCenter' ? 'Work Centre' : 'Project'}</th>
                  {grid.cols.map((code) => (
                    <th key={code} className="proj" colSpan={4}>{mode === 'project' ? titleOf(view.plans, view.dayRows, code) : code}</th>
                  ))}
                  <th className="grand" colSpan={4}>Grand Total</th>
                </tr>
                <tr>
                  {grid.cols.map((code) => (
                    <React.Fragment key={`${code}-h`}>
                      <th className="sub">PERS</th><th className="sub">REG (hrs)</th><th className="sub">OVT (hrs)</th><th className="sub">MH (hrs)</th>
                    </React.Fragment>
                  ))}
                  <th className="sub">PERS</th><th className="sub">REG (hrs)</th><th className="sub">OVT (hrs)</th><th className="sub">MH (hrs)</th>
                </tr>
              </thead>
              <tbody>
                {grid.rows.length ? grid.rows.map((row, index) => (
                  <tr key={row.name}>
                    <td>{index + 1}</td>
                    <td className="sticky">{row.name}</td>
                    {row.cells.map((cell, cellIndex) => (
                      <React.Fragment key={`${row.name}-${cellIndex}`}>
                        <td className="pers">{cell.pers || '—'}</td>
                        <td className="num">{cell.mh ? hrs(cell.reg) : '—'}</td>
                        <td className="num">{cell.mh ? hrs(cell.ovt) : '—'}</td>
                        <td className="mh">{cell.mh ? hrs(cell.mh) : '—'}</td>
                      </React.Fragment>
                    ))}
                    <td className="pers">{row.total.pers}</td>
                    <td className="num">{hrs(row.total.reg)}</td>
                    <td className="num">{hrs(row.total.ovt)}</td>
                    <td className="mh">{hrs(row.total.mh)}</td>
                  </tr>
                )) : <tr><td colSpan={6} className="mh-empty">No bookings on this work date.</td></tr>}
              </tbody>
              <tfoot>
                <tr className="total">
                  <td /><td className="sticky">Total</td>
                  {grid.total.map((cell, index) => (
                    <React.Fragment key={`t-${index}`}>
                      <td className="pers">{cell.pers}</td>
                      <td className="num">{hrs(cell.reg)}</td>
                      <td className="num">{hrs(cell.ovt)}</td>
                      <td className="mh">{hrs(cell.mh)}</td>
                    </React.Fragment>
                  ))}
                  <td className="pers">{grid.grand.pers}</td>
                  <td className="num">{hrs(grid.grand.reg)}</td>
                  <td className="num">{hrs(grid.grand.ovt)}</td>
                  <td className="mh">{hrs(grid.grand.mh)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </article>
        <div className="mh-stack">
          <article className="mh-card">
            <div className="mh-card-head"><h3>Man-Hour Distribution (Total: {hrs(day.mh)} hrs)</h3></div>
            <div className="mh-card-body">
              <Donut
                center={hrs(day.mh)}
                sub="Total MH"
                slices={[
                  { name: 'Regular Hours', value: Math.max(0, day.reg - Math.min(day.night, day.reg)), color: '#2563eb' },
                  { name: 'Overtime Hours', value: Math.max(0, day.ovt - Math.max(0, day.night - day.reg)), color: '#f59e0b' },
                  { name: 'Night Work', value: day.night, color: '#6366f1' },
                ]}
              />
            </div>
          </article>
          <article className="mh-card">
            <div className="mh-card-head"><h3>Man-Hours by Project</h3></div>
            <div className="mh-card-body">
              <ChartBox height={220}>
                <ResponsiveContainer>
                  <BarChart data={projectBars}>
                    <CartesianGrid stroke="#eef2f7" vertical={false} />
                    <XAxis dataKey="name" tick={axis} axisLine={false} tickLine={false} />
                    <YAxis tick={axis} axisLine={false} tickLine={false} />
                    <Tooltip />
                    <Legend />
                    <Bar dataKey="reg" name="Regular Hours (REG)" stackId="a" fill="#2563eb" />
                    <Bar dataKey="ovt" name="Overtime Hours (OVT)" stackId="a" fill="#f59e0b" radius={[3, 3, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </ChartBox>
            </div>
          </article>
        </div>
      </section>
    </>
  );
}
