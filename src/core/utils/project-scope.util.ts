import { hasEffectivePermission, isClientUser, isSuperAdmin } from './role-access.util';
import { resolveClientForUser } from './client-scope.util';

// Re-exported: the one multi-role-aware CLIENT check (role-access.util)
export { isClientUser };

/**
 * Record-level project scope shared by the project and task modules.
 *
 * - Super admins (active SUPER_ADMIN role or is_superuser): every project.
 * - CLIENT users: projects of their own client (users.client_id, see resolveClientForUser).
 * - Everyone else: projects they are a member of, manage (project_manager_id) or created.
 *   This is the definition the task-files list and the team-member dashboard already used.
 *
 * Holding MANAGE_PROJECTS / MANAGE_TASKS / MANAGE_ALL_PROJECT_TASKS / MODERATE_TASK_* / REVIEW_TASKS
 * (or any role) does not widen the scope; those only decide what a user may do inside projects they
 * can access.
 */

/** Matches no rows (Prisma treats `in: []` as always false). */
export const NO_PROJECTS = { id: { in: [] as number[] } };

/*
 * Task manager powers (RBAC Phase 6.4). They replaced the SUPER_ADMIN / ADMIN / PROJECT_MANAGER
 * role-name rule (isProjectManagerRole): each power is now its own permission, from any active role
 * (built-in or custom), plus the super-admin system bypass. None of them widens project scope: every
 * caller checks the project scope above first.
 */

/** Edit any field of any task (incl. assignees and board order) and delete tasks: MANAGE_ALL_PROJECT_TASKS. */
export function canManageAllProjectTasks(user: any): boolean {
  return hasEffectivePermission(user, 'MANAGE_ALL_PROJECT_TASKS');
}

/** Edit or delete other users' task comments: MODERATE_TASK_COMMENTS. */
export function canModerateTaskComments(user: any): boolean {
  return hasEffectivePermission(user, 'MODERATE_TASK_COMMENTS');
}

/** Delete task files uploaded by other users: MODERATE_TASK_FILES. */
export function canModerateTaskFiles(user: any): boolean {
  return hasEffectivePermission(user, 'MODERATE_TASK_FILES');
}

/** Review (approve / request changes on) task files: REVIEW_TASKS. */
export function canReviewTasks(user: any): boolean {
  return hasEffectivePermission(user, 'REVIEW_TASKS');
}

/** Project `where` fragment for staff (non-client) users; null means unrestricted. */
export function staffProjectScope(user: any): Record<string, any> | null {
  if (isSuperAdmin(user)) return null;
  if (!user?.id) return NO_PROJECTS;
  return {
    OR: [
      { members: { some: { user_id: user.id } } },
      { project_manager_id: user.id },
      { created_by_id: user.id },
    ],
  };
}

/** Project `where` fragment for any user; null means unrestricted. */
export async function projectScopeFor(prisma: any, user: any): Promise<Record<string, any> | null> {
  if (isClientUser(user)) {
    const client = await resolveClientForUser(prisma, user);
    return client ? { client_id: client.id } : NO_PROJECTS;
  }
  return staffProjectScope(user);
}

/** True when the (non-deleted) project exists and is inside the user's scope. */
export async function canAccessProject(prisma: any, user: any, projectId: unknown): Promise<boolean> {
  const id = Number(projectId);
  if (!Number.isInteger(id) || id <= 0) return false;
  const scope = await projectScopeFor(prisma, user);
  const count = await prisma.project.count({ where: { id, deleted_at: null, ...(scope ? { AND: [scope] } : {}) } });
  return count > 0;
}
