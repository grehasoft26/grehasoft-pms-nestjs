import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PermissionsGuard } from '../../core/guards/permissions.guard';
import { attachActiveRoles } from '../../core/utils/role-access.util';
import { TasksService } from './tasks.service';
import { TaskCommentsService } from './task-comments.service';
import { TaskFilesService } from './task-files.service';
import { TaskReviewsService, reviewLabelFor } from './task-reviews.service';
import { TaskReviewsController } from './task-reviews.controller';

/**
 * RBAC Phase 6.4: task manager powers and task-file reviews are permissions, not role names.
 * - MANAGE_ALL_PROJECT_TASKS: edit any field of any task (incl. assignees, board order) and delete tasks.
 * - MODERATE_TASK_COMMENTS: edit/delete other users' comments. MODERATE_TASK_FILES: delete others' files.
 * - REVIEW_TASKS: review task files (route still needs MANAGE_PROJECTS); stored label ADMIN | PM unchanged.
 * - Task creation: MANAGE_PROJECTS (unchanged), no TEAM_MEMBER-only role-name block.
 * None of these widens project scope: out-of-scope records stay 404 whatever the permissions.
 *
 * Fixture: project 1 (PM user 3; member 5), project 2 (PM user 4; member 7). Task 10 in project 1
 * assigned to 5, task 20 in project 2. Comment 100 / file 200 on task 10 by user 5; review flows on file 200.
 */
let nextRoleId = 400;
const role = (name: string, permissions: string[], extra: any = {}) => ({ id: nextRoleId++, name, permissions, deleted_at: null, ...extra });
const user = (id: number, primary: any, secondary: any[] = [], extra: any = {}) =>
  attachActiveRoles({ id, role: primary, role_id: primary?.id, user_roles: secondary.map((r) => ({ role: r })), is_superuser: false, ...extra });

const MANAGER_GRANT = ['MANAGE_PROJECTS', 'MANAGE_TASKS', 'MANAGE_ALL_PROJECT_TASKS', 'MODERATE_TASK_COMMENTS', 'MODERATE_TASK_FILES', 'REVIEW_TASKS'];
const PROJECTS: Record<number, { members: number[]; project_manager_id: number; created_by_id: number }> = {
  1: { members: [5], project_manager_id: 3, created_by_id: 1 },
  2: { members: [7], project_manager_id: 4, created_by_id: 1 },
};
const TASKS: Record<number, any> = {
  10: { id: 10, project_id: 1, title: 'T10', milestone_id: null, deleted_at: null, assignments: [{ employee_id: 5, deleted_at: null }] },
  20: { id: 20, project_id: 2, title: 'T20', milestone_id: null, deleted_at: null, assignments: [{ employee_id: 7, deleted_at: null }] },
};

/** project.count as canAccessProject uses it: id, deleted_at and the staff scope (members / PM / creator). */
const projectCount = jest.fn(async ({ where }: any) => {
  const p = PROJECTS[where.id];
  if (!p) return 0;
  const scope = where.AND?.[0];
  if (!scope) return 1;
  if (scope.id?.in) return 0;
  const ok = (scope.OR ?? []).some(
    (c: any) =>
      (c.members && p.members.includes(c.members.some.user_id)) ||
      (c.project_manager_id !== undefined && p.project_manager_id === c.project_manager_id) ||
      (c.created_by_id !== undefined && p.created_by_id === c.created_by_id),
  );
  return ok ? 1 : 0;
});

const buildPrisma = () => {
  const writes: any[] = [];
  const prisma: any = {
    project: { count: projectCount },
    task: {
      findFirst: jest.fn(async ({ where }: any) => TASKS[where.id] ?? null),
      update: jest.fn(async ({ where, data }: any) => {
        writes.push({ model: 'task', id: where.id, data });
        return { ...TASKS[where.id], ...data };
      }),
    },
    taskProgress: { findFirst: jest.fn(async () => null), create: jest.fn(async () => ({})) },
    taskComment: {
      findFirst: jest.fn(async ({ where }: any) => (where.id === 100 ? { id: 100, task_id: 10, user_id: 5, comment: 'x', deleted_at: null } : null)),
      update: jest.fn(async ({ where, data }: any) => {
        writes.push({ model: 'comment', id: where.id, data });
        return { id: where.id, task_id: 10, user_id: 5, comment: data.comment ?? 'x', user: null };
      }),
    },
    taskFile: {
      findFirst: jest.fn(async ({ where }: any) =>
        where.id === 200 ? { id: 200, task_id: 10, uploaded_by_id: 5, file_path: 'f.pdf', deleted_at: null, task: { project_id: 1, project: { members: [] } } } : null,
      ),
      update: jest.fn(async ({ where, data }: any) => {
        writes.push({ model: 'file', id: where.id, data });
        return {};
      }),
    },
    taskReview: {
      findFirst: jest.fn(async () => null),
      count: jest.fn(async () => 0),
      create: jest.fn(async ({ data }: any) => {
        writes.push({ model: 'review', data });
        return { id: 300, ...data, reviewer: null, reviewed_at: new Date() };
      }),
    },
  };
  return { prisma, writes };
};
const dep: any = new Proxy({}, { get: () => jest.fn(async () => null) });
const tasksService = (prisma: any) => {
  const s = new TasksService(prisma, dep, dep);
  jest.spyOn(s as any, 'validateProjectReferences').mockResolvedValue(undefined);
  jest.spyOn(s as any, 'syncAssignments').mockResolvedValue(undefined);
  jest.spyOn(s, 'findOne').mockResolvedValue({ ok: true } as any);
  return s;
};
const outcome = async (call: () => Promise<unknown>) => {
  try {
    await call();
    return 'ok';
  } catch (e: any) {
    if (e instanceof NotFoundException) return '404';
    if (e instanceof ForbiddenException) return '403';
    return `other: ${e?.message}`;
  }
};

// Users: pm (3, PROJECT_MANAGER of project 1), custom (3, custom role with the same grant), member (5, assignee of task 10)
const pmBuiltIn = user(3, role('PROJECT_MANAGER', MANAGER_GRANT));
const pmCustom = user(3, role('DELIVERY_LEAD', MANAGER_GRANT));
const pmNameOnly = user(3, role('PROJECT_MANAGER', ['MANAGE_PROJECTS', 'MANAGE_TASKS']));
const member = user(5, role('TEAM_MEMBER', ['VIEW_TASKS', 'MANAGE_TASKS']));

describe('RBAC Phase 6.4: task update / reorder / delete', () => {
  it('MANAGE_ALL_PROJECT_TASKS: any field (title, assignees, board order) and delete, inside the project scope', async () => {
    for (const u of [pmBuiltIn, pmCustom]) {
      const { prisma, writes } = buildPrisma();
      expect(await outcome(() => tasksService(prisma).update(10, u, { title: 'New', board_order: 3, assignees: [5] }))).toBe('ok');
      expect(writes.find((w) => w.model === 'task')?.data).toMatchObject({ title: 'New', board_order: 3 });
      expect(await outcome(() => tasksService(buildPrisma().prisma).remove(10, u))).toBe('ok');
    }
  });

  it('the permission never widens scope: a task in another project stays 404', async () => {
    const { prisma, writes } = buildPrisma();
    expect(await outcome(() => tasksService(prisma).update(20, pmCustom, { title: 'x' }))).toBe('404');
    expect(await outcome(() => tasksService(prisma).remove(20, pmCustom))).toBe('404');
    expect(writes).toEqual([]);
  });

  it('without it (role name PROJECT_MANAGER alone, or a team member): own assigned tasks, status/progress only; no delete', async () => {
    const { prisma, writes } = buildPrisma();
    expect(await outcome(() => tasksService(prisma).update(10, member, { status: 'in_progress', progress_percentage: 50 }))).toBe('ok');
    expect(await outcome(() => tasksService(prisma).update(10, member, { title: 'x' }))).toBe('403');
    expect(await outcome(() => tasksService(prisma).update(10, member, { board_order: 1 }))).toBe('403');
    expect(await outcome(() => tasksService(prisma).update(10, pmNameOnly, { status: 'done' }))).toBe('403'); // not assigned
    expect(await outcome(() => tasksService(prisma).remove(10, member))).toBe('403');
    expect(await outcome(() => tasksService(prisma).remove(10, pmNameOnly))).toBe('403');
    expect(writes.filter((w) => w.model === 'task').map((w) => w.data)).toEqual([{ status: 'in_progress' }]);
  });

  it('union: the permission on a secondary role counts; a deleted role does not; removal applies next request', async () => {
    const grant = role('TASK_LEAD', ['MANAGE_ALL_PROJECT_TASKS']);
    const memberWithLead = user(5, role('TEAM_MEMBER', ['VIEW_TASKS']), [grant]);
    expect(await outcome(() => tasksService(buildPrisma().prisma).update(10, memberWithLead, { title: 'x' }))).toBe('ok');
    const deletedGrant = user(5, role('TEAM_MEMBER', ['VIEW_TASKS']), [{ ...grant, deleted_at: new Date('2026-12-01') }]);
    expect(await outcome(() => tasksService(buildPrisma().prisma).update(10, deletedGrant, { title: 'x' }))).toBe('403');
    const revoked = user(5, role('TEAM_MEMBER', ['VIEW_TASKS']), [{ ...grant, permissions: [] }]);
    expect(await outcome(() => tasksService(buildPrisma().prisma).remove(10, revoked))).toBe('403');
  });

  it('super admins keep every power without stored permissions (system bypass)', async () => {
    for (const u of [user(1, role('SUPER_ADMIN', [])), user(2, null, [], { is_superuser: true })]) {
      expect(await outcome(() => tasksService(buildPrisma().prisma).update(20, u, { title: 'x' }))).toBe('ok');
      expect(await outcome(() => tasksService(buildPrisma().prisma).remove(20, u))).toBe('ok');
    }
  });

  it('CLIENT users never modify tasks, whatever their roles or stored permissions', async () => {
    const client = user(40, role('CLIENT', MANAGER_GRANT), [role('PROJECT_MANAGER', MANAGER_GRANT)], { client_id: 1 });
    expect(await outcome(() => tasksService(buildPrisma().prisma).update(10, client, { title: 'x' }))).toBe('403');
    expect(await outcome(() => tasksService(buildPrisma().prisma).create(client, { project: 1 }))).toBe('403');
  });
});

describe('RBAC Phase 6.4: task creation', () => {
  it('MANAGE_PROJECTS decides, whatever the role name (no TEAM_MEMBER-only block)', async () => {
    const create = async (u: any) => {
      const s = tasksService(buildPrisma().prisma);
      try {
        await s.create(u, { project: 1 });
        return 'ok';
      } catch (e: any) {
        return /permission to create tasks/.test(e?.message) ? 'denied' : 'passed-permission-check';
      }
    };
    expect(await create(member)).toBe('denied');
    expect(await create(user(5, role('TEAM_MEMBER', ['VIEW_TASKS', 'MANAGE_PROJECTS'])))).not.toBe('denied');
    expect(await create(pmCustom)).not.toBe('denied');
    // Out of scope: not found before any permission decision
    expect(await outcome(() => tasksService(buildPrisma().prisma).create(pmCustom, { project: 2 }))).toBe('404');
  });
});

describe('RBAC Phase 6.4: comments and files moderation', () => {
  const comments = (prisma: any) => new TaskCommentsService(prisma);
  const files = (prisma: any) => new TaskFilesService(prisma);

  it("MODERATE_TASK_COMMENTS edits/deletes others' comments in scope; authors keep their own; others 403", async () => {
    const moderator = user(3, role('COMMENT_MOD', ['MODERATE_TASK_COMMENTS']));
    expect(await outcome(() => comments(buildPrisma().prisma).update(100, moderator, { comment: 'y' }))).toBe('ok');
    expect(await outcome(() => comments(buildPrisma().prisma).remove(100, moderator))).toBe('ok');
    expect(await outcome(() => comments(buildPrisma().prisma).update(100, member, { comment: 'y' }))).toBe('ok'); // author
    const other = user(3, role('PROJECT_MANAGER', ['MANAGE_PROJECTS', 'MANAGE_ALL_PROJECT_TASKS']));
    expect(await outcome(() => comments(buildPrisma().prisma).update(100, other, { comment: 'y' }))).toBe('403');
    // Out of scope (user 7 is only in project 2): 404 even with the permission
    expect(await outcome(() => comments(buildPrisma().prisma).remove(100, user(7, role('COMMENT_MOD2', ['MODERATE_TASK_COMMENTS']))))).toBe('404');
  });

  it("MODERATE_TASK_FILES deletes others' files in scope; uploaders keep their own; others 403", async () => {
    const moderator = user(3, role('FILE_MOD', ['MODERATE_TASK_FILES']));
    expect(await outcome(() => files(buildPrisma().prisma).remove(200, moderator))).toBe('ok');
    expect(await outcome(() => files(buildPrisma().prisma).remove(200, member))).toBe('ok'); // uploader
    expect(await outcome(() => files(buildPrisma().prisma).remove(200, user(3, role('COMMENT_ONLY', ['MODERATE_TASK_COMMENTS']))))).toBe('403');
    expect(await outcome(() => files(buildPrisma().prisma).remove(200, user(7, role('FILE_MOD2', ['MODERATE_TASK_FILES']))))).toBe('404');
  });

  it('the permissions are independent of each other and of MANAGE_ALL_PROJECT_TASKS', async () => {
    const tasksOnly = user(3, role('TASKS_ONLY', ['MANAGE_ALL_PROJECT_TASKS']));
    expect(await outcome(() => comments(buildPrisma().prisma).remove(100, tasksOnly))).toBe('403');
    expect(await outcome(() => files(buildPrisma().prisma).remove(200, tasksOnly))).toBe('403');
    expect(await outcome(() => tasksService(buildPrisma().prisma).remove(10, user(3, role('MODS', ['MODERATE_TASK_COMMENTS', 'MODERATE_TASK_FILES']))))).toBe('403');
  });
});

describe('RBAC Phase 6.4: task file reviews', () => {
  const reviews = (prisma: any) => new TaskReviewsService(prisma);
  const guard = new PermissionsGuard(new Reflector());
  const routeAllows = (u: any) => {
    const ctx: any = { getHandler: () => TaskReviewsController.prototype.create, getClass: () => TaskReviewsController, switchToHttp: () => ({ getRequest: () => ({ user: u }) }) };
    try {
      return guard.canActivate(ctx) === true;
    } catch {
      return false;
    }
  };

  it('REVIEW_TASKS reviews in-scope files; a custom role works like the built-in one; labels unchanged', async () => {
    const cases: [any, 'ADMIN' | 'PM'][] = [
      [pmBuiltIn, 'PM'],
      [pmCustom, 'PM'],
      [user(3, role('ADMIN', MANAGER_GRANT)), 'ADMIN'],
      [user(3, role('TEAM_MEMBER', []), [role('ADMIN', MANAGER_GRANT)]), 'ADMIN'],
      [user(3, role('SUPER_ADMIN', [])), 'ADMIN'],
      [user(3, null, [], { is_superuser: true }), 'ADMIN'],
    ];
    for (const [u, label] of cases) {
      const { prisma, writes } = buildPrisma();
      expect(await outcome(() => reviews(prisma).create(u, { task_file: 200, status: 'approved' }))).toBe('ok');
      expect(writes[0].data).toMatchObject({ task_file_id: 200, reviewer_id: u.id, reviewed_by_role: label, review_version: 1 });
      expect(reviewLabelFor(u)).toBe(label);
    }
  });

  it('without REVIEW_TASKS (PROJECT_MANAGER / ADMIN role names alone): 403, nothing written', async () => {
    for (const name of ['PROJECT_MANAGER', 'ADMIN']) {
      const { prisma, writes } = buildPrisma();
      const u = user(3, role(name, ['MANAGE_PROJECTS', 'MANAGE_ALL_PROJECT_TASKS']));
      expect(await outcome(() => reviews(prisma).create(u, { task_file: 200, status: 'approved' }))).toBe('403');
      expect(writes).toEqual([]);
    }
  });

  it('REVIEW_TASKS does not widen scope: a file in a project outside the scope is 404', async () => {
    const outsider = user(7, role('REVIEWER', ['MANAGE_PROJECTS', 'REVIEW_TASKS']));
    expect(await outcome(() => reviews(buildPrisma().prisma).create(outsider, { task_file: 200, status: 'approved' }))).toBe('404');
  });

  it('the review route still requires MANAGE_PROJECTS; REVIEW_TASKS alone does not open it', () => {
    expect(routeAllows(user(3, role('REVIEWER', ['MANAGE_PROJECTS', 'REVIEW_TASKS'])))).toBe(true);
    expect(routeAllows(user(3, role('REVIEW_ONLY', ['REVIEW_TASKS'])))).toBe(false);
    expect(routeAllows(user(40, role('CLIENT', ['MANAGE_PROJECTS', 'REVIEW_TASKS']), [], { client_id: 1 }))).toBe(false);
  });

  it('approved files stay locked (workflow unchanged)', async () => {
    const { prisma, writes } = buildPrisma();
    prisma.taskReview.findFirst = jest.fn(async () => ({ id: 1, status: 'approved' }));
    expect(await outcome(() => reviews(prisma).create(pmCustom, { task_file: 200, status: 'approved' }))).toMatch(/other: /);
    expect(writes).toEqual([]);
  });
});
