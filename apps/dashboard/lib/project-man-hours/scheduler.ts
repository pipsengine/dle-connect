import { sendTransactionalEmail, resolveMailProvider } from '@/lib/mail-service';
import { dispatchDaily, type ManHourMail } from '@/lib/project-man-hours/dispatch';
import { manHourRepository } from '@/lib/project-man-hours/repository';
import { reportDatesDue } from '@/lib/project-man-hours/schedule-clock';

const TICK_MS = Number(process.env.DLE_MH_DAILY_SCHEDULER_INTERVAL_MS || 30 * 60_000);

let started = false;
let tickTimer: ReturnType<typeof setInterval> | null = null;
let tickInFlight = false;
let lastTickAt: string | null = null;
let lastTickSummary = '';

export const manHourDailyEmailDisabled = () => {
  const flag = String(process.env.DLE_MH_DAILY_EMAIL ?? 'on').trim().toLowerCase();
  return flag === 'off' || flag === 'false' || flag === '0';
};

const sendHour = () => {
  const value = Number(process.env.DLE_MH_DAILY_SEND_HOUR ?? 7);
  return Number.isFinite(value) ? Math.max(0, Math.min(23, value)) : 7;
};

export const dailyMailBasis = () => (process.env.DLE_MH_DAILY_BASIS === 'approved' ? 'approved' : 'booked');

export const dailyMailRevision = () => String(process.env.DLE_MH_DAILY_REVISION || '1').trim() || '1';

export const getManHourDailySchedulerStatus = () => ({
  started,
  tickIntervalMs: TICK_MS,
  sendAfterHour: sendHour(),
  timeZone: 'Africa/Lagos',
  basis: dailyMailBasis(),
  revision: dailyMailRevision(),
  lastTickAt,
  lastTickSummary,
  tickInFlight,
  disabled: manHourDailyEmailDisabled(),
});

const deliver = async (message: ManHourMail) => {
  const result = await sendTransactionalEmail({
    to: message.to,
    subject: message.subject,
    text: message.text,
    html: message.html,
    fileAttachments: message.attachments.map((file) => ({
      filename: file.filename,
      content: file.content,
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    })),
  });
  if (!result.sent) throw new Error(result.reason || 'Email was not sent.');
  return result;
};

export async function runManHourDailyDispatch(input: { date: string; revision?: string; basis?: 'booked' | 'approved' }) {
  return dispatchDaily({
    date: input.date,
    revision: input.revision || dailyMailRevision(),
    basis: input.basis || dailyMailBasis(),
    repo: manHourRepository,
    mailer: { send: deliver },
  });
}

export const runManHourDailySchedulerTick = async (input?: { force?: boolean }) => {
  if (tickInFlight) return { tickSkipped: true as const, reason: 'Tick already in progress.' };
  if (manHourDailyEmailDisabled()) return { tickSkipped: true as const, reason: 'Daily man-hour email is turned off.' };
  if (!resolveMailProvider()) return { tickSkipped: true as const, reason: 'Mail provider is not configured.' };
  const dates = reportDatesDue(new Date(), input?.force ? 0 : sendHour());
  if (!dates.length) {
    lastTickAt = new Date().toISOString();
    lastTickSummary = 'Outside the Lagos working-morning window.';
    return { tickSkipped: true as const, reason: lastTickSummary };
  }
  tickInFlight = true;
  lastTickAt = new Date().toISOString();
  try {
    const results = [];
    for (const date of dates) {
      results.push(...await runManHourDailyDispatch({ date }));
    }
    const sent = results.filter((row) => row.status === 'sent').length;
    const skipped = results.filter((row) => row.status === 'skipped').length;
    const failed = results.filter((row) => row.status === 'failed').length;
    lastTickSummary = `dates=${dates.join(',')} sent=${sent} skipped=${skipped} failed=${failed}`;
    return { tickSkipped: false as const, dates, sent, skipped, failed };
  } catch (error) {
    lastTickSummary = error instanceof Error ? error.message : 'Daily man-hour tick failed.';
    return { tickSkipped: false as const, error: lastTickSummary };
  } finally {
    tickInFlight = false;
  }
};

export const ensureManHourDailySchedulerStarted = () => {
  if (started || manHourDailyEmailDisabled()) return;
  started = true;
  void runManHourDailySchedulerTick();
  tickTimer = setInterval(() => {
    void runManHourDailySchedulerTick();
  }, TICK_MS);
  if (typeof tickTimer.unref === 'function') tickTimer.unref();
};
