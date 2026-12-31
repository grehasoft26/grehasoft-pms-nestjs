import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../core/prisma.service';
import { businessToday, parseDateOnly, toDateKey } from '../../core/utils/date-only.util';
import {
  WeeklyOffKind,
  deductsWorkingDay,
  displayDate,
  weekdayName,
  weeklyOffKind,
  weeklyOffLabel,
} from './holiday-calendar.util';

/** Error codes the frontend can tell apart (both are HTTP 409). */
export const HOLIDAY_DATE_EXISTS = 'HOLIDAY_DATE_EXISTS';
export const WEEKLY_OFF_CONFIRMATION_REQUIRED = 'WEEKLY_OFF_CONFIRMATION_REQUIRED';

export const HOLIDAY_MIN_YEAR = 2000;
export const HOLIDAY_MAX_YEAR = 2100;
export const HOLIDAY_NAME_MAX = 150;
export const HOLIDAY_DESCRIPTION_MAX = 2000;
/** Longest span GET /holidays/range accepts, in days (inclusive): a full leap year. */
export const HOLIDAY_RANGE_MAX_DAYS = 366;

/** Exactly "YYYY-MM-DD" (no time part). */
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

const PERSON_SELECT = { select: { id: true, name: true } } as const;
const HOLIDAY_INCLUDE = { created_by: PERSON_SELECT, updated_by: PERSON_SELECT } as const;

export interface HolidayView {
  id: number;
  date: string;
  name: string;
  description: string | null;
  weekday: string;
  weekly_off: WeeklyOffKind | null;
  /** False for a holiday on a weekly off (Sunday / second Saturday): that day is already non-working. */
  deducts_working_day: boolean;
  is_today: boolean;
  /** Before today (business calendar). Today's holiday counts as upcoming. */
  is_past: boolean;
  created_by: { id: number; name: string } | null;
  updated_by: { id: number; name: string } | null;
  created_at: Date;
  updated_at: Date;
}

/**
 * Holidays Management (Work Tracker > Holidays).
 *
 * - Every holiday applies to every employee (no per-user or per-department link).
 * - One ACTIVE holiday per date: `active_date` mirrors `holiday_date` while active and is NULL once soft-deleted;
 *   its unique index enforces this in the database, so a soft-deleted date can be used again.
 * - A holiday on a weekly off (every Sunday, the second Saturday) needs `confirm_weekly_off: true`; without it the
 *   request is refused with 409 WEEKLY_OFF_CONFIRMATION_REQUIRED so the UI can ask first.
 * - Deleting is a soft delete (deleted_at), keeping the record and who changed it last.
 *
 * Reads are for every staff user and writes need MANAGE_HOLIDAYS (HolidaysController). This service does not touch
 * tracking or attendance data; `getHolidaysInRange` exposes the holiday calendar for a future report.
 */
@Injectable()
export class HolidaysService {
  /** Current time; replaceable in tests. "Today" is the business date of it (Asia/Kolkata by default). */
  clock: () => Date = () => new Date();

  constructor(private readonly prisma: PrismaService) {}

  private today(): Date {
    return businessToday(this.clock());
  }

  /** GET /holidays?year=: the year's active holidays (date order) with upcoming / past counts and the next holiday. */
  async listYear(query: { year?: unknown } = {}) {
    const today = this.today();
    const todayKey = toDateKey(today)!;
    const year = this.parseYear(query?.year, today.getUTCFullYear());

    const [rows, next] = await Promise.all([
      this.prisma.holiday.findMany({
        where: {
          deleted_at: null,
          holiday_date: { gte: new Date(Date.UTC(year, 0, 1)), lte: new Date(Date.UTC(year, 11, 31)) },
        },
        include: HOLIDAY_INCLUDE,
        orderBy: [{ holiday_date: 'asc' }, { id: 'asc' }],
      }),
      this.prisma.holiday.findFirst({
        where: { deleted_at: null, holiday_date: { gte: today } },
        include: HOLIDAY_INCLUDE,
        orderBy: [{ holiday_date: 'asc' }, { id: 'asc' }],
      }),
    ]);

    const holidays = rows.map((row) => this.toView(row, todayKey));
    const past = holidays.filter((h) => h.is_past).length;
    return {
      year,
      today: todayKey,
      previous_year: year > HOLIDAY_MIN_YEAR ? year - 1 : null,
      next_year: year < HOLIDAY_MAX_YEAR ? year + 1 : null,
      holidays,
      summary: {
        total: holidays.length,
        upcoming: holidays.length - past,
        past,
        /** The next holiday from today, in any year (not only the year shown). */
        next_holiday: next ? this.toView(next, todayKey) : null,
      },
    };
  }

  /**
   * GET /holidays/range?from=&to=: active holidays between two dates (inclusive, at most HOLIDAY_RANGE_MAX_DAYS days),
   * for reports. `deducts_working_day` tells a report whether the holiday removes a working day (false on a weekly
   * off, so the day is not counted twice).
   */
  async listRange(query: { from?: unknown; to?: unknown } = {}) {
    const { from, to } = this.parseRange(query?.from, query?.to);
    const holidays = await this.getHolidaysInRange(from, to);
    return { from: toDateKey(from), to: toDateKey(to), holidays };
  }

  /** The holiday calendar between two date-only values (inclusive), for other modules (future attendance report). */
  async getHolidaysInRange(from: Date, to: Date) {
    const rows = await this.prisma.holiday.findMany({
      where: { deleted_at: null, holiday_date: { gte: from, lte: to } },
      orderBy: [{ holiday_date: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => {
      const date = toDateKey(row.holiday_date)!;
      return {
        id: row.id,
        date,
        name: row.name,
        weekday: weekdayName(date),
        weekly_off: weeklyOffKind(date),
        deducts_working_day: deductsWorkingDay(date),
      };
    });
  }

  /** GET /holidays/:id: one active holiday (a soft-deleted one is not found). */
  async findOne(id: number): Promise<HolidayView> {
    const row = await this.findActiveOrThrow(id);
    return this.toView(row, toDateKey(this.today())!);
  }

  /** POST /holidays { date, name, description?, confirm_weekly_off? } */
  async create(body: any, user: { id?: number } | null | undefined): Promise<HolidayView> {
    const input = body && typeof body === 'object' ? body : {};
    const date = this.requireDate(input.date);
    const name = this.requireName(input.name);
    const description = this.optionalDescription(input.description);
    const dateKey = toDateKey(date)!;

    await this.assertDateFree(dateKey, null);
    this.assertWeeklyOffConfirmed(dateKey, input.confirm_weekly_off);

    const actorId = this.actorId(user);
    try {
      const row = await this.prisma.holiday.create({
        data: {
          holiday_date: date,
          active_date: date,
          name,
          description: description ?? null,
          created_by_id: actorId,
          updated_by_id: actorId,
        },
        include: HOLIDAY_INCLUDE,
      });
      return this.toView(row, toDateKey(this.today())!);
    } catch (err) {
      throw this.duplicateOr(err, dateKey);
    }
  }

  /** PATCH /holidays/:id with any of { date, name, description, confirm_weekly_off } */
  async update(id: number, body: any, user: { id?: number } | null | undefined): Promise<HolidayView> {
    const existing = await this.findActiveOrThrow(id);
    const input = body && typeof body === 'object' ? body : {};
    const data: Record<string, unknown> = {};

    if (input.name !== undefined) data.name = this.requireName(input.name);
    if (input.description !== undefined) data.description = this.optionalDescription(input.description) ?? null;

    let dateKey = toDateKey(existing.holiday_date)!;
    if (input.date !== undefined) {
      const date = this.requireDate(input.date);
      const newKey = toDateKey(date)!;
      if (newKey !== dateKey) {
        await this.assertDateFree(newKey, existing.id);
        // Only a change of date asks again: editing the name of an existing weekly-off holiday does not.
        this.assertWeeklyOffConfirmed(newKey, input.confirm_weekly_off);
        data.holiday_date = date;
        data.active_date = date;
        dateKey = newKey;
      }
    }

    if (Object.keys(data).length === 0) {
      throw new BadRequestException('Provide a holiday date, name or description to update.');
    }
    data.updated_by_id = this.actorId(user);

    try {
      const row = await this.prisma.holiday.update({ where: { id: existing.id }, data, include: HOLIDAY_INCLUDE });
      return this.toView(row, toDateKey(this.today())!);
    } catch (err) {
      throw this.duplicateOr(err, dateKey);
    }
  }

  /** DELETE /holidays/:id: soft delete. The date becomes free for a new holiday; the record stays. */
  async remove(id: number, user: { id?: number } | null | undefined): Promise<void> {
    const existing = await this.findActiveOrThrow(id);
    await this.prisma.holiday.update({
      where: { id: existing.id },
      data: { deleted_at: new Date(), active_date: null, updated_by_id: this.actorId(user) },
    });
  }

  // ------------------------------------------------------------------ helpers

  private async findActiveOrThrow(id: number) {
    const row = await this.prisma.holiday.findFirst({ where: { id, deleted_at: null }, include: HOLIDAY_INCLUDE });
    if (!row) throw new NotFoundException('Holiday not found.');
    return row;
  }

  /** 409 HOLIDAY_DATE_EXISTS when another active holiday already uses the date. */
  private async assertDateFree(dateKey: string, exceptId: number | null) {
    const clash = await this.prisma.holiday.findFirst({
      where: { active_date: new Date(`${dateKey}T00:00:00.000Z`), deleted_at: null, ...(exceptId ? { NOT: { id: exceptId } } : {}) },
      select: { id: true, name: true },
    });
    if (clash) throw this.duplicateError(dateKey, clash.name);
  }

  /** 409 WEEKLY_OFF_CONFIRMATION_REQUIRED for a weekly-off date unless the client confirmed (confirm_weekly_off: true). */
  private assertWeeklyOffConfirmed(dateKey: string, confirmed: unknown) {
    const kind = weeklyOffKind(dateKey);
    if (!kind || confirmed === true) return;
    throw new ConflictException({
      statusCode: 409,
      error: 'Conflict',
      code: WEEKLY_OFF_CONFIRMATION_REQUIRED,
      weekly_off: kind,
      date: dateKey,
      message:
        `${displayDate(dateKey)} is ${weeklyOffLabel(kind)}, already a weekly off. Confirm to add the holiday anyway; ` +
        'it will not be counted as an extra non-working day.',
    });
  }

  private duplicateError(dateKey: string, name?: string | null) {
    return new ConflictException({
      statusCode: 409,
      error: 'Conflict',
      code: HOLIDAY_DATE_EXISTS,
      date: dateKey,
      message: `A holiday already exists on ${displayDate(dateKey)}${name ? ` (${name})` : ''}.`,
    });
  }

  /** The unique index on active_date (a concurrent request took the date) becomes the same 409 as the pre-check. */
  private duplicateOr(err: unknown, dateKey: string) {
    if ((err as { code?: string } | null)?.code === 'P2002') return this.duplicateError(dateKey);
    return err;
  }

  private requireDate(value: unknown): Date {
    if (value === undefined || value === null || value === '') throw new BadRequestException('Holiday date is required.');
    if (typeof value !== 'string' || !DATE_ONLY.test(value.trim())) {
      throw new BadRequestException('Holiday date must be a valid date (YYYY-MM-DD).');
    }
    const date = parseDateOnly(value.trim(), 'Holiday date') as Date;
    const year = date.getUTCFullYear();
    if (year < HOLIDAY_MIN_YEAR || year > HOLIDAY_MAX_YEAR) {
      throw new BadRequestException(`Holiday date must be between ${HOLIDAY_MIN_YEAR} and ${HOLIDAY_MAX_YEAR}.`);
    }
    return date;
  }

  private requireName(value: unknown): string {
    if (typeof value !== 'string' || !value.trim()) throw new BadRequestException('Holiday name is required.');
    const name = value.trim();
    if (name.length > HOLIDAY_NAME_MAX) {
      throw new BadRequestException(`Holiday name must be at most ${HOLIDAY_NAME_MAX} characters.`);
    }
    return name;
  }

  /** undefined -> not provided; null / blank -> null; otherwise the trimmed text. */
  private optionalDescription(value: unknown): string | null | undefined {
    if (value === undefined) return undefined;
    if (value === null) return null;
    if (typeof value !== 'string') throw new BadRequestException('Description must be text.');
    const text = value.trim();
    if (!text) return null;
    if (text.length > HOLIDAY_DESCRIPTION_MAX) {
      throw new BadRequestException(`Description must be at most ${HOLIDAY_DESCRIPTION_MAX} characters.`);
    }
    return text;
  }

  private parseYear(value: unknown, fallback: number): number {
    if (value === undefined || value === null || value === '') return fallback;
    const text = String(value).trim();
    const year = /^\d{4}$/.test(text) ? Number(text) : NaN;
    if (!Number.isInteger(year) || year < HOLIDAY_MIN_YEAR || year > HOLIDAY_MAX_YEAR) {
      throw new BadRequestException(`Year must be a whole number between ${HOLIDAY_MIN_YEAR} and ${HOLIDAY_MAX_YEAR}.`);
    }
    return year;
  }

  private parseRange(fromValue: unknown, toValue: unknown): { from: Date; to: Date } {
    if (fromValue === undefined || fromValue === '' || toValue === undefined || toValue === '') {
      throw new BadRequestException('Provide both from and to dates (YYYY-MM-DD).');
    }
    if (typeof fromValue !== 'string' || typeof toValue !== 'string' || !DATE_ONLY.test(fromValue) || !DATE_ONLY.test(toValue)) {
      throw new BadRequestException('from and to must be dates (YYYY-MM-DD).');
    }
    const from = parseDateOnly(fromValue, 'from') as Date;
    const to = parseDateOnly(toValue, 'to') as Date;
    if (from.getTime() > to.getTime()) throw new BadRequestException('from must be on or before to.');
    const days = Math.round((to.getTime() - from.getTime()) / 86_400_000) + 1;
    if (days > HOLIDAY_RANGE_MAX_DAYS) {
      throw new BadRequestException(`The range can cover at most ${HOLIDAY_RANGE_MAX_DAYS} days.`);
    }
    return { from, to };
  }

  private actorId(user: { id?: number } | null | undefined): number | null {
    return typeof user?.id === 'number' && Number.isInteger(user.id) ? user.id : null;
  }

  private toView(row: any, todayKey: string): HolidayView {
    const date = toDateKey(row.holiday_date)!;
    return {
      id: row.id,
      date,
      name: row.name,
      description: row.description ?? null,
      weekday: weekdayName(date),
      weekly_off: weeklyOffKind(date),
      deducts_working_day: deductsWorkingDay(date),
      is_today: date === todayKey,
      is_past: date < todayKey,
      created_by: row.created_by ? { id: row.created_by.id, name: row.created_by.name } : null,
      updated_by: row.updated_by ? { id: row.updated_by.id, name: row.updated_by.name } : null,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }
}
