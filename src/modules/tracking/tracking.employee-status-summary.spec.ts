import { NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { TrackingService } from './tracking.service';
import { PrismaService } from '../../core/prisma.service';

/**
 * RBAC Phase 6.1, F-4.6: GET /tracking/employee-status/summary (TrackingService.getEmployeeStatusSummary).
 * Six counts from the same rows and status derivation as getEmployeeStatus, for active (status and
 * is_active), non-deleted staff only (no CLIENT accounts, no users without a role; the same rule for the
 * list, the single employee and the History Timeline), bucketed like the Work Tracking page's
 * workTrackingSummary (frontend): tracking-disabled employees count only as `disabled`; Offline and
 * Stopped count as `offline`.
 */
const NOW = new Date();
const secondsAgo = (s: number) => new Date(NOW.getTime() - s * 1000);
const STAFF = { id: 3, name: 'STAFF', deleted_at: null };
const CLIENT = { id: 7, name: 'CLIENT', deleted_at: null };
const profile = (enabled = true) => ({ is_tracking_enabled: enabled, screenshots_enabled: true });
const ALL_USERS: any[] = [
  { id: 1, name: 'Active Person', username: 'a', email: 'active@example.com', role_id: 3, role: STAFF, is_active: true, deleted_at: null, tracking_profile: profile() },
  { id: 2, name: 'Idle Person', username: 'b', email: 'idle@example.com', role_id: 3, role: STAFF, is_active: true, deleted_at: null, tracking_profile: profile() },
  { id: 3, name: 'Break Person', username: 'c', email: 'break@example.com', role_id: 3, role: STAFF, is_active: true, deleted_at: null, tracking_profile: profile() },
  { id: 4, name: 'Stopped Person', username: 'd', email: 'stopped@example.com', role_id: 3, role: STAFF, is_active: true, deleted_at: null, tracking_profile: profile() },
  { id: 5, name: 'Offline Person', username: 'e', email: 'offline@example.com', role_id: 3, role: STAFF, is_active: true, deleted_at: null, tracking_profile: null },
  { id: 6, name: 'Paused Person', username: 'f', email: 'paused@example.com', role_id: 3, role: STAFF, is_active: true, deleted_at: null, tracking_profile: profile(false) },
  // Excluded from the summary
  { id: 7, name: 'Client Person', username: 'g', email: 'client@example.com', role_id: 7, role: CLIENT, is_active: true, deleted_at: null, tracking_profile: profile() },
  { id: 8, name: 'Inactive Person', username: 'h', email: 'inactive@example.com', role_id: 3, role: STAFF, is_active: false, deleted_at: null, tracking_profile: profile() },
  { id: 9, name: 'Deleted Person', username: 'i', email: 'deleted@example.com', role_id: 3, role: STAFF, is_active: true, deleted_at: secondsAgo(9999), tracking_profile: profile() },
  { id: 10, name: 'No Role', username: 'j', email: 'norole@example.com', role_id: null, role: null, is_active: true, deleted_at: null, tracking_profile: profile() },
  // The two account columns disagree: not active
  { id: 11, name: 'Mismatch Person', username: 'k', email: 'mismatch@example.com', role_id: 3, role: STAFF, status: 'inactive', is_active: true, deleted_at: null, tracking_profile: profile() },
].map((u) => ({ status: u.is_active ? 'active' : 'inactive', ...u }));
const MONITORED = [1, 2, 3, 4, 5, 6];
const EXCLUDED = [7, 8, 9, 10, 11];
const desktop = (id: number, user_id: number, extra: any = {}) => ({
  id, user_id, device_id: `pc-${user_id}`, login_time: secondsAgo(3600), last_ping: secondsAgo(20), last_desktop_ping: secondsAgo(20),
  logout_time: null, is_active_session: true, is_desktop_idle: false, productive_seconds: 1200, idle_seconds: 0, mouse_moves: 0, key_presses: 0, clicks: 0, ...extra,
});
const SESSIONS = [
  desktop(1, 1),
  desktop(2, 2, { is_desktop_idle: true }),
  desktop(3, 3, { is_active_session: false, logout_time: secondsAgo(600), last_ping: secondsAgo(600), last_desktop_ping: secondsAgo(600) }),
  desktop(4, 4, { is_active_session: false, logout_time: secondsAgo(600), last_ping: secondsAgo(600), last_desktop_ping: secondsAgo(600) }),
  desktop(6, 6),
  desktop(7, 7),
  desktop(8, 8),
  desktop(9, 9),
  desktop(10, 10),
  desktop(11, 11),
];
const BREAKS = [{ user_id: 3, activity_type: 'break_start', occurred_at: secondsAgo(300) }];

/** The subset of Prisma `where` the employee-status queries use. */
const matchesUser = (u: any, where: any = {}): boolean =>
  Object.entries(where).every(([key, value]: [string, any]) => {
    if (key === 'OR') return value.some((w: any) => matchesUser(u, w));
    if (key === 'AND') return value.every((w: any) => matchesUser(u, w));
    if (key === 'role') return u.role !== null && u.role.name !== value.name.not;
    if (value && typeof value === 'object' && 'not' in value) return u[key] !== value.not;
    return value === null ? u[key] === null : u[key] === value;
  });

const build = async () => {
  const prisma: any = {
    user: {
      findMany: jest.fn(async ({ where }: any) => ALL_USERS.filter((u) => matchesUser(u, where))),
      findUnique: jest.fn(async ({ where }: any) => ALL_USERS.find((u) => matchesUser(u, where)) ?? null),
    },
    workSession: {
      findMany: jest.fn(async ({ where }: any) => SESSIONS.filter((s) => (where?.user_id === undefined ? true : s.user_id === where.user_id))),
      findFirst: jest.fn(async ({ where }: any) => SESSIONS.find((s) => s.user_id === where?.user_id) ?? null),
    },
    appActivity: { findFirst: jest.fn(async () => null), findMany: jest.fn(async () => []) },
    trackingActivityLog: {
      findMany: jest.fn(async ({ where }: any) => (where?.activity_type?.in?.includes('break_start') ? BREAKS : [])),
    },
  };
  const module: TestingModule = await Test.createTestingModule({ providers: [TrackingService, { provide: PrismaService, useValue: prisma }] }).compile();
  return { service: module.get(TrackingService), prisma };
};

/** The Work Tracking page's calculation (frontend components/tracking/workTrackingSummary.ts), verbatim. */
const pageSummary = (employees: any[]) => ({
  total: employees.length,
  active: employees.filter((emp) => emp.status === 'Active' && emp.is_tracking_enabled).length,
  idle: employees.filter((emp) => emp.status === 'Idle' && emp.is_tracking_enabled).length,
  onBreak: employees.filter((emp) => emp.status === 'On Break' && emp.is_tracking_enabled).length,
  offline: employees.filter((emp) => (emp.status === 'Offline' || emp.status === 'Stopped') && emp.is_tracking_enabled).length,
  disabled: employees.filter((emp) => !emp.is_tracking_enabled).length,
});

describe('TrackingService.getEmployeeStatusSummary (Phase 6.1)', () => {
  it('returns exactly the six counts, as numbers', async () => {
    const { service } = await build();
    const summary = await service.getEmployeeStatusSummary();
    expect(Object.keys(summary).sort()).toEqual(['active', 'disabled', 'idle', 'offline', 'onBreak', 'total']);
    for (const value of Object.values(summary)) expect(typeof value).toBe('number');
  });

  it('counts active staff with the existing status derivation', async () => {
    const { service } = await build();
    expect(await service.getEmployeeStatusSummary()).toEqual({ total: 6, active: 1, idle: 1, onBreak: 1, offline: 2, disabled: 1 });
  });

  it('exposes no employee identifiers or activity', async () => {
    const { service } = await build();
    const json = JSON.stringify(await service.getEmployeeStatusSummary());
    expect(json).not.toMatch(/example\.com|Person|user_id|username|email|current_app|current_window|pc-/);
  });

  it('excludes CLIENT, inactive, deleted and role-less users in the user query', async () => {
    const { service, prisma } = await build();
    await service.getEmployeeStatusSummary();
    const { where } = prisma.user.findMany.mock.calls[0][0];
    expect(where).toMatchObject({ deleted_at: null, status: 'active', is_active: true, role_id: { not: null } });
    expect(where.OR).toEqual([{ role_id: null }, { role: { name: { not: 'CLIENT' } } }]);
    const counted = ALL_USERS.filter((u) => matchesUser(u, where)).map((u) => u.id);
    expect(counted).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('matches the Work Tracking page calculation over the detailed rows of the same employees', async () => {
    const { service } = await build();
    const detailed: any[] = (await service.getEmployeeStatus()) as any;
    expect(detailed.map((r) => r.status)).toEqual(['Active', 'Idle', 'On Break', 'Stopped', 'Offline', 'Active']);
    expect(await service.getEmployeeStatusSummary()).toEqual(pageSummary(detailed));
  });
});

describe('Live Monitor population: list, single employee, History Timeline and summary', () => {
  afterEach(() => Object.assign(ALL_USERS[0], { status: 'active', is_active: true, deleted_at: null, role_id: 3, role: STAFF }));

  const timeline = (service: TrackingService, id: number) => service.getTrackingTimeline({ user_id: String(id), date: '2026-11-07', tz: 'Asia/Kolkata' });

  it('the list has the monitored staff only, with full rows', async () => {
    const { service } = await build();
    const rows: any[] = (await service.getEmployeeStatus()) as any;
    expect(rows.map((r) => r.user_id)).toEqual(MONITORED);
    expect(rows[0]).toMatchObject({ user_id: 1, email: 'active@example.com', status: 'Active', is_tracking_enabled: true });
  });

  it.each(MONITORED)('monitored employee %i: single status and timeline are returned', async (id) => {
    const { service } = await build();
    expect(await service.getEmployeeStatus(id)).toMatchObject({ user_id: id });
    expect((await timeline(service, id)).employee).toMatchObject({ id });
  });

  it.each(EXCLUDED)('excluded user %i: no single status, timeline is a 404, and no tracking data is read', async (id) => {
    const { service, prisma } = await build();
    expect(await service.getEmployeeStatus(id)).toBeNull();
    await expect(timeline(service, id)).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.workSession.findMany).not.toHaveBeenCalled();
  });

  it.each([
    ['status inactive', { status: 'inactive' }],
    ['is_active false', { is_active: false }],
    ['deleted', { deleted_at: NOW }],
    ['role removed', { role_id: null, role: null }],
    ['made a CLIENT', { role_id: 7, role: CLIENT }],
  ])('%s hides the employee everywhere on the next request; restoring shows them again', async (_name, change) => {
    const { service } = await build();
    const user = ALL_USERS[0];
    const before = { ...user };
    const ids = async () => ((await service.getEmployeeStatus()) as any[]).map((r) => r.user_id);
    const sessionsBefore = JSON.stringify(SESSIONS);

    Object.assign(user, change);
    expect(await ids()).toEqual([2, 3, 4, 5, 6]);
    expect(await service.getEmployeeStatus(1)).toBeNull();
    expect(await service.getEmployeeStatusSummary()).toMatchObject({ total: 5, active: 0 });
    await expect(timeline(service, 1)).rejects.toBeInstanceOf(NotFoundException);

    Object.assign(user, before);
    expect(await ids()).toEqual(MONITORED);
    expect(await service.getEmployeeStatusSummary()).toMatchObject({ total: 6, active: 1 });
    expect((await timeline(service, 1)).employee).toMatchObject({ id: 1 });
    expect(JSON.stringify(SESSIONS)).toBe(sessionsBefore);
  });
});
