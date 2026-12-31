import { execFileSync } from 'child_process';
import * as path from 'path';
import {
  SEO_BUSINESS_TIME_ZONE,
  businessMonthRange,
  businessToday,
  businessWeekRange,
} from './seo-business-date';

/**
 * Phase 5.5b: SEO business dates are Asia/Kolkata calendar days whatever the server's time zone.
 * India is UTC+05:30 all year (no daylight saving), so business midnight is 18:30:00.000Z of the
 * previous UTC day.
 *
 * The boundary cases run in this process. The server-time-zone independence is checked in child
 * Node processes started with TZ=UTC, Asia/Kolkata and America/Los_Angeles: a test file cannot
 * change its own time zone (Jest gives each file a copy of process.env), so a child process is
 * the only reliable way to run the real helper under another server zone.
 */
const SERVER_ZONES = ['UTC', 'Asia/Kolkata', 'America/Los_Angeles'];
/** Boundary instants checked under every server zone. */
const INSTANTS = [
  '2026-12-29T04:00:00.000Z', // 09:30 IST
  '2026-12-28T18:29:59.999Z', // just before business midnight
  '2026-12-28T18:30:00.000Z', // business midnight
  '2026-12-28T18:30:00.001Z', // just after
  '2026-11-30T18:29:59.999Z', // last moment of November (IST)
  '2026-11-30T18:30:00.000Z', // first moment of December (IST)
  '2026-12-31T18:29:59.999Z', // last moment of 2026 (IST)
  '2026-12-31T18:30:00.000Z', // first moment of 2027 (IST)
  '2028-02-28T18:30:00.000Z', // 29 Feb 2028 (leap day)
  '2027-01-03T18:29:59.999Z', // Sunday, last moment of the week
  '2027-01-03T18:30:00.000Z', // the next Monday
];
/** Every helper value for INSTANTS, as ISO strings (plus the zone's own offset, as a control). */
const SCENARIO_SCRIPT = `
  const h = require(${JSON.stringify(path.join(__dirname, 'seo-business-date'))});
  const instants = ${JSON.stringify(INSTANTS)};
  const r = (x) => [x.start.toISOString(), x.end.toISOString()];
  console.log(JSON.stringify({
    offset: new Date(instants[0]).getTimezoneOffset(),
    values: instants.map((i) => { const n = new Date(i); return [
      h.businessToday(n).toISOString(), r(h.businessWeekRange(n)),
      r(h.businessMonthRange(n)), r(h.businessMonthRange(n, -1)),
    ]; }),
  }));
`;
const day = (ymd: string) => ymd; // readability: expected values are calendar days
const iso = (d: Date) => d.toISOString();
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const range = (r: { start: Date; end: Date }) => [ymd(r.start), ymd(r.end)];

describe('SEO business dates (Asia/Kolkata)', () => {
  it('uses the fixed business time zone', () => {
    expect(SEO_BUSINESS_TIME_ZONE).toBe('Asia/Kolkata');
  });

  it('server time zone does not matter: UTC, Asia/Kolkata and Los Angeles servers agree', () => {
    const runs = SERVER_ZONES.map((TZ) =>
      JSON.parse(
        execFileSync(
          process.execPath,
          ['-r', 'ts-node/register/transpile-only', '-e', SCENARIO_SCRIPT],
          { env: { ...process.env, TZ } },
        ).toString(),
      ),
    );
    // Control: the three servers really are in different zones
    expect(runs.map((r) => r.offset)).toEqual([0, -330, 480]);
    // ...yet every business date and range is identical, and equal to this process's results
    const here = INSTANTS.map((i) => {
      const n = new Date(i);
      const r = (x: { start: Date; end: Date }) => [iso(x.start), iso(x.end)];
      return [
        iso(businessToday(n)),
        r(businessWeekRange(n)),
        r(businessMonthRange(n)),
        r(businessMonthRange(n, -1)),
      ];
    });
    for (const run of runs) expect(run.values).toEqual(here);
    expect(here[0]).toEqual([
      '2026-12-29T00:00:00.000Z',
      ['2026-12-28T00:00:00.000Z', '2027-01-04T00:00:00.000Z'],
      ['2026-12-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z'],
      ['2026-11-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z'],
    ]);
  }, 60000);

  it('business midnight: just before, exactly at, and just after', () => {
    expect(ymd(businessToday(new Date('2026-12-28T18:29:59.999Z')))).toBe(
      day('2026-12-28'),
    );
    expect(ymd(businessToday(new Date('2026-12-28T18:30:00.000Z')))).toBe(
      day('2026-12-29'),
    );
    expect(ymd(businessToday(new Date('2026-12-28T18:30:00.001Z')))).toBe(
      day('2026-12-29'),
    );
  });

  it('returns the stored-DATE representation: UTC midnight, equal to new Date("YYYY-MM-DD")', () => {
    const today = businessToday(new Date('2026-12-28T20:00:00Z')); // 01:30 IST, 29 Dec
    expect(iso(today)).toBe('2026-12-29T00:00:00.000Z');
    // How createDailyLog writes log_date from the form's 'YYYY-MM-DD'
    expect(today.getTime()).toBe(new Date('2026-12-29').getTime());
    for (const r of [
      businessWeekRange(new Date('2026-12-28T20:00:00Z')),
      businessMonthRange(new Date('2026-12-28T20:00:00Z')),
    ]) {
      expect(iso(r.start).endsWith('T00:00:00.000Z')).toBe(true);
      expect(iso(r.end).endsWith('T00:00:00.000Z')).toBe(true);
    }
  });

  it('month boundary: the last moment of November and the first moment of December', () => {
    const lastOfNov = new Date('2026-11-30T18:29:59.999Z'); // 23:59:59.999 IST, 30 Nov
    const firstOfDec = new Date('2026-11-30T18:30:00.000Z'); // 00:00 IST, 1 Dec
    expect(ymd(businessToday(lastOfNov))).toBe('2026-11-30');
    expect(range(businessMonthRange(lastOfNov))).toEqual([
      '2026-11-01',
      '2026-12-01',
    ]);
    expect(ymd(businessToday(firstOfDec))).toBe('2026-12-01');
    expect(range(businessMonthRange(firstOfDec))).toEqual([
      '2026-12-01',
      '2027-01-01',
    ]);
  });

  it('year boundary: December to January', () => {
    const lastOf2026 = new Date('2026-12-31T18:29:59.999Z');
    const firstOf2027 = new Date('2026-12-31T18:30:00.000Z');
    expect(ymd(businessToday(lastOf2026))).toBe('2026-12-31');
    expect(range(businessMonthRange(lastOf2026))).toEqual([
      '2026-12-01',
      '2027-01-01',
    ]);
    expect(ymd(businessToday(firstOf2027))).toBe('2027-01-01');
    expect(range(businessMonthRange(firstOf2027))).toEqual([
      '2027-01-01',
      '2027-02-01',
    ]);
    // The week of 1 Jan 2027 (a Friday) starts on Monday 28 Dec 2026
    expect(range(businessWeekRange(firstOf2027))).toEqual([
      '2026-12-28',
      '2027-01-04',
    ]);
  });

  it('leap-year February (2028) and a common February (2027)', () => {
    const leapDay = new Date('2028-02-28T18:30:00.000Z'); // 00:00 IST, 29 Feb 2028
    expect(ymd(businessToday(leapDay))).toBe('2028-02-29');
    expect(range(businessMonthRange(leapDay))).toEqual([
      '2028-02-01',
      '2028-03-01',
    ]);
    expect(ymd(businessToday(new Date('2028-02-29T18:30:00.000Z')))).toBe(
      '2028-03-01',
    );
    expect(ymd(businessToday(new Date('2027-02-28T18:30:00.000Z')))).toBe(
      '2027-03-01',
    );
    expect(range(businessMonthRange(new Date('2027-02-15T06:00:00Z')))).toEqual(
      ['2027-02-01', '2027-03-01'],
    );
  });

  it('weeks start on Monday; Sunday is in the week; the next Monday starts a new week', () => {
    const week = ['2026-12-28', '2027-01-04'];
    // Monday 00:00 IST
    expect(
      range(businessWeekRange(new Date('2026-12-27T18:30:00.000Z'))),
    ).toEqual(week);
    // Sunday 3 Jan 2027, 23:59:59.999 IST
    expect(
      range(businessWeekRange(new Date('2027-01-03T18:29:59.999Z'))),
    ).toEqual(week);
    // Monday 4 Jan 2027, 00:00 IST: the following week
    expect(
      range(businessWeekRange(new Date('2027-01-03T18:30:00.000Z'))),
    ).toEqual(['2027-01-04', '2027-01-11']);
    // A week spanning a month end: Sunday 1 Mar 2026 belongs to the week of Monday 23 Feb
    expect(range(businessWeekRange(new Date('2026-03-01T10:00:00Z')))).toEqual([
      '2026-02-23',
      '2026-03-02',
    ]);
  });

  it('previous and later calendar months by offset, across year ends', () => {
    const jan = new Date('2027-01-15T06:00:00Z');
    expect(range(businessMonthRange(jan, -1))).toEqual([
      '2026-12-01',
      '2027-01-01',
    ]);
    expect(range(businessMonthRange(jan, -5))).toEqual([
      '2026-08-01',
      '2026-09-01',
    ]);
    expect(range(businessMonthRange(jan, -13))).toEqual([
      '2025-12-01',
      '2026-01-01',
    ]);
    expect(
      range(businessMonthRange(new Date('2026-12-15T06:00:00Z'), 1)),
    ).toEqual(['2027-01-01', '2027-02-01']);
  });

  it('defaults to the current instant', () => {
    expect(businessToday().getTime()).toBe(businessToday(new Date()).getTime());
  });
});
