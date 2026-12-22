import { isClientRole } from './role-access.util';

/**
 * Employee Code: a permanent, user-level code `GS-YY-NNN` stored in users.employee_code (unique).
 *
 * - GS  company prefix;
 * - YY  last two digits of the user's joining year (users.joining_date);
 * - NNN sequential number within that joining year, at least three digits (001, 002, ... 999, 1000).
 *
 * Business rules (approved 2026-12-22):
 * - The code belongs to the user, not to a role: several staff roles still mean one code, and changing
 *   the primary role never changes it.
 * - CLIENT users do not get a code. A staff user who becomes CLIENT keeps the stored code, but it is
 *   hidden (not returned) while the user is CLIENT; it comes back if they become staff again.
 * - New codes take the highest serial stored for the year (soft-deleted users included) + 1, so a
 *   deleted user's number is not issued again. Each year starts at 001. A number freed by a
 *   joining-year change can be issued again (accepted limitation, see isSupportedJoiningYear below).
 * - A joining-year change keeps the serial and changes only YY. If that code belongs to someone else,
 *   the caller must get explicit confirmation for the suggested next serial; it is never changed silently.
 */

export const EMPLOYEE_CODE_PREFIX = 'GS';
export const EMPLOYEE_CODE_MAX_LENGTH = 20;
/** GS-YY-NNN with a serial of three or more digits. */
export const EMPLOYEE_CODE_PATTERN = /^GS-(\d{2})-(\d{3,})$/;
/** Error code of the 409 response when a joining-year change would produce a code someone else holds. */
export const EMPLOYEE_CODE_CONFLICT = 'EMPLOYEE_CODE_CONFLICT';

type RoleLike = { name?: string | null } | null | undefined;

export interface ParsedEmployeeCode {
  /** Two-digit year as written in the code, e.g. "26". */
  yy: string;
  /** The serial digits exactly as written, e.g. "003". */
  serialText: string;
  serial: number;
}

/** "26" for 2026. */
export const twoDigitYear = (year: number): string => String(year % 100).padStart(2, '0');

/** GS-26-003 for (2026, 3). Serials of 1000 and more keep all their digits. */
export function formatEmployeeCode(year: number, serial: number): string {
  if (!Number.isInteger(year) || !Number.isInteger(serial) || serial < 1) {
    throw new Error(`Invalid employee code parts: year ${year}, serial ${serial}`);
  }
  return `${EMPLOYEE_CODE_PREFIX}-${twoDigitYear(year)}-${String(serial).padStart(3, '0')}`;
}

/** The parts of a well-formed code; null for anything else. */
export function parseEmployeeCode(code: unknown): ParsedEmployeeCode | null {
  if (typeof code !== 'string') return null;
  const match = EMPLOYEE_CODE_PATTERN.exec(code.trim());
  if (!match) return null;
  return { yy: match[1], serialText: match[2], serial: Number(match[2]) };
}

/**
 * The calendar year of a joining date. users.joining_date is a DATE column: Prisma returns it as
 * midnight UTC, and the API accepts "YYYY-MM-DD", so the UTC year is the stored year.
 */
export function joiningYear(date: Date | string | null | undefined): number | null {
  if (date === null || date === undefined || date === '') return null;
  if (typeof date === 'string') {
    const m = /^(\d{4})-\d{2}-\d{2}/.exec(date.trim());
    if (m) return Number(m[1]);
  }
  const d = date instanceof Date ? date : new Date(date);
  return Number.isNaN(d.getTime()) ? null : d.getUTCFullYear();
}

/** The same code with another year: the serial digits are kept exactly (GS-26-003 → GS-25-003). */
export function withJoiningYear(code: string, year: number): string {
  const parsed = parseEmployeeCode(code);
  if (!parsed) throw new Error(`Not an employee code: ${code}`);
  return `${EMPLOYEE_CODE_PREFIX}-${twoDigitYear(year)}-${parsed.serialText}`;
}

/** True when the code's YY equals the joining year's last two digits. */
export const codeMatchesYear = (code: string, year: number): boolean => parseEmployeeCode(code)?.yy === twoDigitYear(year);

/** May hold a code: no CLIENT role among the given roles (a user without any role is not a CLIENT). */
export const isEmployeeCodeEligible = (roles: readonly RoleLike[]): boolean => !roles.some((role) => isClientRole(role));

/**
 * Staff = at least one role and no CLIENT role. Staff must have a joining date; a user without a role
 * does not need one until a staff role is assigned (a dated role-less user still gets a code).
 */
export const hasStaffRole = (roles: readonly RoleLike[]): boolean => roles.some(Boolean) && isEmployeeCodeEligible(roles);

/**
 * Supported joining years. YY alone cannot tell 1926 from 2026, so only 2000–2099 are accepted.
 * Limitation (accepted 2026-12-22): new serials are "highest stored serial for the year + 1". When a
 * joining-year change moves a user's code to another year, its old number is free again and may be
 * issued to the next user of that year. The unique index still prevents two users sharing a code.
 */
export const MIN_JOINING_YEAR = 2000;
export const MAX_JOINING_YEAR = 2099;
export const isSupportedJoiningYear = (year: number | null): year is number =>
  year !== null && year >= MIN_JOINING_YEAR && year <= MAX_JOINING_YEAR;

/**
 * The code to show for a user: null while the user is a CLIENT (primary role, or any assigned role),
 * otherwise the stored value. Works with users loaded with `role` and optionally `user_roles` / `roles`.
 */
export function visibleEmployeeCode(user: any): string | null {
  if (!user || !user.employee_code) return null;
  const assigned: RoleLike[] = [
    user.role,
    ...(Array.isArray(user.user_roles) ? user.user_roles.map((row: any) => row?.role) : []),
    ...(Array.isArray(user.roles) ? user.roles.filter((r: any) => r && typeof r === 'object') : []),
  ];
  return isEmployeeCodeEligible(assigned) ? user.employee_code : null;
}

/** A Prisma client or transaction client: only user.findMany / findFirst are used. */
type UserReader = {
  user: {
    findMany(args: any): Promise<Array<{ employee_code: string | null }>>;
    findFirst(args: any): Promise<{ id: number } | null>;
  };
};

/** Highest serial issued for the year, soft-deleted users included; 0 when none. */
export async function highestEmployeeSerial(db: UserReader, year: number): Promise<number> {
  const prefix = `${EMPLOYEE_CODE_PREFIX}-${twoDigitYear(year)}-`;
  const rows = await db.user.findMany({
    where: { employee_code: { startsWith: prefix } },
    select: { employee_code: true },
  });
  let highest = 0;
  for (const row of rows) {
    const parsed = parseEmployeeCode(row.employee_code);
    if (parsed && parsed.yy === twoDigitYear(year) && parsed.serial > highest) highest = parsed.serial;
  }
  return highest;
}

/** The next new code for the year: highest serial + 1 (never a reused number). */
export async function nextEmployeeCode(db: UserReader, year: number): Promise<string> {
  return formatEmployeeCode(year, (await highestEmployeeSerial(db, year)) + 1);
}

/** True when another user (soft-deleted included) holds the code. */
export async function employeeCodeTakenByOther(db: UserReader, code: string, userId?: number): Promise<boolean> {
  const holder = await db.user.findFirst({
    where: { employee_code: code, ...(userId !== undefined ? { NOT: { id: userId } } : {}) },
    select: { id: true },
  });
  return !!holder;
}

/** True for Prisma's unique-constraint error on users.employee_code (not on username/email). */
export function isEmployeeCodeUniqueError(error: any): boolean {
  if (error?.code !== 'P2002') return false;
  const target = error?.meta?.target;
  return JSON.stringify(target ?? '').includes('employee_code');
}
