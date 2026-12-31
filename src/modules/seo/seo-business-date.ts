/**
 * Business dates for the SEO module, in the fixed business time zone (Asia/Kolkata), whatever the
 * server's own time zone.
 *
 * A business date is returned as the Date at UTC midnight of that calendar day: exactly how a
 * daily log's DATE column is written (`new Date('YYYY-MM-DD')` parses as UTC midnight) and how the
 * log list's start/end date filters query it. Comparisons with DATE columns therefore use the same
 * representation as the stored values. Periods are half-open: `{ gte: start, lt: end }`.
 */
export const SEO_BUSINESS_TIME_ZONE = 'Asia/Kolkata';

export type BusinessDateRange = { start: Date; end: Date };

const calendarFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: SEO_BUSINESS_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** The calendar day (UTC midnight) for year, month (1-12, may overflow) and day (may overflow). */
const utcDay = (year: number, month: number, day: number) =>
  new Date(Date.UTC(year, month - 1, day));

/** Year, month (1-12) and day of `now` on the business calendar. */
const businessCalendarDay = (now: Date) => {
  const parts = Object.fromEntries(
    calendarFormat
      .formatToParts(now)
      .filter((p) => p.type !== 'literal')
      .map((p) => [p.type, Number(p.value)]),
  );
  return { year: parts.year, month: parts.month, day: parts.day };
};

/** Today's business date (UTC midnight of the Asia/Kolkata calendar day). */
export function businessToday(now: Date = new Date()): Date {
  const { year, month, day } = businessCalendarDay(now);
  return utcDay(year, month, day);
}

/**
 * The business calendar month containing `now`, or `offset` months from it (-1 = the previous
 * month): its first day (inclusive) to the first day of the following month (exclusive).
 */
export function businessMonthRange(
  now: Date = new Date(),
  offset = 0,
): BusinessDateRange {
  const { year, month } = businessCalendarDay(now);
  return {
    start: utcDay(year, month + offset, 1),
    end: utcDay(year, month + offset + 1, 1),
  };
}

/** The business calendar week containing `now`: Monday (inclusive) to the next Monday (exclusive). */
export function businessWeekRange(now: Date = new Date()): BusinessDateRange {
  const today = businessToday(now);
  const daysSinceMonday = (today.getUTCDay() + 6) % 7; // getUTCDay: Sunday 0 ... Saturday 6
  const start = utcDay(
    today.getUTCFullYear(),
    today.getUTCMonth() + 1,
    today.getUTCDate() - daysSinceMonday,
  );
  return {
    start,
    end: utcDay(
      start.getUTCFullYear(),
      start.getUTCMonth() + 1,
      start.getUTCDate() + 7,
    ),
  };
}
