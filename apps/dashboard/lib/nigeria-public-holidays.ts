import path from 'node:path';
import { isStatutoryNigeriaWorkHoliday } from '@/lib/final-entitlement-sheet';
import { readHrisDataFile, writeHrisDataFile } from '@/lib/hris-data-paths';

export { isStatutoryNigeriaWorkHoliday };

export type NigeriaPublicHoliday = {
  id: string;
  label: string;
  date: string;
  source: 'google-calendar' | 'fallback' | 'hr-override';
};

const resolveDashboardRoot = () => {
  const cwd = process.cwd();
  const dashboardSuffix = path.join('apps', 'dashboard');
  return cwd.endsWith(dashboardSuffix) ? cwd : path.join(cwd, dashboardSuffix);
};

const DATA_DIR = process.env.DLE_HRIS_DATA_DIR
  ? path.resolve(process.env.DLE_HRIS_DATA_DIR)
  : path.join(resolveDashboardRoot(), 'data', 'hris');

const CACHE_PATH = path.join(DATA_DIR, 'nigeria-public-holidays-cache.json');
const PAYROLL_HOLIDAY_PATH = path.join(DATA_DIR, 'payroll-public-holidays.json');
const LEAVE_CALENDAR_PATH = path.join(DATA_DIR, 'leave-calendar-config.json');

/** Google Calendar public ICS for Holidays in Nigeria. */
export const NIGERIA_GOOGLE_HOLIDAY_ICS_URL =
  'https://calendar.google.com/calendar/ical/en.ng%23holiday%40group.v.calendar.google.com/public/basic.ics';

/** Official Google calendar ID (also try `.official` variant). */
export const NIGERIA_GOOGLE_HOLIDAY_ICS_URLS = [
  NIGERIA_GOOGLE_HOLIDAY_ICS_URL,
  'https://calendar.google.com/calendar/ical/en.ng.official%23holiday%40group.v.calendar.google.com/public/basic.ics',
];

const CACHE_TTL_MS = 12 * 60 * 60 * 1000;

const compact = (value: unknown) => String(value || '').trim();
const dateOnly = (value: string) => compact(value).slice(0, 10);

/** Fixed / commonly observed Nigerian public holidays used when Google ICS is unreachable. */
export const nigeriaFallbackHolidaysForYear = (year: number): NigeriaPublicHoliday[] => {
  const fixed: Array<[string, string]> = [
    [`${year}-01-01`, "New Year's Day"],
    [`${year}-05-01`, 'Workers\' Day'],
    [`${year}-06-12`, 'Democracy Day'],
    [`${year}-10-01`, 'Independence Day'],
    [`${year}-12-25`, 'Christmas Day'],
    [`${year}-12-26`, 'Boxing Day'],
  ];
  return fixed.map(([date, label]) => ({
    id: `ng-fallback-${date}`,
    label,
    date,
    source: 'fallback' as const,
  }));
};

const unfoldIcsLines = (raw: string) =>
  raw.replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '');

const parseIcsDate = (value: string): string | null => {
  const raw = compact(value);
  if (/^\d{8}$/.test(raw)) return `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
  return null;
};

export const parseGoogleHolidayIcs = (icsText: string): NigeriaPublicHoliday[] => {
  const text = unfoldIcsLines(icsText);
  const events = text.split('BEGIN:VEVENT').slice(1);
  const holidays: NigeriaPublicHoliday[] = [];
  for (const chunk of events) {
    const block = chunk.split('END:VEVENT')[0] || '';
    const summary = compact(block.match(/^SUMMARY(?:;[^:]*)?:(.+)$/m)?.[1]);
    const dtStart = compact(block.match(/^DTSTART(?:;[^:]*)?:(.+)$/m)?.[1]);
    const uid = compact(block.match(/^UID:(.+)$/m)?.[1]) || `${dtStart}-${summary}`;
    const date = parseIcsDate(dtStart);
    if (!date || !summary) continue;
    // Skip multi-day "observance" noise without a clear date; Google uses DATE values for holidays.
    holidays.push({
      id: `gcal-${uid}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120),
      label: summary.replace(/\\,/g, ',').replace(/\\n/g, ' '),
      date,
      source: 'google-calendar',
    });
  }
  const byDate = new Map<string, NigeriaPublicHoliday>();
  for (const item of holidays) {
    const existing = byDate.get(item.date);
    if (!existing || item.label.length > existing.label.length) byDate.set(item.date, item);
  }
  return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
};

const readJsonFile = async <T>(filePath: string, fallback: T): Promise<T> => {
  try {
    const found = await readHrisDataFile(path.basename(filePath), filePath);
    if (!found?.text) return fallback;
    return JSON.parse(found.text) as T;
  } catch {
    return fallback;
  }
};

const writeJsonFile = async (filePath: string, value: unknown) => {
  const contents = `${JSON.stringify(value, null, 2)}\n`;
  try {
    await writeHrisDataFile(path.basename(filePath), contents, filePath);
    return true;
  } catch (error) {
    console.warn(
      `[holidays] Could not persist ${path.basename(filePath)}:`,
      error instanceof Error ? error.message : error,
    );
    return false;
  }
};

type HolidayCache = {
  fetchedAt: string;
  sourceUrl?: string;
  holidays: NigeriaPublicHoliday[];
};

const fetchIcsText = async (url: string): Promise<string | null> => {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'text/calendar, text/plain, */*' },
      cache: 'no-store',
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  }
};

export const fetchNigeriaPublicHolidaysFromGoogle = async (): Promise<{
  holidays: NigeriaPublicHoliday[];
  sourceUrl: string | null;
}> => {
  for (const url of NIGERIA_GOOGLE_HOLIDAY_ICS_URLS) {
    const text = await fetchIcsText(url);
    if (!text || !/BEGIN:VEVENT/i.test(text)) continue;
    const holidays = parseGoogleHolidayIcs(text);
    if (holidays.length) return { holidays, sourceUrl: url };
  }
  return { holidays: [], sourceUrl: null };
};

const mergeHolidayLists = (...lists: NigeriaPublicHoliday[][]) => {
  const byDate = new Map<string, NigeriaPublicHoliday>();
  const rank = (source: NigeriaPublicHoliday['source']) =>
    (source === 'hr-override' ? 3 : source === 'google-calendar' ? 2 : 1);
  for (const list of lists) {
    for (const item of list) {
      const date = dateOnly(item.date);
      if (!date) continue;
      const next = { ...item, date, label: compact(item.label) || 'Public Holiday' };
      const existing = byDate.get(date);
      if (!existing || rank(next.source) >= rank(existing.source)) byDate.set(date, next);
    }
  }
  return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
};

const readHrOverrideHolidays = async (): Promise<NigeriaPublicHoliday[]> => {
  const leaveConfig = await readJsonFile<{ holidays?: Array<{ id?: string; label?: string; date?: string }> }>(
    LEAVE_CALENDAR_PATH,
    { holidays: [] },
  );
  return (leaveConfig.holidays || [])
    .map((item) => ({
      id: compact(item.id) || `hr-${dateOnly(String(item.date || ''))}`,
      label: compact(item.label) || 'Public Holiday',
      date: dateOnly(String(item.date || '')),
      source: 'hr-override' as const,
    }))
    .filter((item) => item.date);
};

/**
 * Resolve Nigeria public holidays: Google Calendar ICS (cached), fallback fixed dates, HR overrides.
 * Also syncs payroll-public-holidays.json date list for OT/timesheet day typing.
 */
export const resolveNigeriaPublicHolidays = async (options?: {
  forceRefresh?: boolean;
  years?: number[];
}): Promise<{
  holidays: NigeriaPublicHoliday[];
  dates: string[];
  source: 'google-calendar' | 'cache' | 'fallback';
  sourceUrl?: string | null;
}> => {
  const now = Date.now();
  const year = new Date().getFullYear();
  const years = options?.years?.length ? options.years : [year - 1, year, year + 1];
  const cache = await readJsonFile<HolidayCache | null>(CACHE_PATH, null);
  const cacheAge = cache?.fetchedAt ? now - new Date(cache.fetchedAt).getTime() : Number.POSITIVE_INFINITY;
  const cacheFresh = Boolean(cache?.holidays?.length) && cacheAge < CACHE_TTL_MS && !options?.forceRefresh;

  let rawFeedHolidays: NigeriaPublicHoliday[] = [];
  let source: 'google-calendar' | 'cache' | 'fallback' = 'fallback';
  let sourceUrl: string | null | undefined;

  if (cacheFresh && cache) {
    rawFeedHolidays = cache.holidays;
    source = 'cache';
    sourceUrl = cache.sourceUrl;
  } else {
    const fetched = await fetchNigeriaPublicHolidaysFromGoogle();
    if (fetched.holidays.length) {
      rawFeedHolidays = fetched.holidays;
      source = 'google-calendar';
      sourceUrl = fetched.sourceUrl;
      await writeJsonFile(CACHE_PATH, {
        fetchedAt: new Date().toISOString(),
        sourceUrl: sourceUrl || undefined,
        holidays: rawFeedHolidays,
      } satisfies HolidayCache);
    } else if (cache?.holidays?.length) {
      rawFeedHolidays = cache.holidays;
      source = 'cache';
      sourceUrl = cache.sourceUrl;
    } else {
      rawFeedHolidays = years.flatMap((y) => nigeriaFallbackHolidaysForYear(y));
      source = 'fallback';
    }
  }

  // Google's Nigeria calendar mixes statutory public holidays with cultural observances
  // (Christmas Eve, New Year's Eve, Valentine's, etc.). Leave / OT only use statutory days.
  const nonStatutoryFeedDates = new Set(
    rawFeedHolidays
      .filter((item) => !isStatutoryNigeriaWorkHoliday(item.label))
      .map((item) => item.date),
  );
  const feedHolidays = rawFeedHolidays.filter((item) => isStatutoryNigeriaWorkHoliday(item.label));

  const hrOverrides = (await readHrOverrideHolidays()).filter(
    (item) =>
      String(item.id).startsWith('hr-') ||
      (isStatutoryNigeriaWorkHoliday(item.label) && !nonStatutoryFeedDates.has(item.date)),
  );
  const holidays = mergeHolidayLists(feedHolidays, hrOverrides);
  const dates = holidays.map((item) => item.date);

  // Keep payroll OT holiday list aligned for timesheet day typing.
  // Only persist when dates change — a new syncedAt on every load dirties git and blocks pull.
  try {
    const payroll = await readJsonFile<{ dates?: string[] }>(PAYROLL_HOLIDAY_PATH, { dates: [] });
    const mergedDates = Array.from(
      new Set([
        ...(payroll.dates || [])
          .map(dateOnly)
          .filter((date) => Boolean(date) && !nonStatutoryFeedDates.has(date)),
        ...dates,
      ]),
    ).sort();
    const currentDates = Array.from(new Set((payroll.dates || []).map(dateOnly).filter(Boolean))).sort();
    if (currentDates.join('|') !== mergedDates.join('|')) {
      await writeJsonFile(PAYROLL_HOLIDAY_PATH, { dates: mergedDates, syncedFrom: 'nigeria-public-holidays', syncedAt: new Date().toISOString() });
    }
  } catch {
    // Non-fatal — leave still works with in-memory holidays.
  }

  // Mirror feed into leave calendar holidays (preserve HR overrides / blocked periods).
  try {
    const leaveConfig = await readJsonFile<{
      blockedPeriods?: unknown[];
      holidays?: Array<{ id: string; label: string; date: string }>;
    }>(LEAVE_CALENDAR_PATH, { blockedPeriods: [], holidays: [] });
    const existingHr = new Set(
      (leaveConfig.holidays || [])
        .filter((item) => String(item.id || '').startsWith('hr-') || !String(item.id || '').startsWith('gcal-') && !String(item.id || '').startsWith('ng-fallback-'))
        .map((item) => dateOnly(item.date)),
    );
    const feedForLeave = holidays
      .filter((item) => item.source !== 'hr-override' || !existingHr.has(item.date))
      .map((item) => ({ id: item.id, label: item.label, date: item.date }));
    const hrOnly = (leaveConfig.holidays || []).filter((item) => {
      const id = String(item.id || '');
      const date = dateOnly(item.date);
      if (id.startsWith('hr-')) return Boolean(date);
      if (id.startsWith('gcal-') || id.startsWith('ng-fallback-') || id.startsWith('ng-')) return false;
      // Legacy non-feed entries: drop cultural observances that are not public holidays.
      if (!date || nonStatutoryFeedDates.has(date) || !isStatutoryNigeriaWorkHoliday(item.label)) return false;
      return true;
    });
    const byDate = new Map<string, { id: string; label: string; date: string }>();
    for (const item of [...feedForLeave, ...hrOnly]) {
      if (!item.date) continue;
      if (nonStatutoryFeedDates.has(item.date) && !String(item.id).startsWith('hr-')) continue;
      byDate.set(item.date, item);
    }
    const nextHolidays = Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
    const currentHolidays = (leaveConfig.holidays || [])
      .map((item) => ({ id: item.id, label: item.label, date: dateOnly(item.date) }))
      .filter((item) => item.date)
      .sort((a, b) => a.date.localeCompare(b.date));
    const holidaysChanged = JSON.stringify(currentHolidays) !== JSON.stringify(nextHolidays);
    if (holidaysChanged) {
      await writeJsonFile(LEAVE_CALENDAR_PATH, {
        blockedPeriods: Array.isArray(leaveConfig.blockedPeriods) ? leaveConfig.blockedPeriods : [],
        holidays: nextHolidays,
        holidayFeed: { source, sourceUrl: sourceUrl || null, syncedAt: new Date().toISOString() },
      });
    }
  } catch {
    // Non-fatal
  }

  return { holidays, dates, source, sourceUrl };
};

export const nigeriaHolidayDateSet = async (options?: { forceRefresh?: boolean }) => {
  const resolved = await resolveNigeriaPublicHolidays(options);
  return new Set(resolved.dates);
};

/** Holiday dates for timesheet/OT/payroll day typing. Resolves the Nigeria feed when the cache is empty or stale. */
export const getPayrollPublicHolidayDates = async (options?: { forceRefresh?: boolean }) => {
  try {
    const resolved = await resolveNigeriaPublicHolidays(options);
    return resolved.dates;
  } catch (error) {
    console.warn('[holidays] Using in-memory fallback dates:', error instanceof Error ? error.message : error);
    const year = new Date().getFullYear();
    return [year - 1, year, year + 1].flatMap((item) => nigeriaFallbackHolidaysForYear(item)).map((item) => item.date);
  }
};

export const writePayrollPublicHolidayDates = async (dates: string[]) => {
  const normalized = Array.from(
    new Set(dates.map(dateOnly).filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date))),
  ).sort();
  const saved = await writeJsonFile(PAYROLL_HOLIDAY_PATH, { dates: normalized, updatedAt: new Date().toISOString() });
  if (!saved) {
    throw new Error('Unable to save public holiday dates. The HRIS data folder is not writable.');
  }
  return normalized;
};
