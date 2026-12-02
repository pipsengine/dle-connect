/** Africa/Lagos clock for the daily man-hour email. Pure: no database and no mail. */

const lagosDate = (now: Date) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);

const lagosHour = (now: Date) => {
  const hour = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Lagos', hour: '2-digit', hourCycle: 'h23' }).format(now);
  return Number(hour);
};

const addDays = (iso: string, days: number) => {
  const [year, month, day] = iso.split('-').map(Number);
  const cursor = new Date(Date.UTC(year, month - 1, day));
  cursor.setUTCDate(cursor.getUTCDate() + days);
  return cursor.toISOString().slice(0, 10);
};

const weekdayIndex = (iso: string) => {
  const [year, month, day] = iso.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
};

/**
 * Working-morning dates still due.
 * Tuesday–Friday cover the previous Lagos day.
 * Monday covers Friday, Saturday, and Sunday so weekend work is not dropped.
 * Saturday and Sunday do not send.
 */
export function reportDatesDue(now = new Date(), sendAfterHour = 7) {
  if (lagosHour(now) < sendAfterHour) return [];
  const today = lagosDate(now);
  const weekday = weekdayIndex(today);
  if (weekday === 0 || weekday === 6) return [];
  const back = weekday === 1 ? 3 : 1;
  const dates: string[] = [];
  for (let offset = back; offset >= 1; offset -= 1) dates.push(addDays(today, -offset));
  return dates;
}

export function lagosToday(now = new Date()) {
  return lagosDate(now);
}
