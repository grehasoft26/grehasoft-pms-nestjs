import { SetMetadata } from '@nestjs/common';

export const CLIENT_ACCESS_KEY = 'clientAccess';

/**
 * Marks a route used by the client portal whose service limits CLIENT users to their own
 * client's records. CLIENT users may call such a route without holding its @Permissions.
 * Without this marker, a route with @Permissions is closed to CLIENT users, even if the CLIENT role
 * holds the permission (RBAC Phase 6.1); routes without @Permissions are unaffected.
 * Only add it after confirming the service scopes CLIENT callers.
 */
export const ClientAccess = () => SetMetadata(CLIENT_ACCESS_KEY, true);
