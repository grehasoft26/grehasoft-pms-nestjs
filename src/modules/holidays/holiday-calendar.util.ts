/**
 * Calendar rules shared by Holidays Management and (later) the employee attendance report.
 *
 * Weekly offs: every Sunday and the second Saturday of every month (the Saturday falling on day 8-14).
 * A holiday may still be added on a weekly-off day (after a confirmation), but such a holiday must NOT
 * remove an extra working day: a report treats a day as non-working when it is a weekly off OR a holiday,
 * counting it once (`deductsWorkingDay` is false for a holiday on a weekly off).
 *
 * Dates are calendar keys "YYYY-MM-DD" (the business calendar, Asia/Kolkata): no time of day and no time zone,
 * so the weekday never depends on the server's zone.
 */

export type WeeklyOffKind = 'SUNDAY' | 'SECOND_SATURDAY';

export const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

const DATE_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Day of week (0 = Sunday) of a "YYYY-MM-DD" key, or null when it is not a real calendar date. */
export function weekdayOf(dateKey: string): number | null {
  const m = DATE_KEY.exec(dateKey);
  if (!m) return null;
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (date.getUTCMonth() !== Number(m[2]) - 1 || date.getUTCDate() !== Number(m[3])) return null;
  return date.getUTCDay();
}

/** "Monday" etc. for a "YYYY-MM-DD" key ('' when the key is not a date). */
export function weekdayName(dateKey: string): string {
  const day = weekdayOf(dateKey);
  return day === null ? '' : WEEKDAY_NAMES[day];
}

/** The weekly off a "YYYY-MM-DD" day falls on: every Sunday, and the second Saturday of the month (day 8-14). */
export function weeklyOffKind(dateKey: string): WeeklyOffKind | null {
  const day = weekdayOf(dateKey);
  if (day === 0) return 'SUNDAY';
  if (day === 6) {
    const dayOfMonth = Number(dateKey.slice(8, 10));
    if (dayOfMonth >= 8 && dayOfMonth <= 14) return 'SECOND_SATURDAY';
  }
  return null;
}

/** Human label of a weekly off, for messages. */
export function weeklyOffLabel(kind: WeeklyOffKind): string {
  return kind === 'SUNDAY' ? 'a Sunday' : 'the second Saturday of the month';
}

/**
 * Whether a holiday on this day removes a working day. False on a weekly off: that day is already non-working,
 * so counting the holiday too would deduct the same day twice.
 */
export function deductsWorkingDay(dateKey: string): boolean {
  return weeklyOffKind(dateKey) === null;
}

/** "DD-MM-YYYY" (the format the PMS shows) of a "YYYY-MM-DD" key. */
export function displayDate(dateKey: string): string {
  return `${dateKey.slice(8, 10)}-${dateKey.slice(5, 7)}-${dateKey.slice(0, 4)}`;
}
