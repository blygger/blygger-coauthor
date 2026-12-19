// Recurring times for scheduled jobs (design §15): every day, a weekday each week, or a
// day each month, at a wall-clock time in an IANA timezone. Pure functions over
// instants; the host's ticker and a local cron/launchd job both ask the same question:
// "which occurrence is the latest one at or before now, and has it been done?"

export type Schedule = {
  every: 'day' | 'week' | 'month';
  /** week: sun … sat; month: 1–31 (clamped to the month's last day). Ignored for day. */
  day?: string | number;
  /** HH:MM, 24-hour, local to `timezone`. Default 08:00. */
  time?: string;
  /** IANA name. Default UTC. */
  timezone?: string;
};

export const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

export function checkSchedule(s: Schedule): string | undefined {
  if (!s || !['day', 'week', 'month'].includes(s.every)) return 'schedule.every must be day, week or month';
  if (s.every === 'week' && !WEEKDAYS.includes(String(s.day ?? '').toLowerCase().slice(0, 3))) return 'a weekly schedule needs day: sun, mon, tue, wed, thu, fri or sat';
  if (s.every === 'month' && !(Number.isInteger(Number(s.day)) && Number(s.day) >= 1 && Number(s.day) <= 31)) return 'a monthly schedule needs day: 1–31';
  if (s.time !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(s.time)) return 'schedule.time must be HH:MM (24-hour)';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: s.timezone ?? 'UTC' });
  } catch {
    return `unknown timezone ${s.timezone}`;
  }
  return undefined;
}

type Parts = { y: number; m: number; d: number; h: number; mi: number; s: number; wd: number };
const formatters = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string) {
  let f = formatters.get(tz);
  if (!f) formatters.set(tz, (f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', weekday: 'short' })));
  return f;
}

/** The wall-clock fields of an instant in a timezone. */
export function zonedParts(instant: number, tz: string): Parts {
  const p: Record<string, string> = {};
  for (const x of fmt(tz).formatToParts(new Date(instant))) p[x.type] = x.value;
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour % 24, mi: +p.minute, s: +p.second, wd: WEEKDAYS.indexOf(p.weekday.toLowerCase().slice(0, 3)) };
}

/** The instant at a wall-clock time in a timezone. In a DST gap it lands an hour later;
 *  in an overlap, on the first of the two. */
export function zonedInstant(y: number, m: number, d: number, h: number, mi: number, tz: string): number {
  const wall = Date.UTC(y, m - 1, d, h, mi);
  const offsetAt = (t: number) => {
    const p = zonedParts(t, tz);
    return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(t / 1000) * 1000;
  };
  let t = wall - offsetAt(wall);
  t = wall - offsetAt(t);
  return t;
}

function matches(s: Schedule, y: number, m: number, d: number): boolean {
  if (s.every === 'day') return true;
  if (s.every === 'week') return new Date(Date.UTC(y, m - 1, d)).getUTCDay() === WEEKDAYS.indexOf(String(s.day).toLowerCase().slice(0, 3));
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return d === Math.min(Number(s.day), last);
}

/** The latest scheduled instant strictly before `before` (or at `before` when `inclusive`). */
export function occurrenceBefore(s: Schedule, before: number, inclusive = true): number {
  const tz = s.timezone ?? 'UTC';
  const [h, mi] = (s.time ?? '08:00').split(':').map(Number);
  const today = zonedParts(before, tz);
  for (let k = 0; k < 400; k++) {
    const day = new Date(Date.UTC(today.y, today.m - 1, today.d - k));
    const y = day.getUTCFullYear(), m = day.getUTCMonth() + 1, d = day.getUTCDate();
    if (!matches(s, y, m, d)) continue;
    const t = zonedInstant(y, m, d, h, mi, tz);
    if (inclusive ? t <= before : t < before) return t;
  }
  throw new Error('no occurrence found in the past 400 days');
}

/** The period that ends at the latest occurrence at or before `now`: from the occurrence
 *  before it (exclusive) to it (inclusive). A weekly schedule gives the past seven days. */
export function latestPeriod(s: Schedule, now: number): { start: number; end: number } {
  const end = occurrenceBefore(s, now, true);
  return { start: occurrenceBefore(s, end, false), end };
}
