/**
 * Leave rules shared by LeaveService and its tests (pure; no database).
 *
 * - Statuses: PENDING -> APPROVED | REJECTED | CANCELLED; APPROVED -> CANCELLED (admin only). REJECTED and CANCELLED
 *   are final.
 * - Day count: working days only. Sundays, second Saturdays (holiday-calendar.util) and company holidays inside the
 *   range are not counted. A half day is a single working date and counts 0.5.
 * - Employees apply for today and later only (business date, Asia/Kolkata); admins may add leave for any date.
 */
import { WeeklyOffKind, weeklyOffKind } from '../holidays/holiday-calendar.util';

export const LEAVE_STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'] as const;
export type LeaveStatus = (typeof LEAVE_STATUSES)[number];
export const LEAVE_DAY_TYPES = ['FULL', 'HALF'] as const;
export type LeaveDayType = (typeof LEAVE_DAY_TYPES)[number];
/** DESKTOP_TRACKER: applied by the employee; PMS: added by a MANAGE_LEAVE user. */
export type LeaveSource = 'DESKTOP_TRACKER' | 'PMS';
/** Who acts on a request: its own employee, or a MANAGE_LEAVE user. */
export type LeaveActor = 'EMPLOYEE' | 'MANAGER';

/** Statuses that hold the dates: a new request may not overlap one of these for the same employee. */
export const LEAVE_BLOCKING_STATUSES: readonly LeaveStatus[] = ['PENDING', 'APPROVED'];

/** Longest request, in calendar days (inclusive). */
export const LEAVE_MAX_CALENDAR_DAYS = 60;
export const LEAVE_REASON_MAX = 1000;
export const LEAVE_NOTE_MAX = 1000;
export const LEAVE_MIN_YEAR = 2000;
export const LEAVE_MAX_YEAR = 2100;

/** Error codes the clients tell apart. */
export const LEAVE_OVERLAP = 'LEAVE_OVERLAP';
export const LEAVE_NO_WORKING_DAYS = 'LEAVE_NO_WORKING_DAYS';
export const LEAVE_STATUS_CHANGED = 'LEAVE_STATUS_CHANGED';

const DAY_MS = 86_400_000;

/** "YYYY-MM-DD" keys from start to end inclusive (both "YYYY-MM-DD", start <= end). */
export function dateKeysBetween(startKey: string, endKey: string): string[] {
  const keys: string[] = [];
  const end = Date.parse(`${endKey}T00:00:00Z`);
  for (let t = Date.parse(`${startKey}T00:00:00Z`); t <= end; t += DAY_MS) {
    keys.push(new Date(t).toISOString().slice(0, 10));
  }
  return keys;
}

export function calendarDaysBetween(startKey: string, endKey: string): number {
  return Math.round((Date.parse(`${endKey}T00:00:00Z`) - Date.parse(`${startKey}T00:00:00Z`)) / DAY_MS) + 1;
}

export interface NonWorkingDay {
  date: string;
  kind: WeeklyOffKind | 'HOLIDAY';
  /** Holiday name, or "Sunday" / "Second Saturday". */
  label: string;
}

export interface LeaveDayCount {
  /** Working days counted (0.5 for a half day). */
  days: number;
  working_dates: string[];
  non_working: NonWorkingDay[];
}

/**
 * Working days of a leave range. `holidays` maps "YYYY-MM-DD" to the holiday name (active holidays in the range).
 * A weekly off that is also a holiday is reported once, as the weekly off.
 */
export function countLeaveDays(startKey: string, endKey: string, dayType: LeaveDayType, holidays: ReadonlyMap<string, string>): LeaveDayCount {
  const working: string[] = [];
  const nonWorking: NonWorkingDay[] = [];
  for (const key of dateKeysBetween(startKey, endKey)) {
    const off = weeklyOffKind(key);
    if (off) nonWorking.push({ date: key, kind: off, label: off === 'SUNDAY' ? 'Sunday' : 'Second Saturday' });
    else if (holidays.has(key)) nonWorking.push({ date: key, kind: 'HOLIDAY', label: holidays.get(key) || 'Holiday' });
    else working.push(key);
  }
  const days = dayType === 'HALF' ? (working.length > 0 ? 0.5 : 0) : working.length;
  return { days, working_dates: working, non_working: nonWorking };
}

/** Whether `actor` may move a request from `from` to `to` (EMPLOYEE = the request's own employee; MANAGER = a MANAGE_LEAVE user). */
export function canTransition(from: LeaveStatus, to: LeaveStatus, actor: LeaveActor): boolean {
  if (from === 'PENDING') {
    if (to === 'CANCELLED') return true;
    return actor === 'MANAGER' && (to === 'APPROVED' || to === 'REJECTED');
  }
  if (from === 'APPROVED') return actor === 'MANAGER' && to === 'CANCELLED';
  return false;
}

/** "DD-MM-YYYY" of a "YYYY-MM-DD" key (the PMS display format). */
export function displayLeaveDate(key: string): string {
  return `${key.slice(8, 10)}-${key.slice(5, 7)}-${key.slice(0, 4)}`;
}
