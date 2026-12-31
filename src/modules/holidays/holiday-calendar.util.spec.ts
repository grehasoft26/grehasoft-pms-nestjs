import {
  deductsWorkingDay,
  displayDate,
  weekdayName,
  weekdayOf,
  weeklyOffKind,
  weeklyOffLabel,
} from './holiday-calendar.util';

describe('holiday calendar rules (weekly offs)', () => {
  it('names the weekday of a date key without depending on the server time zone', () => {
    expect(weekdayName('2027-01-26')).toBe('Tuesday');
    expect(weekdayName('2027-08-15')).toBe('Sunday');
    expect(weekdayName('2028-02-29')).toBe('Tuesday');
    expect(weekdayOf('2027-01-09')).toBe(6);
  });

  it('rejects keys that are not real calendar dates', () => {
    for (const key of ['2027-02-30', '2027-13-01', '27-01-01', '2027-1-1', '', 'not-a-date', '2027-02-29']) {
      expect(weekdayOf(key)).toBeNull();
      expect(weekdayName(key)).toBe('');
      expect(weeklyOffKind(key)).toBeNull();
    }
  });

  it('treats every Sunday as a weekly off', () => {
    for (const key of ['2027-02-14', '2027-08-15', '2027-01-03', '2027-01-31']) {
      expect(weeklyOffKind(key)).toBe('SUNDAY');
      expect(deductsWorkingDay(key)).toBe(false);
    }
  });

  it('treats only the second Saturday (day 8-14) as a weekly off', () => {
    // Second Saturdays at both edges of the 8-14 window
    expect(weeklyOffKind('2027-05-08')).toBe('SECOND_SATURDAY');
    expect(weeklyOffKind('2027-08-14')).toBe('SECOND_SATURDAY');
    expect(weeklyOffKind('2027-01-09')).toBe('SECOND_SATURDAY');
    // First, third and other Saturdays are working days
    expect(weeklyOffKind('2027-08-07')).toBeNull(); // day 7
    expect(weeklyOffKind('2027-05-15')).toBeNull(); // day 15
    expect(weeklyOffKind('2027-01-02')).toBeNull();
    expect(weeklyOffKind('2027-05-01')).toBeNull();
    expect(weeklyOffKind('2027-12-25')).toBeNull();
    expect(deductsWorkingDay('2027-12-25')).toBe(true);
    expect(deductsWorkingDay('2027-05-08')).toBe(false);
  });

  it('counts weekday holidays as a working-day deduction', () => {
    for (const key of ['2027-01-26', '2027-03-15', '2027-10-01', '2027-06-16']) {
      expect(weeklyOffKind(key)).toBeNull();
      expect(deductsWorkingDay(key)).toBe(true);
    }
  });

  it('formats labels and display dates', () => {
    expect(displayDate('2027-01-26')).toBe('26-01-2027');
    expect(weeklyOffLabel('SUNDAY')).toBe('a Sunday');
    expect(weeklyOffLabel('SECOND_SATURDAY')).toBe('the second Saturday of the month');
  });
});
