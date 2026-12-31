import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { SeoService } from './seo.service';

/**
 * Phase 5.6 (MEDIUM-1): PUT/PATCH /api/v1/seo-tasks/:id. The assigned SEO executive may only move
 * their own task between pending and in_progress (403 for any manager-only field, 400 for any
 * other status, 409 once the task is under review or completed); managers keep full updates;
 * unknown statuses never reach Prisma. The dedicated review actions are unchanged.
 */
const manager = { id: 10, name: 'Manager', role: { name: 'SEO_MANAGER' } };
const superuser = {
  id: 11,
  username: 'root',
  is_superuser: true,
  role: { name: 'TEAM_MEMBER' },
};
const exec = { id: 20, name: 'Exec', role: { name: 'SEO_EXECUTIVE' } };
const otherExec = { id: 21, role: { name: 'SEO_EXECUTIVE' } };
const member = { id: 30, role: { name: 'TEAM_MEMBER' } };
// Other staff with SEO read permissions still may not write tasks
const seoViewer = {
  id: 31,
  role: { name: 'TEAM_MEMBER', permissions: ['VIEW_SEO_TASKS', 'MANAGE_SEO'] },
};
const admin = { id: 32, role: { name: 'ADMIN' } };
const client = { id: 40, client_id: 1, role: { name: 'CLIENT' } };

const buildPrisma = (task: any) => ({
  sEOTask: {
    findUnique: jest.fn(async ({ where }: any) =>
      where.id === task.id ? { ...task } : null,
    ),
    update: jest.fn(async ({ where, data }: any) => ({
      ...task,
      id: where.id,
      ...data,
      assigned_executive: {
        id: data.assigned_executive_id ?? task.assigned_executive_id,
        name: 'New Exec',
      },
    })),
  },
  sEOTaskTimeline: { create: jest.fn(async ({ data }: any) => data) },
  sEODailyWorkLog: { updateMany: jest.fn(async () => ({ count: 0 })) },
});

describe('SEO task updates (Phase 5.6, MEDIUM-1)', () => {
  let prisma: ReturnType<typeof buildPrisma>;
  let service: SeoService;
  const task = (overrides: any = {}) => ({
    id: 1,
    title: 'Fix meta tags',
    description: 'Homepage',
    website_id: 3,
    assigned_executive_id: exec.id,
    due_date: new Date('2026-12-31'),
    priority: 'medium',
    status: 'pending',
    ...overrides,
  });
  const setup = (overrides: any = {}) => {
    prisma = buildPrisma(task(overrides));
    service = new SeoService(prisma as any, {} as any, {} as any);
  };

  beforeEach(() => setup());

  describe('assigned executive', () => {
    it('moves pending -> in_progress, with a timeline entry', async () => {
      const result: any = await service.updateTask(exec, 1, {
        status: 'in_progress',
      });
      expect(result.status).toBe('in_progress');
      expect(prisma.sEOTask.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 1 },
          data: { status: 'in_progress' },
        }),
      );
      expect(prisma.sEOTaskTimeline.create).toHaveBeenCalledTimes(1);
      expect(prisma.sEOTaskTimeline.create).toHaveBeenCalledWith({
        data: {
          task_id: 1,
          user_id: exec.id,
          user_name: 'Exec',
          action: 'Status Changed',
          remarks:
            'Status changed from pending to in_progress by the assigned executive.',
        },
      });
    });

    it('moves in_progress -> pending, with a timeline entry', async () => {
      setup({ status: 'in_progress' });
      const result: any = await service.updateTask(exec, 1, {
        status: 'pending',
      });
      expect(result.status).toBe('pending');
      expect(prisma.sEOTask.update.mock.calls[0][0].data).toEqual({
        status: 'pending',
      });
      expect(prisma.sEOTaskTimeline.create.mock.calls[0][0].data).toMatchObject(
        {
          action: 'Status Changed',
          remarks:
            'Status changed from in_progress to pending by the assigned executive.',
        },
      );
    });

    it('writes no timeline entry when the status does not change', async () => {
      await service.updateTask(exec, 1, { status: 'pending' });
      expect(prisma.sEOTask.update).toHaveBeenCalledTimes(1);
      expect(prisma.sEOTaskTimeline.create).not.toHaveBeenCalled();
    });

    it.each([
      [{ title: 'New title' }],
      [{ description: 'New description' }],
      [{ website: 9 }],
      [{ website_id: 9 }],
      [{ assigned_executive: 21 }],
      [{ assigned_executive_id: 21 }],
      [{ due_date: '2027-01-31' }],
      [{ priority: 'high' }],
      [{ activity_type: 2 }],
      [{ activity_type_id: 2 }],
      [{ activity_type: null }],
      [{ review_status: 'approved' }],
      [{ manager_remarks: 'ok' }],
      [{ created_by_id: 20 }],
    ])(
      'is refused (403) when sending %j, even with an allowed status',
      async (fields) => {
        for (const body of [fields, { ...fields, status: 'in_progress' }]) {
          await expect(service.updateTask(exec, 1, body)).rejects.toThrow(
            ForbiddenException,
          );
        }
        expect(prisma.sEOTask.update).not.toHaveBeenCalled();
        expect(prisma.sEOTaskTimeline.create).not.toHaveBeenCalled();
      },
    );

    it('is refused (403) for the full manager edit form body', async () => {
      const body = {
        title: 'Fix meta tags',
        description: 'Homepage',
        website: 3,
        assigned_executive: exec.id,
        due_date: '2026-12-31',
        priority: 'medium',
        activity_type: null,
        status: 'in_progress',
      };
      await expect(service.updateTask(exec, 1, body)).rejects.toThrow(
        ForbiddenException,
      );
      expect(prisma.sEOTask.update).not.toHaveBeenCalled();
    });

    it.each([
      ['completed'],
      ['ready_for_review'],
      ['on_hold'],
      ['overdue'],
      ['PENDING'],
      ['done'],
      [''],
      [null],
      [1],
      [{ in: ['pending'] }],
    ])('is refused (400) for status %j', async (status) => {
      await expect(service.updateTask(exec, 1, { status })).rejects.toThrow(
        BadRequestException,
      );
      expect(prisma.sEOTask.update).not.toHaveBeenCalled();
    });

    it('is refused (400) without a status', async () => {
      await expect(service.updateTask(exec, 1, {})).rejects.toThrow(
        BadRequestException,
      );
      await expect(
        service.updateTask(exec, 1, undefined as any),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.sEOTask.update).not.toHaveBeenCalled();
    });

    it.each([['completed'], ['ready_for_review'], ['on_hold'], ['overdue']])(
      'is refused (409) once the task is %s',
      async (current) => {
        setup({ status: current });
        for (const status of ['pending', 'in_progress']) {
          await expect(service.updateTask(exec, 1, { status })).rejects.toThrow(
            ConflictException,
          );
        }
        expect(prisma.sEOTask.update).not.toHaveBeenCalled();
        expect(prisma.sEOTaskTimeline.create).not.toHaveBeenCalled();
      },
    );
  });

  describe('everyone else who is not an SEO manager', () => {
    it('gets 403: another executive, a CLIENT, other staff (with SEO read permissions) and ADMIN', async () => {
      for (const u of [otherExec, client, member, seoViewer, admin]) {
        await expect(
          service.updateTask(u, 1, { status: 'in_progress' }),
        ).rejects.toThrow(ForbiddenException);
      }
      expect(prisma.sEOTask.update).not.toHaveBeenCalled();
    });

    it('gets 404 for a missing task', async () => {
      await expect(
        service.updateTask(exec, 404, { status: 'in_progress' }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('SEO managers and superusers (unchanged)', () => {
    it.each([[manager], [superuser]])(
      'may change every field, any status (%j)',
      async (u) => {
        setup({ status: 'ready_for_review' });
        await service.updateTask(u, 1, {
          title: 'T2',
          description: 'D2',
          website: 9,
          assigned_executive: 21,
          due_date: '2027-01-31',
          priority: 'high',
          status: 'completed',
        });
        expect(prisma.sEOTask.update.mock.calls[0][0].data).toEqual({
          title: 'T2',
          description: 'D2',
          website_id: 9,
          assigned_executive_id: 21,
          due_date: new Date('2027-01-31'),
          priority: 'high',
          status: 'completed',
        });
        // Reassignment keeps its timeline entry; no executive status entry
        expect(prisma.sEOTaskTimeline.create).toHaveBeenCalledTimes(1);
        expect(
          prisma.sEOTaskTimeline.create.mock.calls[0][0].data,
        ).toMatchObject({
          action: 'Task Reassigned',
          remarks: 'Reassigned to New Exec',
        });
      },
    );

    it('may set any valid status, including on a completed task', async () => {
      setup({ status: 'completed' });
      for (const status of [
        'pending',
        'in_progress',
        'ready_for_review',
        'completed',
        'on_hold',
        'overdue',
      ]) {
        await expect(
          service.updateTask(manager, 1, { status }),
        ).resolves.toMatchObject({ status });
      }
      expect(prisma.sEOTaskTimeline.create).not.toHaveBeenCalled();
    });

    it('gets 400 (not a Prisma 500) for an unknown status', async () => {
      for (const status of ['done', 'PENDING', 1, { in: ['pending'] }]) {
        await expect(
          service.updateTask(manager, 1, { status }),
        ).rejects.toThrow(BadRequestException);
      }
      expect(prisma.sEOTask.update).not.toHaveBeenCalled();
    });

    it('still ignores an empty status, as before', async () => {
      await service.updateTask(manager, 1, { status: '', title: 'T2' });
      expect(prisma.sEOTask.update.mock.calls[0][0].data).toEqual({
        title: 'T2',
      });
    });
  });

  describe('dedicated task actions (unchanged)', () => {
    it('the assigned executive still marks a task ready for review', async () => {
      setup({ status: 'in_progress' });
      await expect(service.markTaskReadyForReview(exec, 1)).resolves.toEqual({
        status: 'ready_for_review',
        review_status: 'pending',
      });
      expect(prisma.sEOTask.update).toHaveBeenCalledWith({
        where: { id: 1 },
        data: { status: 'ready_for_review', review_status: 'pending' },
      });
      expect(prisma.sEOTaskTimeline.create.mock.calls[0][0].data.action).toBe(
        'Marked Ready for Review',
      );
    });

    it('managers still approve and reject through review; executives cannot', async () => {
      setup({ status: 'ready_for_review' });
      await expect(service.reviewTask(exec, 1, 'approve')).rejects.toThrow(
        ForbiddenException,
      );
      await expect(service.reviewTask(manager, 1, 'approve')).resolves.toEqual({
        status: 'completed',
        review_status: 'approved',
      });
      await expect(
        service.reviewTask(manager, 1, 'reject', 'redo'),
      ).resolves.toEqual({
        status: 'in_progress',
        review_status: 'rejected',
      });
    });
  });
});
