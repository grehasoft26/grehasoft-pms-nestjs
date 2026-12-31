import { Test } from '@nestjs/testing';
import { CanActivate, ExecutionContext, INestApplication, UnauthorizedException } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import * as request from 'supertest';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';
import { attachActiveRoles } from '../../core/utils/role-access.util';
import { HOLIDAY_MANAGE_PERMISSION, KNOWN_PERMISSIONS, PERMISSION_DEFINITIONS } from '../../core/utils/permission-catalog';
import { HOLIDAYS_CLIENT_PORTAL_MESSAGE, HolidaysController } from './holidays.controller';
import { HOLIDAY_DATE_EXISTS, HolidaysService, WEEKLY_OFF_CONFIRMATION_REQUIRED } from './holidays.service';

/**
 * Holidays Management over HTTP with the real controller, the real PermissionsGuard and the real HolidaysService on
 * an in-memory Prisma fake that enforces the unique `active_date` index (one active holiday per date).
 * - Reads: every signed-in staff user (no permission needed); client-portal users are refused.
 * - Writes: MANAGE_HOLIDAYS from any active role (multi-role union); super admins bypass. Role names mean nothing.
 */
const role = (id: number, name: string, permissions: string[]) => ({ id, name, permissions, deleted_at: null });
const user = (id: number, primary: any, secondary: any[] = [], extra: object = {}) =>
  attachActiveRoles({
    id,
    name: `User ${id}`,
    username: `u${id}`,
    role: primary,
    role_id: primary?.id,
    user_roles: [primary, ...secondary].map((r) => ({ role: r })),
    is_superuser: false,
    ...extra,
  });

const USERS: Record<string, any> = {
  super: user(1, role(1, 'SUPER_ADMIN', [])),
  manager: user(2, role(102, 'CUSTOM_HOLIDAYS', [HOLIDAY_MANAGE_PERMISSION])),
  // Holds MANAGE_HOLIDAYS only through a secondary role
  secondary: user(3, role(103, 'CUSTOM_A', ['VIEW_DASHBOARD']), [role(203, 'CUSTOM_B', [HOLIDAY_MANAGE_PERMISSION])]),
  staff: user(4, role(104, 'DEVELOPER', ['VIEW_DASHBOARD'])),
  // A role NAMED like an admin but without MANAGE_HOLIDAYS gets read-only access (no role-name checks)
  adminNamed: user(5, role(105, 'ADMIN', ['VIEW_DASHBOARD', 'MANAGE_SETTINGS', 'MANAGE_USERS'])),
  // Secondary role carrying the permission but deleted: not an active role
  deletedSecondary: user(6, role(106, 'CUSTOM_C', ['VIEW_DASHBOARD']), [{ ...role(206, 'CUSTOM_D', [HOLIDAY_MANAGE_PERMISSION]), deleted_at: new Date() }]),
  client: user(7, role(7, 'CLIENT', ['VIEW_DASHBOARD']), [], { client_id: 1 }),
  pollutedClient: user(8, role(8, 'CLIENT', ['VIEW_DASHBOARD', HOLIDAY_MANAGE_PERMISSION]), [], { client_id: 1 }),
};

class TestAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const found = USERS[req.headers['x-test-user']];
    if (!found) throw new UnauthorizedException();
    req.user = found;
    return true;
  }
}

const d = (key: string) => new Date(`${key}T00:00:00.000Z`);
const sameDay = (a: Date | null | undefined, b: Date | null | undefined) => !!a && !!b && a.getTime() === b.getTime();

/** In-memory `holidays` table with the unique index on active_date. */
const fakePrisma = () => {
  const rows: any[] = [];
  let nextId = 1;
  const people = (row: any) => ({
    ...row,
    created_by: row.created_by_id ? { id: row.created_by_id, name: `User ${row.created_by_id}` } : null,
    updated_by: row.updated_by_id ? { id: row.updated_by_id, name: `User ${row.updated_by_id}` } : null,
  });
  const matches = (row: any, where: any = {}) => {
    if (where.id !== undefined && row.id !== where.id) return false;
    if ('deleted_at' in where && where.deleted_at === null && row.deleted_at !== null) return false;
    if (where.active_date !== undefined && !sameDay(row.active_date, where.active_date)) return false;
    if (where.NOT?.id !== undefined && row.id === where.NOT.id) return false;
    const range = where.holiday_date;
    if (range?.gte && row.holiday_date < range.gte) return false;
    if (range?.lte && row.holiday_date > range.lte) return false;
    return true;
  };
  const sorted = (list: any[]) =>
    [...list].sort((a, b) => a.holiday_date.getTime() - b.holiday_date.getTime() || a.id - b.id);
  const assertUnique = (candidate: any) => {
    if (!candidate.active_date) return;
    if (rows.some((r) => r.id !== candidate.id && sameDay(r.active_date, candidate.active_date))) {
      throw Object.assign(new Error('Unique constraint failed on holidays_active_date_key'), { code: 'P2002' });
    }
  };
  const prisma: any = {
    rows,
    holiday: {
      findMany: jest.fn(async ({ where }: any) => sorted(rows.filter((r) => matches(r, where))).map(people)),
      findFirst: jest.fn(async ({ where }: any) => {
        const row = sorted(rows.filter((r) => matches(r, where)))[0];
        return row ? people(row) : null;
      }),
      create: jest.fn(async ({ data }: any) => {
        const now = new Date();
        const row = { id: nextId++, description: null, deleted_at: null, created_at: now, updated_at: now, ...data };
        assertUnique(row);
        rows.push(row);
        return people(row);
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const row = rows.find((r) => r.id === where.id);
        if (!row) throw Object.assign(new Error('Record not found'), { code: 'P2025' });
        const next = { ...row, ...data, updated_at: new Date() };
        assertUnique(next);
        Object.assign(row, next);
        return people(row);
      }),
    },
  };
  return prisma;
};

/** 2027-03-10 11:30 in Asia/Kolkata. */
const NOW = new Date('2027-03-10T06:00:00.000Z');

describe('Holidays HTTP (CRUD, validation, weekly offs, permissions)', () => {
  let app: INestApplication;
  let prisma: any;
  let service: HolidaysService;

  const as = (who: string) => ({
    get: (url: string) => request(app.getHttpServer()).get(url).set('x-test-user', who),
    post: (url: string, body: object) => request(app.getHttpServer()).post(url).set('x-test-user', who).send(body),
    patch: (url: string, body: object) => request(app.getHttpServer()).patch(url).set('x-test-user', who).send(body),
    delete: (url: string) => request(app.getHttpServer()).delete(url).set('x-test-user', who),
  });
  const seed = (key: string, name: string, extra: object = {}) => {
    const row = {
      id: prisma.rows.length + 1000,
      holiday_date: d(key),
      active_date: d(key),
      name,
      description: null,
      created_by_id: 2,
      updated_by_id: 2,
      created_at: NOW,
      updated_at: NOW,
      deleted_at: null,
      ...extra,
    };
    prisma.rows.push(row);
    return row;
  };

  beforeEach(async () => {
    prisma = fakePrisma();
    service = new HolidaysService(prisma);
    service.clock = () => NOW;
    const moduleRef = await Test.createTestingModule({
      controllers: [HolidaysController],
      providers: [{ provide: HolidaysService, useValue: service }],
    })
      .overrideGuard(JwtAuthGuard)
      .useClass(TestAuthGuard)
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  describe('permission catalogue', () => {
    it('defines MANAGE_HOLIDAYS once, in the HR category', () => {
      const defs = PERMISSION_DEFINITIONS.filter((p) => p.id === 'MANAGE_HOLIDAYS');
      expect(defs).toHaveLength(1);
      expect(defs[0].category).toBe('HR');
      expect(KNOWN_PERMISSIONS.includes('MANAGE_HOLIDAYS')).toBe(true);
      expect(HOLIDAY_MANAGE_PERMISSION).toBe('MANAGE_HOLIDAYS');
    });

    it('checks no role names in the holidays module', () => {
      const dir = __dirname;
      for (const file of ['holidays.controller.ts', 'holidays.service.ts', 'holiday-calendar.util.ts']) {
        const source = fs.readFileSync(path.join(dir, file), 'utf8');
        expect(source).not.toMatch(/['"](SUPER_ADMIN|ADMIN|PROJECT_MANAGER|HR|DEVELOPER)['"]/);
        expect(source).not.toMatch(/is_superuser/);
      }
    });
  });

  describe('create', () => {
    it('creates a holiday on a working day and returns it with weekday and flags', async () => {
      const res = await as('manager').post('/api/v1/holidays', { date: '2027-01-26', name: '  Republic Day ', description: '  National holiday ' });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        date: '2027-01-26',
        name: 'Republic Day',
        description: 'National holiday',
        weekday: 'Tuesday',
        weekly_off: null,
        deducts_working_day: true,
        is_past: true,
        is_today: false,
        created_by: { id: 2, name: 'User 2' },
        updated_by: { id: 2, name: 'User 2' },
      });
      expect(prisma.rows[0]).toMatchObject({ active_date: d('2027-01-26'), holiday_date: d('2027-01-26'), deleted_at: null, created_by_id: 2 });
    });

    it('stores a blank description as null', async () => {
      const res = await as('manager').post('/api/v1/holidays', { date: '2027-03-15', name: 'Holi', description: '   ' });
      expect(res.status).toBe(201);
      expect(res.body.description).toBeNull();
    });

    it.each([
      [{ name: 'X' }, 'Holiday date is required.'],
      [{ date: '', name: 'X' }, 'Holiday date is required.'],
      [{ date: '2027-02-30', name: 'X' }, 'Holiday date must be a valid date (YYYY-MM-DD).'],
      [{ date: '26-01-2027', name: 'X' }, 'Holiday date must be a valid date (YYYY-MM-DD).'],
      [{ date: '2027-01-26T10:00:00Z', name: 'X' }, 'Holiday date must be a valid date (YYYY-MM-DD).'],
      [{ date: 20270126, name: 'X' }, 'Holiday date must be a valid date (YYYY-MM-DD).'],
      [{ date: '1999-12-31', name: 'X' }, 'Holiday date must be between 2000 and 2100.'],
      [{ date: '2101-01-03', name: 'X' }, 'Holiday date must be between 2000 and 2100.'],
      [{ date: '2027-01-26' }, 'Holiday name is required.'],
      [{ date: '2027-01-26', name: '   ' }, 'Holiday name is required.'],
      [{ date: '2027-01-26', name: 42 }, 'Holiday name is required.'],
      [{ date: '2027-01-26', name: 'x'.repeat(151) }, 'Holiday name must be at most 150 characters.'],
      [{ date: '2027-01-26', name: 'X', description: 5 }, 'Description must be text.'],
      [{ date: '2027-01-26', name: 'X', description: 'y'.repeat(2001) }, 'Description must be at most 2000 characters.'],
    ])('refuses invalid input %j', async (body, message) => {
      const res = await as('manager').post('/api/v1/holidays', body);
      expect(res.status).toBe(400);
      expect(res.body.message).toBe(message);
      expect(prisma.rows).toHaveLength(0);
    });

    it('accepts a 150-character name', async () => {
      const res = await as('manager').post('/api/v1/holidays', { date: '2027-01-26', name: 'n'.repeat(150) });
      expect(res.status).toBe(201);
    });

    it('refuses a second active holiday on the same date with 409 HOLIDAY_DATE_EXISTS', async () => {
      seed('2027-01-26', 'Republic Day');
      const res = await as('manager').post('/api/v1/holidays', { date: '2027-01-26', name: 'Duplicate' });
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: HOLIDAY_DATE_EXISTS, date: '2027-01-26', message: 'A holiday already exists on 26-01-2027 (Republic Day).' });
      expect(prisma.rows).toHaveLength(1);
    });

    it('maps a unique-index race (P2002) to the same 409', async () => {
      prisma.holiday.findFirst.mockResolvedValueOnce(null); // the pre-check misses a concurrent insert
      seed('2027-01-26', 'Concurrent');
      const res = await as('manager').post('/api/v1/holidays', { date: '2027-01-26', name: 'Late' });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe(HOLIDAY_DATE_EXISTS);
    });

    it('allows re-adding a date whose holiday was soft-deleted', async () => {
      seed('2027-01-26', 'Old', { deleted_at: new Date('2027-01-01'), active_date: null });
      const res = await as('manager').post('/api/v1/holidays', { date: '2027-01-26', name: 'Republic Day' });
      expect(res.status).toBe(201);
      expect(prisma.rows.filter((r: any) => sameDay(r.holiday_date, d('2027-01-26')))).toHaveLength(2);
    });

    it.each([
      ['2027-08-15', 'SUNDAY', 'Sunday'],
      ['2027-05-08', 'SECOND_SATURDAY', 'Saturday'],
    ])('asks for confirmation on a weekly off (%s) and saves once confirmed', async (date, kind, weekday) => {
      const refused = await as('manager').post('/api/v1/holidays', { date, name: 'Festival' });
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({ code: WEEKLY_OFF_CONFIRMATION_REQUIRED, weekly_off: kind, date });
      expect(refused.body.message).toMatch(/already a weekly off/);
      expect(prisma.rows).toHaveLength(0);

      // Anything other than the boolean true is not a confirmation
      const truthy = await as('manager').post('/api/v1/holidays', { date, name: 'Festival', confirm_weekly_off: 'true' });
      expect(truthy.status).toBe(409);

      const saved = await as('manager').post('/api/v1/holidays', { date, name: 'Festival', confirm_weekly_off: true });
      expect(saved.status).toBe(201);
      expect(saved.body).toMatchObject({ weekly_off: kind, weekday, deducts_working_day: false });
    });

    it('does not ask for confirmation on first, third or other Saturdays', async () => {
      for (const date of ['2027-08-07', '2027-05-15', '2027-12-25']) {
        const res = await as('manager').post('/api/v1/holidays', { date, name: `Sat ${date}` });
        expect(res.status).toBe(201);
        expect(res.body.deducts_working_day).toBe(true);
      }
    });

    it('reports the duplicate before the weekly-off question', async () => {
      seed('2027-08-15', 'Independence Day');
      const res = await as('manager').post('/api/v1/holidays', { date: '2027-08-15', name: 'Again' });
      expect(res.body.code).toBe(HOLIDAY_DATE_EXISTS);
    });
  });

  describe('update', () => {
    it('changes the name and description without asking again on a weekly-off holiday', async () => {
      const row = seed('2027-08-15', 'Independence Day');
      const res = await as('manager').patch(`/api/v1/holidays/${row.id}`, { name: 'Independence Day (India)', description: 'Flag hoisting' });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ name: 'Independence Day (India)', description: 'Flag hoisting', date: '2027-08-15', updated_by: { id: 2 } });
    });

    it('keeps its own date without a duplicate error', async () => {
      const row = seed('2027-01-26', 'Republic Day');
      const res = await as('secondary').patch(`/api/v1/holidays/${row.id}`, { date: '2027-01-26', name: 'Republic Day!' });
      expect(res.status).toBe(200);
      expect(prisma.rows[0].updated_by_id).toBe(3);
    });

    it('moves to a free date and keeps active_date in step', async () => {
      const row = seed('2027-01-26', 'Republic Day');
      const res = await as('manager').patch(`/api/v1/holidays/${row.id}`, { date: '2027-01-25' });
      expect(res.status).toBe(200);
      expect(res.body.date).toBe('2027-01-25');
      expect(prisma.rows[0]).toMatchObject({ holiday_date: d('2027-01-25'), active_date: d('2027-01-25') });
    });

    it('refuses a move onto another active holiday', async () => {
      seed('2027-01-26', 'Republic Day');
      const other = seed('2027-03-15', 'Holi');
      const res = await as('manager').patch(`/api/v1/holidays/${other.id}`, { date: '2027-01-26' });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe(HOLIDAY_DATE_EXISTS);
    });

    it('allows a move onto a soft-deleted holiday date', async () => {
      seed('2027-01-26', 'Gone', { deleted_at: new Date(), active_date: null });
      const other = seed('2027-03-15', 'Holi');
      const res = await as('manager').patch(`/api/v1/holidays/${other.id}`, { date: '2027-01-26' });
      expect(res.status).toBe(200);
    });

    it('asks again when the date moves onto a weekly off', async () => {
      const row = seed('2027-01-26', 'Republic Day');
      const refused = await as('manager').patch(`/api/v1/holidays/${row.id}`, { date: '2027-02-14' });
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({ code: WEEKLY_OFF_CONFIRMATION_REQUIRED, weekly_off: 'SUNDAY' });
      const ok = await as('manager').patch(`/api/v1/holidays/${row.id}`, { date: '2027-02-14', confirm_weekly_off: true });
      expect(ok.status).toBe(200);
      expect(ok.body.deducts_working_day).toBe(false);
    });

    it('clears the description with null or blank', async () => {
      const row = seed('2027-01-26', 'Republic Day', { description: 'x' });
      const res = await as('manager').patch(`/api/v1/holidays/${row.id}`, { description: '' });
      expect(res.status).toBe(200);
      expect(res.body.description).toBeNull();
    });

    it('validates fields and refuses an empty update', async () => {
      const row = seed('2027-01-26', 'Republic Day');
      expect((await as('manager').patch(`/api/v1/holidays/${row.id}`, {})).body.message).toBe('Provide a holiday date, name or description to update.');
      expect((await as('manager').patch(`/api/v1/holidays/${row.id}`, { name: '' })).status).toBe(400);
      expect((await as('manager').patch(`/api/v1/holidays/${row.id}`, { date: 'bad' })).status).toBe(400);
      expect((await as('manager').patch(`/api/v1/holidays/${row.id}`, { date: null })).body.message).toBe('Holiday date is required.');
    });

    it('returns 404 for a missing or soft-deleted holiday, and 400 for a non-numeric id', async () => {
      const gone = seed('2027-01-26', 'Gone', { deleted_at: new Date(), active_date: null });
      expect((await as('manager').patch(`/api/v1/holidays/${gone.id}`, { name: 'X' })).status).toBe(404);
      expect((await as('manager').patch('/api/v1/holidays/9999', { name: 'X' })).status).toBe(404);
      expect((await as('manager').patch('/api/v1/holidays/abc', { name: 'X' })).status).toBe(400);
    });

    it('has no PUT route', async () => {
      const row = seed('2027-01-26', 'Republic Day');
      const res = await request(app.getHttpServer()).put(`/api/v1/holidays/${row.id}`).set('x-test-user', 'manager').send({ name: 'X' });
      expect(res.status).toBe(404);
    });
  });

  describe('delete (soft)', () => {
    it('soft-deletes: keeps the row, frees the date and hides it from every read', async () => {
      const row = seed('2027-03-15', 'Holi');
      const res = await as('manager').delete(`/api/v1/holidays/${row.id}`);
      expect(res.status).toBe(204);
      expect(prisma.rows).toHaveLength(1);
      expect(prisma.rows[0].deleted_at).toBeInstanceOf(Date);
      expect(prisma.rows[0].active_date).toBeNull();
      expect(prisma.rows[0].holiday_date).toEqual(d('2027-03-15'));
      expect(prisma.rows[0].updated_by_id).toBe(2);

      expect((await as('staff').get(`/api/v1/holidays/${row.id}`)).status).toBe(404);
      expect((await as('staff').get('/api/v1/holidays?year=2027')).body.holidays).toHaveLength(0);
      expect((await as('staff').get('/api/v1/holidays/range?from=2027-03-01&to=2027-03-31')).body.holidays).toHaveLength(0);
      expect((await as('manager').delete(`/api/v1/holidays/${row.id}`)).status).toBe(404);

      // ...and the date can be used again
      expect((await as('manager').post('/api/v1/holidays', { date: '2027-03-15', name: 'Holi' })).status).toBe(201);
    });
  });

  describe('reads', () => {
    beforeEach(() => {
      seed('2026-12-25', 'Christmas 2026');
      seed('2027-01-26', 'Republic Day');
      seed('2027-03-10', 'Today holiday');
      seed('2027-08-15', 'Independence Day', { description: 'National' });
      seed('2027-11-01', 'Kannada Rajyotsava');
      seed('2027-10-02', 'Deleted', { deleted_at: new Date(), active_date: null });
      seed('2028-01-01', 'New Year 2028');
    });

    it('lists the current business year by default with upcoming / past summary', async () => {
      const res = await as('staff').get('/api/v1/holidays');
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ year: 2027, today: '2027-03-10', previous_year: 2026, next_year: 2028 });
      expect(res.body.holidays.map((h: any) => h.date)).toEqual(['2027-01-26', '2027-03-10', '2027-08-15', '2027-11-01']);
      expect(res.body.summary).toMatchObject({ total: 4, upcoming: 3, past: 1 });
      // Today's holiday counts as upcoming and is the next holiday
      expect(res.body.holidays[1]).toMatchObject({ is_today: true, is_past: false });
      expect(res.body.summary.next_holiday).toMatchObject({ date: '2027-03-10', name: 'Today holiday' });
      expect(res.body.holidays[2]).toMatchObject({ weekday: 'Sunday', weekly_off: 'SUNDAY', deducts_working_day: false, description: 'National' });
    });

    it('navigates to another year; the next holiday stays the global one from today', async () => {
      const past = await as('staff').get('/api/v1/holidays?year=2026');
      expect(past.body).toMatchObject({ year: 2026, previous_year: 2025, next_year: 2027 });
      expect(past.body.holidays.map((h: any) => h.name)).toEqual(['Christmas 2026']);
      expect(past.body.summary).toMatchObject({ total: 1, upcoming: 0, past: 1 });
      expect(past.body.summary.next_holiday.date).toBe('2027-03-10');

      const future = await as('staff').get('/api/v1/holidays?year=2028');
      expect(future.body.summary).toMatchObject({ total: 1, upcoming: 1, past: 0 });
      expect((await as('staff').get('/api/v1/holidays?year=2030')).body.summary).toMatchObject({ total: 0, upcoming: 0, past: 0 });
    });

    it('limits the navigation at the supported year range', async () => {
      expect((await as('staff').get('/api/v1/holidays?year=2000')).body.previous_year).toBeNull();
      expect((await as('staff').get('/api/v1/holidays?year=2100')).body.next_year).toBeNull();
    });

    it.each(['1999', '2101', 'abc', '2027.5', '27', '-2027', '20270'])('refuses year=%s', async (year) => {
      const res = await as('staff').get(`/api/v1/holidays?year=${year}`);
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('Year must be a whole number between 2000 and 2100.');
    });

    it('uses the Asia/Kolkata business date for today, past and upcoming', async () => {
      // 2027-03-09 23:59:59 IST: the 03-10 holiday is still upcoming but not today
      service.clock = () => new Date('2027-03-09T18:29:59.000Z');
      let res = await as('staff').get('/api/v1/holidays');
      expect(res.body.today).toBe('2027-03-09');
      expect(res.body.holidays[1]).toMatchObject({ is_today: false, is_past: false });
      // 2027-03-11 00:00 IST: it is past
      service.clock = () => new Date('2027-03-10T18:30:00.000Z');
      res = await as('staff').get('/api/v1/holidays');
      expect(res.body.today).toBe('2027-03-11');
      expect(res.body.holidays[1]).toMatchObject({ is_today: false, is_past: true });
      expect(res.body.summary).toMatchObject({ upcoming: 2, past: 2 });
      expect(res.body.summary.next_holiday.date).toBe('2027-08-15');
    });

    it('returns one holiday by id', async () => {
      const id = prisma.rows.find((r: any) => r.name === 'Republic Day').id;
      const res = await as('staff').get(`/api/v1/holidays/${id}`);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ id, date: '2027-01-26', weekday: 'Tuesday' });
      expect((await as('staff').get('/api/v1/holidays/9999')).status).toBe(404);
    });

    it('serves the range route (not captured by :id) with working-day flags', async () => {
      const res = await as('staff').get('/api/v1/holidays/range?from=2027-01-01&to=2027-12-31');
      expect(res.status).toBe(200);
      expect(res.body.from).toBe('2027-01-01');
      expect(res.body.to).toBe('2027-12-31');
      expect(res.body.holidays).toEqual([
        expect.objectContaining({ date: '2027-01-26', weekly_off: null, deducts_working_day: true }),
        expect.objectContaining({ date: '2027-03-10', weekday: 'Wednesday', deducts_working_day: true }),
        expect.objectContaining({ date: '2027-08-15', weekly_off: 'SUNDAY', deducts_working_day: false }),
        expect.objectContaining({ date: '2027-11-01', deducts_working_day: true }),
      ]);
      // Inclusive bounds
      const single = await as('staff').get('/api/v1/holidays/range?from=2027-08-15&to=2027-08-15');
      expect(single.body.holidays).toHaveLength(1);
    });

    it.each([
      ['', 'Provide both from and to dates (YYYY-MM-DD).'],
      ['?from=2027-01-01', 'Provide both from and to dates (YYYY-MM-DD).'],
      ['?from=2027-02-01&to=2027-01-01', 'from must be on or before to.'],
      ['?from=2027-01-01&to=2028-01-02', 'The range can cover at most 366 days.'],
      ['?from=2027-02-30&to=2027-03-01', 'from must be a valid date (YYYY-MM-DD).'],
      ['?from=01-01-2027&to=2027-03-01', 'from and to must be dates (YYYY-MM-DD).'],
    ])('validates the range %s', async (qs, message) => {
      const res = await as('staff').get(`/api/v1/holidays/range${qs}`);
      expect(res.status).toBe(400);
      expect(res.body.message).toBe(message);
    });

    it('accepts a full leap year range (366 days)', async () => {
      expect((await as('staff').get('/api/v1/holidays/range?from=2028-01-01&to=2028-12-31')).status).toBe(200);
    });
  });

  describe('access control', () => {
    it('lets every staff user read, with or without MANAGE_HOLIDAYS', async () => {
      const row = seed('2027-01-26', 'Republic Day');
      for (const who of ['super', 'manager', 'secondary', 'staff', 'adminNamed', 'deletedSecondary']) {
        expect((await as(who).get('/api/v1/holidays?year=2027')).status).toBe(200);
        expect((await as(who).get('/api/v1/holidays/range?from=2027-01-01&to=2027-01-31')).status).toBe(200);
        expect((await as(who).get(`/api/v1/holidays/${row.id}`)).status).toBe(200);
      }
    });

    it('refuses writes without MANAGE_HOLIDAYS (role names grant nothing)', async () => {
      const row = seed('2027-01-26', 'Republic Day');
      for (const who of ['staff', 'adminNamed', 'deletedSecondary']) {
        expect((await as(who).post('/api/v1/holidays', { date: '2027-03-15', name: 'Holi' })).status).toBe(403);
        expect((await as(who).patch(`/api/v1/holidays/${row.id}`, { name: 'X' })).status).toBe(403);
        expect((await as(who).delete(`/api/v1/holidays/${row.id}`)).status).toBe(403);
      }
      expect(prisma.rows).toHaveLength(1);
      expect(prisma.rows[0]).toMatchObject({ name: 'Republic Day', deleted_at: null });
    });

    it('allows writes with MANAGE_HOLIDAYS on the primary role, a secondary role, or as super admin', async () => {
      let n = 0;
      for (const who of ['manager', 'secondary', 'super']) {
        n += 1;
        const created = await as(who).post('/api/v1/holidays', { date: `2027-06-1${n + 3}`, name: `Holiday ${who}` });
        expect(created.status).toBe(201);
        expect((await as(who).patch(`/api/v1/holidays/${created.body.id}`, { name: `Renamed ${who}` })).status).toBe(200);
        expect((await as(who).delete(`/api/v1/holidays/${created.body.id}`)).status).toBe(204);
      }
    });

    it('refuses client-portal users on every route, even with MANAGE_HOLIDAYS in the role data', async () => {
      const row = seed('2027-01-26', 'Republic Day');
      for (const who of ['client', 'pollutedClient']) {
        const reads = [
          await as(who).get('/api/v1/holidays'),
          await as(who).get('/api/v1/holidays/range?from=2027-01-01&to=2027-01-31'),
          await as(who).get(`/api/v1/holidays/${row.id}`),
        ];
        for (const res of reads) {
          expect(res.status).toBe(403);
          expect(res.body.message).toBe(HOLIDAYS_CLIENT_PORTAL_MESSAGE);
        }
        expect((await as(who).post('/api/v1/holidays', { date: '2027-03-15', name: 'Holi' })).status).toBe(403);
        expect((await as(who).patch(`/api/v1/holidays/${row.id}`, { name: 'X' })).status).toBe(403);
        expect((await as(who).delete(`/api/v1/holidays/${row.id}`)).status).toBe(403);
      }
      expect(prisma.rows).toHaveLength(1);
    });

    it('refuses unauthenticated requests', async () => {
      expect((await request(app.getHttpServer()).get('/api/v1/holidays')).status).toBe(401);
    });
  });
});
