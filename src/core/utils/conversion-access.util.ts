import { ForbiddenException } from '@nestjs/common';
import { CONVERSION_REQUIRED_PERMISSIONS } from './permission-catalog';
import { hasAllEffectivePermissions } from './role-access.util';

/**
 * Lead / proposal conversion (RBAC Phase 6.7): creates a client (when needed) and a project, so the user needs
 * BOTH MANAGE_CLIENTS and MANAGE_PROJECTS, in addition to the route's lead/proposal permission (PermissionsGuard)
 * and the record scope checked by the service. Super admins pass; CLIENT users never hold staff permissions.
 */
export const canConvertToClientProject = (user: unknown): boolean =>
  hasAllEffectivePermissions(user as any, CONVERSION_REQUIRED_PERMISSIONS);

/** Same 403 message as PermissionsGuard. */
export function assertCanConvertToClientProject(user: unknown): void {
  if (!canConvertToClientProject(user)) {
    throw new ForbiddenException('You do not have permission to perform this action.');
  }
}
