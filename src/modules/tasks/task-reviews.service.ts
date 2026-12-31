import { Injectable, NotFoundException, ForbiddenException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../core/prisma.service';
import { canAccessProject, canReviewTasks, isClientUser, projectScopeFor } from '../../core/utils/project-scope.util';
import { hasAnyRole, hasRole } from '../../core/utils/role-access.util';

/**
 * The LABEL a review is recorded under (task_reviews.reviewed_by_role, enum ReviewerRole: ADMIN | PM),
 * decided the same way for every request whatever order the roles were assigned in: the
 * highest-ranked active role wins.
 * RBAC Phase 6.4: this no longer decides WHO may review (that is the REVIEW_TASKS permission, see
 * canReviewTasks). It only keeps the stored label values unchanged; reviewLabelFor gives reviewers
 * without one of these roles (e.g. a custom role holding REVIEW_TASKS) the 'PM' label.
 *   1. SUPER_ADMIN or ADMIN    → 'ADMIN'
 *   2. PROJECT_MANAGER         → 'PM'
 *   3. is_superuser (no role above) → 'ADMIN'
 *   otherwise null (may not review)
 * Single-role users get the same value as before (is_superuser only decided it when the role
 * itself was not one of the three, so is_superuser + PROJECT_MANAGER stays 'PM').
 */
export function reviewerRoleFor(user: any): 'ADMIN' | 'PM' | null {
  const isAdmin = hasAnyRole(user, ['SUPER_ADMIN', 'ADMIN']);
  const isProjectManager = hasRole(user, 'PROJECT_MANAGER');
  // Values of the ReviewedByRole enum (not role names)
  if (isAdmin) return 'ADMIN';
  if (isProjectManager) return 'PM';
  return user?.is_superuser ? 'ADMIN' : null;
}

/** Stored label for a user already allowed to review (REVIEW_TASKS): reviewerRoleFor, or 'PM' for any other reviewer. */
export function reviewLabelFor(user: any): 'ADMIN' | 'PM' {
  return reviewerRoleFor(user) ?? 'PM';
}

@Injectable()
export class TaskReviewsService {
  constructor(private readonly prisma: PrismaService) {}

  private formatReview(r: any) {
    if (!r) return null;
    return {
      id: r.id,
      task_file: r.task_file_id,
      reviewer: r.reviewer_id,
      reviewer_name: r.reviewer ? r.reviewer.name || r.reviewer.username : 'Reviewer',
      reviewed_by_role: r.reviewed_by_role,
      review_version: r.review_version,
      comments: r.comments,
      status: r.status,
      reviewed_at: r.reviewed_at ? r.reviewed_at.toISOString() : null,
    };
  }

  async findAll(user: any, query: { task?: string }) {
    if (isClientUser(user)) {
      return [];
    }

    const where: any = {};
    const taskFileWhere: any = {};
    if (query.task) taskFileWhere.task_id = Number(query.task);
    // Reviews of files in projects inside the caller's scope (previously every review)
    const scope = await projectScopeFor(this.prisma, user);
    if (scope) taskFileWhere.task = { project: scope };
    if (Object.keys(taskFileWhere).length) where.task_file = taskFileWhere;

    const reviews = await this.prisma.taskReview.findMany({
      where,
      include: { reviewer: true },
      orderBy: { id: 'desc' },
    });

    return reviews.map((r) => this.formatReview(r));
  }

  /** The reviewed file's project must be inside the caller's scope; 404 otherwise. */
  private async assertFileInScope(user: any, taskFileId: number, message: string) {
    const file = await this.prisma.taskFile.findFirst({
      where: { id: taskFileId, deleted_at: null },
      select: { task: { select: { project_id: true } } },
    });
    if (!file?.task || !(await canAccessProject(this.prisma, user, file.task.project_id))) {
      throw new NotFoundException(message);
    }
  }

  async findOne(id: number, user: any) {
    const review = await this.prisma.taskReview.findUnique({
      where: { id },
      include: { reviewer: true },
    });
    if (!review) throw new NotFoundException('Task review not found');
    await this.assertFileInScope(user, review.task_file_id, 'Task review not found');
    return this.formatReview(review);
  }

  async create(user: any, body: any) {
    if (isClientUser(user)) {
      throw new ForbiddenException('Clients do not have permission to modify task reviews.');
    }

    // RBAC Phase 6.4: eligibility is the REVIEW_TASKS permission (any active role, or a super admin),
    // no longer the SUPER_ADMIN / ADMIN / PROJECT_MANAGER role names. The route still needs MANAGE_PROJECTS.
    if (!canReviewTasks(user)) {
      throw new ForbiddenException('You do not have permission to review task files.');
    }
    const reviewedByRole = reviewLabelFor(user);

    const taskFileId = Number(body.task_file || body.task_file_id);
    await this.assertFileInScope(user, taskFileId, 'Task file not found');
    const existingApproved = await this.prisma.taskReview.findFirst({
      where: { task_file_id: taskFileId, status: 'approved' },
    });

    if (existingApproved) {
      throw new BadRequestException({ non_field_errors: ['This file is already approved and locked.'] });
    }

    const existingCount = await this.prisma.taskReview.count({
      where: { task_file_id: taskFileId },
    });

    const review = await this.prisma.taskReview.create({
      data: {
        task_file_id: taskFileId,
        reviewer_id: user.id,
        reviewed_by_role: reviewedByRole as any,
        review_version: existingCount + 1,
        comments: body.comments || '',
        status: body.status,
      },
      include: { reviewer: true },
    });

    return this.formatReview(review);
  }

  async update(id: number, user: any, body: any) {
    const existing = await this.prisma.taskReview.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Task review not found');
    await this.assertFileInScope(user, existing.task_file_id, 'Task review not found');

    if (existing.reviewer_id !== user.id && !user.is_superuser) {
      throw new ForbiddenException('You can edit only your own review.');
    }

    const updated = await this.prisma.taskReview.update({
      where: { id },
      data: {
        comments: body.comments !== undefined ? body.comments : existing.comments,
        status: body.status !== undefined ? body.status : existing.status,
      },
      include: { reviewer: true },
    });

    return this.formatReview(updated);
  }

  async remove(id: number, user: any) {
    const existing = await this.prisma.taskReview.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Task review not found');
    await this.assertFileInScope(user, existing.task_file_id, 'Task review not found');

    if (existing.reviewer_id !== user.id && !user.is_superuser) {
      throw new ForbiddenException('You can delete only your own review.');
    }

    await this.prisma.taskReview.delete({ where: { id } });
    return null;
  }
}
