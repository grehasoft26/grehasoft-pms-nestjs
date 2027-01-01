import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../core/prisma.service';
import { businessToday, parseDateOnly, toDateKey } from '../../core/utils/date-only.util';
import { USER_ROLES_INCLUDE, holdsClientRole } from '../../core/utils/role-access.util';
import {
  LEAVE_BLOCKING_STATUSES,
  LEAVE_DAY_TYPES,
  LEAVE_MAX_CALENDAR_DAYS,
  LEAVE_MAX_YEAR,
  LEAVE_MIN_YEAR,
  LEAVE_NOTE_MAX,
  LEAVE_NO_WORKING_DAYS,
  LEAVE_OVERLAP,
  LEAVE_REASON_MAX,
  LEAVE_STATUSES,
  LEAVE_STATUS_CHANGED,
  LeaveDayCount,
  LeaveActor,
  LeaveDayType,
  LeaveSource,
  LeaveStatus,
  calendarDaysBetween,
  canTransition,
  countLeaveDays,
  displayLeaveDate,
} from './leave-rules';

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const PERSON = { select: { id: true, name: true } } as const;
const EMPLOYEE = { select: { id: true, name: true, username: true, employee_code: true } } as const;
const LEAVE_INCLUDE = {
  user: EMPLOYEE,
  reviewed_by: PERSON,
  created_by: PERSON,
  history: { orderBy: [{ created_at: 'asc' as const }, { id: 'asc' as const }], include: { actor: PERSON } },
};

export const LEAVE_PAGE_SIZE_MAX = 100;

type Actor = { id?: number } | null | undefined;

interface LeaveInput {
  start: Date;
  end: Date;
  startKey: string;
  endKey: string;
  dayType: LeaveDayType;
  reason: string;
}

export interface LeaveHistoryView {
  id: number;
  from_status: LeaveStatus | null;
  to_status: LeaveStatus;
  actor: { id: number; name: string } | null;
  note: string | null;
  created_at: Date;
}

export interface LeaveView {
  id: number;
  employee: { id: number; name: string; username: string; employee_code: string | null } | null;
  start_date: string;
  end_date: string;
  day_type: LeaveDayType;
  days: number;
  reason: string;
  status: LeaveStatus;
  source: LeaveSource;
  review_note: string | null;
  reviewed_by: { id: number; name: string } | null;
  reviewed_at: Date | null;
  created_by: { id: number; name: string } | null;
  /** Note of the latest status change (the review note, or a cancellation note). */
  status_note: string | null;
  /** When the status last changed. */
  status_changed_at: Date;
  created_at: Date;
  updated_at: Date;
  history?: LeaveHistoryView[];
}

/**
 * Employee leave (Work Tracker > Leave).
 *
 * Employees (Desktop Tracker): apply for their own leave (PENDING), list their own requests and cancel their own
 * pending ones. The employee is always the signed-in user; no employee id is read from the request.
 * MANAGE_LEAVE (PMS): list and filter every request, approve, reject, cancel (pending or approved) and add approved
 * leave for an employee.
 *
 * Every status change goes through a conditional update (`WHERE status IN (...)`), so two reviewers cannot both
 * decide the same request, and is written to leave_request_history in the same transaction. Creation locks the
 * employee's users row (SELECT ... FOR UPDATE) so two overlapping requests cannot be saved at once.
 * Leave never reads or writes tracking data.
 */
@Injectable()
export class LeaveService {
  /** Current time; replaceable in tests. "Today" is its business date (Asia/Kolkata by default). */
  clock: () => Date = () => new Date();

  constructor(private readonly prisma: PrismaService) {}

  private todayKey(): string {
    return toDateKey(businessToday(this.clock()))!;
  }

  // ================================================================== employee (own requests only)

  /** GET /leave/me/requests: the signed-in employee's requests, newest first. */
  async listMine(user: Actor, query: { limit?: unknown } = {}) {
    const userId = this.requireActorId(user);
    const limit = this.parseLimit(query?.limit, 50, 200);
    const rows = await this.prisma.leaveRequest.findMany({
      where: { user_id: userId },
      include: LEAVE_INCLUDE,
      orderBy: [{ start_date: 'desc' }, { id: 'desc' }],
      take: limit,
    });
    const requests = rows.map((row) => this.toView(row, false));
    return {
      today: this.todayKey(),
      requests,
      summary: {
        pending: requests.filter((r) => r.status === 'PENDING').length,
        approved: requests.filter((r) => r.status === 'APPROVED').length,
      },
    };
  }

  /** POST /leave/me/requests/preview: validates like a submission and returns the day count; saves nothing. */
  async previewMine(user: Actor, body: unknown) {
    const userId = this.requireActorId(user);
    const input = this.parseInput(body, true);
    const count = await this.countDays(input);
    await this.assertWithinEmployment(userId, input.startKey);
    const overlap = await this.findOverlap(this.prisma, userId, input);
    return {
      start_date: input.startKey,
      end_date: input.endKey,
      day_type: input.dayType,
      days: count.days,
      calendar_days: calendarDaysBetween(input.startKey, input.endKey),
      working_dates: count.working_dates,
      non_working: count.non_working,
      overlap: overlap ? this.overlapInfo(overlap) : null,
    };
  }

  /** POST /leave/me/requests { start_date, end_date, day_type, reason }: a PENDING request for the signed-in employee. */
  async createMine(user: Actor, body: unknown): Promise<LeaveView> {
    const userId = this.requireActorId(user);
    const input = this.parseInput(body, true);
    return this.createRequest(userId, input, 'DESKTOP_TRACKER', userId, null);
  }

  /** POST /leave/me/requests/:id/cancel { note? }: the employee cancels their own PENDING request. */
  async cancelMine(user: Actor, id: number, body: unknown): Promise<LeaveView> {
    const userId = this.requireActorId(user);
    const existing = await this.prisma.leaveRequest.findFirst({ where: { id, user_id: userId }, select: { id: true, status: true } });
    // Another employee's request is "not found": its existence is not revealed
    if (!existing) throw new NotFoundException('Leave request not found.');
    const note = this.optionalText(this.field(body, 'note'), 'Note', LEAVE_NOTE_MAX);
    return this.transition(existing.id, 'CANCELLED', 'EMPLOYEE', userId, note ?? null, false);
  }

  // ================================================================== MANAGE_LEAVE

  /** GET /leave/requests?status=&user_id=&from=&to=&page=&page_size= : every employee's requests (overlapping the dates). */
  async list(query: Record<string, unknown> = {}) {
    const where: any = {};
    const status = this.optionalStatus(query.status);
    if (status) where.status = status;
    const userId = this.optionalId(query.user_id, 'user_id');
    if (userId) where.user_id = userId;
    const from = this.optionalDateParam(query.from, 'from');
    const to = this.optionalDateParam(query.to, 'to');
    if (from && to && from.getTime() > to.getTime()) throw new BadRequestException('from must be on or before to.');
    // Requests overlapping [from, to]
    if (to) where.start_date = { lte: to };
    if (from) where.end_date = { gte: from };

    const pageSize = this.parseLimit(query.page_size, 25, LEAVE_PAGE_SIZE_MAX);
    const page = this.parseLimit(query.page, 1, 100_000);
    const [total, rows] = await Promise.all([
      this.prisma.leaveRequest.count({ where }),
      this.prisma.leaveRequest.findMany({
        where,
        include: LEAVE_INCLUDE,
        // Latest leave dates first (filter status=PENDING for the review queue)
        orderBy: [{ start_date: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);
    return { page, page_size: pageSize, total, requests: rows.map((row) => this.toView(row, false)) };
  }

  /** GET /leave/requests/:id : one request with its full history. */
  async findOne(id: number): Promise<LeaveView> {
    const row = await this.prisma.leaveRequest.findFirst({ where: { id }, include: LEAVE_INCLUDE });
    if (!row) throw new NotFoundException('Leave request not found.');
    return this.toView(row, true);
  }

  /** GET /leave/summary : the cards of the admin page. */
  async summary() {
    const todayKey = this.todayKey();
    const today = this.dateFromKey(todayKey);
    const in30 = this.dateFromKey(this.addDays(todayKey, 30));
    const monthStart = this.dateFromKey(`${todayKey.slice(0, 7)}-01`);
    const monthEnd = this.dateFromKey(this.lastDayOfMonth(todayKey));
    const [pending, onLeaveToday, next30, thisMonth] = await Promise.all([
      this.prisma.leaveRequest.count({ where: { status: 'PENDING' } }),
      this.prisma.leaveRequest.findMany({
        where: { status: 'APPROVED', start_date: { lte: today }, end_date: { gte: today } },
        select: { user_id: true },
      }),
      this.prisma.leaveRequest.count({ where: { status: 'APPROVED', start_date: { lte: in30 }, end_date: { gt: today } } }),
      this.prisma.leaveRequest.findMany({
        where: { status: 'APPROVED', start_date: { lte: monthEnd }, end_date: { gte: monthStart } },
        select: { days: true },
      }),
    ]);
    return {
      today: todayKey,
      pending,
      on_leave_today: new Set(onLeaveToday.map((r) => r.user_id)).size,
      upcoming_30_days: next30,
      approved_days_this_month: thisMonth.reduce((sum, r) => sum + Number(r.days), 0),
    };
  }

  /** GET /leave/employees : active staff (no client-portal users) for the filter and Add leave. */
  async employees() {
    const users = await this.prisma.user.findMany({
      where: { deleted_at: null, is_active: true, status: 'active' },
      select: { id: true, name: true, username: true, employee_code: true, joining_date: true, role: true, ...USER_ROLES_INCLUDE },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    return users
      .filter((u: any) => !holdsClientRole(u))
      .map((u: any) => ({ id: u.id, name: u.name, username: u.username, employee_code: u.employee_code ?? null, joining_date: toDateKey(u.joining_date) }));
  }

  /** POST /leave/requests { user_id, start_date, end_date, day_type, reason, note? }: approved leave added by an admin. */
  async createForEmployee(admin: Actor, body: unknown): Promise<LeaveView> {
    const adminId = this.requireActorId(admin);
    const userId = this.optionalId(this.field(body, 'user_id'), 'user_id');
    if (!userId) throw new BadRequestException('Select the employee.');
    const target: any = await this.prisma.user.findFirst({
      where: { id: userId },
      select: { id: true, deleted_at: true, is_active: true, status: true, role: true, ...USER_ROLES_INCLUDE },
    });
    if (!target || target.deleted_at || target.is_active === false || target.status !== 'active' || holdsClientRole(target)) {
      throw new BadRequestException('Leave can be added only for an active staff member.');
    }
    const input = this.parseInput(body, false);
    const note = this.optionalText(this.field(body, 'note'), 'Note', LEAVE_NOTE_MAX);
    return this.createRequest(userId, input, 'PMS', adminId, note ?? null);
  }

  async approve(admin: Actor, id: number, body: unknown) {
    return this.decide(admin, id, 'APPROVED', body);
  }

  async reject(admin: Actor, id: number, body: unknown) {
    return this.decide(admin, id, 'REJECTED', body);
  }

  async cancelAsAdmin(admin: Actor, id: number, body: unknown) {
    return this.decide(admin, id, 'CANCELLED', body);
  }

  // ================================================================== core

  private async decide(admin: Actor, id: number, to: LeaveStatus, body: unknown): Promise<LeaveView> {
    const adminId = this.requireActorId(admin);
    const exists = await this.prisma.leaveRequest.findFirst({ where: { id }, select: { id: true } });
    if (!exists) throw new NotFoundException('Leave request not found.');
    const note = this.optionalText(this.field(body, 'note'), 'Note', LEAVE_NOTE_MAX);
    return this.transition(id, to, 'MANAGER', adminId, note ?? null, to !== 'CANCELLED');
  }

  /** Conditional status change + history entry, in one transaction. 409 LEAVE_STATUS_CHANGED when not allowed now. */
  private async transition(id: number, to: LeaveStatus, actor: LeaveActor, actorId: number, note: string | null, isReview: boolean): Promise<LeaveView> {
    const allowedFrom = LEAVE_STATUSES.filter((from) => canTransition(from, to, actor));
    await this.prisma.$transaction(async (tx: any) => {
      const current = await tx.leaveRequest.findFirst({ where: { id }, select: { status: true } });
      if (!current) throw new NotFoundException('Leave request not found.');
      const data: any = { status: to };
      if (isReview) Object.assign(data, { review_note: note, reviewed_by_id: actorId, reviewed_at: this.clock() });
      const updated = await tx.leaveRequest.updateMany({ where: { id, status: { in: allowedFrom } }, data });
      if (updated.count !== 1) throw this.statusConflict(current.status, to);
      await tx.leaveRequestHistory.create({
        data: { leave_request_id: id, from_status: current.status, to_status: to, actor_id: actorId, note },
      });
    });
    return this.findOne(id);
  }

  private async createRequest(userId: number, input: LeaveInput, source: LeaveSource, actorId: number, note: string | null): Promise<LeaveView> {
    const count = await this.countDays(input);
    await this.assertWithinEmployment(userId, input.startKey);
    const status: LeaveStatus = source === 'PMS' ? 'APPROVED' : 'PENDING';

    const id = await this.prisma.$transaction(async (tx: any) => {
      // Serializes this employee's submissions: the overlap check below cannot race another request
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`;
      const overlap = await this.findOverlap(tx, userId, input);
      if (overlap) throw this.overlapError(overlap);
      const created = await tx.leaveRequest.create({
        data: {
          user_id: userId,
          start_date: input.start,
          end_date: input.end,
          day_type: input.dayType,
          days: count.days,
          reason: input.reason,
          status,
          source,
          created_by_id: actorId,
          ...(source === 'PMS' ? { review_note: note, reviewed_by_id: actorId, reviewed_at: this.clock() } : {}),
        },
        select: { id: true },
      });
      await tx.leaveRequestHistory.create({
        data: { leave_request_id: created.id, from_status: null, to_status: status, actor_id: actorId, note: source === 'PMS' ? note : null },
      });
      return created.id;
    });
    return this.findOne(id);
  }

  private async countDays(input: LeaveInput): Promise<LeaveDayCount> {
    const holidays = await this.prisma.holiday.findMany({
      where: { deleted_at: null, holiday_date: { gte: input.start, lte: input.end } },
      select: { holiday_date: true, name: true },
    });
    const map = new Map<string, string>(holidays.map((h) => [toDateKey(h.holiday_date)!, h.name]));
    const count = countLeaveDays(input.startKey, input.endKey, input.dayType, map);
    if (count.days <= 0) {
      throw new BadRequestException({
        statusCode: 400,
        error: 'Bad Request',
        code: LEAVE_NO_WORKING_DAYS,
        non_working: count.non_working,
        message:
          input.dayType === 'HALF'
            ? `${displayLeaveDate(input.startKey)} is not a working day (${count.non_working[0]?.label ?? 'weekly off'}). No leave is needed.`
            : 'The selected dates have no working days (only Sundays, second Saturdays or holidays). No leave is needed.',
      });
    }
    return count;
  }

  /** Leave cannot start before the employee's joining date (when it is recorded). */
  private async assertWithinEmployment(userId: number, startKey: string) {
    const user = await this.prisma.user.findFirst({ where: { id: userId }, select: { joining_date: true } });
    const joinKey = toDateKey(user?.joining_date ?? null);
    if (joinKey && startKey < joinKey) {
      throw new BadRequestException(`Leave cannot start before the joining date (${displayLeaveDate(joinKey)}).`);
    }
  }

  private findOverlap(client: any, userId: number, input: LeaveInput) {
    return client.leaveRequest.findFirst({
      where: {
        user_id: userId,
        status: { in: [...LEAVE_BLOCKING_STATUSES] },
        start_date: { lte: input.end },
        end_date: { gte: input.start },
      },
      select: { id: true, start_date: true, end_date: true, status: true },
      orderBy: { start_date: 'asc' },
    });
  }

  private overlapInfo(row: { id: number; start_date: Date; end_date: Date; status: string }) {
    return { id: row.id, start_date: toDateKey(row.start_date)!, end_date: toDateKey(row.end_date)!, status: row.status as LeaveStatus };
  }

  private overlapError(row: { id: number; start_date: Date; end_date: Date; status: string }) {
    const info = this.overlapInfo(row);
    const range = info.start_date === info.end_date ? displayLeaveDate(info.start_date) : `${displayLeaveDate(info.start_date)} to ${displayLeaveDate(info.end_date)}`;
    return new ConflictException({
      statusCode: 409,
      error: 'Conflict',
      code: LEAVE_OVERLAP,
      overlap: info,
      message: `These dates overlap a ${info.status.toLowerCase()} leave request (${range}).`,
    });
  }

  private statusConflict(current: string, to: LeaveStatus) {
    const verb = to === 'APPROVED' ? 'approved' : to === 'REJECTED' ? 'rejected' : 'cancelled';
    return new ConflictException({
      statusCode: 409,
      error: 'Conflict',
      code: LEAVE_STATUS_CHANGED,
      status: current,
      message: `This request is ${current.toLowerCase()} and can no longer be ${verb}.`,
    });
  }

  // ================================================================== parsing

  private parseInput(body: unknown, employee: boolean): LeaveInput {
    const start = this.requireDate(this.field(body, 'start_date'), 'From date');
    const end = this.requireDate(this.field(body, 'end_date'), 'To date');
    const startKey = toDateKey(start)!;
    const endKey = toDateKey(end)!;
    if (endKey < startKey) throw new BadRequestException('To date must be on or after the From date.');
    const calendarDays = calendarDaysBetween(startKey, endKey);
    if (calendarDays > LEAVE_MAX_CALENDAR_DAYS) {
      throw new BadRequestException(`A leave request can cover at most ${LEAVE_MAX_CALENDAR_DAYS} days.`);
    }
    if (employee && startKey < this.todayKey()) {
      throw new BadRequestException('Leave can be requested for today or a later date only.');
    }
    const rawType = this.field(body, 'day_type');
    const dayType = (rawType === undefined || rawType === null || rawType === '' ? 'FULL' : String(rawType).toUpperCase()) as LeaveDayType;
    if (!LEAVE_DAY_TYPES.includes(dayType)) throw new BadRequestException('Day type must be FULL or HALF.');
    if (dayType === 'HALF' && startKey !== endKey) {
      throw new BadRequestException('A half day must be a single date (From and To the same).');
    }
    // Reason is optional: missing, null or blank is stored as '' (the column stays NOT NULL); when given, at most 1000 characters
    const reasonRaw = this.field(body, 'reason');
    if (reasonRaw !== undefined && reasonRaw !== null && typeof reasonRaw !== 'string') {
      throw new BadRequestException('Reason must be text.');
    }
    const reason = typeof reasonRaw === 'string' ? reasonRaw.trim() : '';
    if (reason.length > LEAVE_REASON_MAX) throw new BadRequestException(`Reason must be at most ${LEAVE_REASON_MAX} characters.`);
    return { start, end, startKey, endKey, dayType, reason };
  }

  private requireDate(value: unknown, label: string): Date {
    if (value === undefined || value === null || value === '') throw new BadRequestException(`${label} is required.`);
    if (typeof value !== 'string' || !DATE_ONLY.test(value.trim())) throw new BadRequestException(`${label} must be a valid date (YYYY-MM-DD).`);
    const date = parseDateOnly(value.trim(), label) as Date;
    const year = date.getUTCFullYear();
    if (year < LEAVE_MIN_YEAR || year > LEAVE_MAX_YEAR) throw new BadRequestException(`${label} must be between ${LEAVE_MIN_YEAR} and ${LEAVE_MAX_YEAR}.`);
    return date;
  }

  private optionalDateParam(value: unknown, label: string): Date | null {
    if (value === undefined || value === null || value === '') return null;
    return this.requireDate(value, label);
  }

  private optionalStatus(value: unknown): LeaveStatus | null {
    if (value === undefined || value === null || value === '' || value === 'ALL') return null;
    const status = String(value).toUpperCase() as LeaveStatus;
    if (!LEAVE_STATUSES.includes(status)) throw new BadRequestException('Status must be PENDING, APPROVED, REJECTED or CANCELLED.');
    return status;
  }

  private optionalId(value: unknown, label: string): number | null {
    if (value === undefined || value === null || value === '') return null;
    const text = String(value).trim();
    const id = /^\d{1,9}$/.test(text) ? Number(text) : NaN;
    if (!Number.isInteger(id) || id <= 0) throw new BadRequestException(`${label} must be a positive whole number.`);
    return id;
  }

  private optionalText(value: unknown, label: string, max: number): string | null | undefined {
    if (value === undefined) return undefined;
    if (value === null) return null;
    if (typeof value !== 'string') throw new BadRequestException(`${label} must be text.`);
    const text = value.trim();
    if (!text) return null;
    if (text.length > max) throw new BadRequestException(`${label} must be at most ${max} characters.`);
    return text;
  }

  private parseLimit(value: unknown, fallback: number, max: number): number {
    if (value === undefined || value === null || value === '') return fallback;
    const n = /^\d{1,6}$/.test(String(value).trim()) ? Number(String(value).trim()) : NaN;
    if (!Number.isInteger(n) || n < 1) throw new BadRequestException('Paging values must be positive whole numbers.');
    return Math.min(n, max);
  }

  private field(body: unknown, key: string): unknown {
    return body && typeof body === 'object' ? (body as Record<string, unknown>)[key] : undefined;
  }

  private requireActorId(user: Actor): number {
    if (typeof user?.id === 'number' && Number.isInteger(user.id) && user.id > 0) return user.id;
    throw new BadRequestException('Signed-in user not recognised.');
  }

  private dateFromKey(key: string): Date {
    return new Date(`${key}T00:00:00.000Z`);
  }

  private addDays(key: string, days: number): string {
    return new Date(Date.parse(`${key}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
  }

  private lastDayOfMonth(key: string): string {
    const y = Number(key.slice(0, 4));
    const m = Number(key.slice(5, 7));
    return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  }

  private toView(row: any, withHistory: boolean): LeaveView {
    const history: LeaveHistoryView[] = (row.history ?? []).map((h: any) => ({
      id: h.id,
      from_status: h.from_status ?? null,
      to_status: h.to_status,
      actor: h.actor ? { id: h.actor.id, name: h.actor.name } : null,
      note: h.note ?? null,
      created_at: h.created_at,
    }));
    const last = history[history.length - 1];
    const view: LeaveView = {
      id: row.id,
      employee: row.user
        ? { id: row.user.id, name: row.user.name, username: row.user.username, employee_code: row.user.employee_code ?? null }
        : null,
      start_date: toDateKey(row.start_date)!,
      end_date: toDateKey(row.end_date)!,
      day_type: row.day_type,
      days: Number(row.days),
      reason: row.reason,
      status: row.status,
      source: row.source,
      review_note: row.review_note ?? null,
      reviewed_by: row.reviewed_by ? { id: row.reviewed_by.id, name: row.reviewed_by.name } : null,
      reviewed_at: row.reviewed_at ?? null,
      created_by: row.created_by ? { id: row.created_by.id, name: row.created_by.name } : null,
      status_note: last?.note ?? null,
      status_changed_at: last?.created_at ?? row.updated_at,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
    if (withHistory) view.history = history;
    return view;
  }
}
