import { BadRequestException, UnauthorizedException } from '@nestjs/common';

/**
 * Whether a user account may be used: the one rule for login, token refresh and every request.
 *
 * `users` stores it twice: `status` ('active' | 'inactive', shown and edited on the Users page) and
 * `is_active` (edited by the client portal account switch, read by many lists). Every write sets both
 * (accountStatusData), and an account counts as active only when both say so, so a row where they
 * disagree is refused rather than let in. Deleted users (deleted_at) are handled by the callers'
 * queries and are never reported as inactive.
 */
export const ACCOUNT_INACTIVE = 'ACCOUNT_INACTIVE';
export const ACCOUNT_INACTIVE_MESSAGE = 'Your account is inactive. Please contact your administrator.';

export function isAccountActive(user: { status?: unknown; is_active?: unknown } | null | undefined): boolean {
  return !!user && user.is_active === true && user.status === 'active';
}

/**
 * 401 with code ACCOUNT_INACTIVE. Only for callers who proved who they are (correct password, or a
 * valid token): anyone else gets the usual invalid-credentials answer and learns nothing about the account.
 */
export class AccountInactiveException extends UnauthorizedException {
  constructor() {
    super({ statusCode: 401, error: 'Unauthorized', code: ACCOUNT_INACTIVE, message: ACCOUNT_INACTIVE_MESSAGE });
  }
}

/** Both columns for an account state; always written together. */
export function accountStatusData(active: boolean): { status: 'active' | 'inactive'; is_active: boolean } {
  return { status: active ? 'active' : 'inactive', is_active: active };
}

/**
 * The account state a create/update request asks for through `status`, `is_active` or both; undefined
 * when neither is sent. Values that are not valid, or that contradict each other, are a 400.
 */
export function requestedAccountActive(body: { status?: unknown; is_active?: unknown }): boolean | undefined {
  const { status, is_active: isActive } = body;
  if (status !== undefined && status !== 'active' && status !== 'inactive') {
    throw new BadRequestException({ status: 'Status must be active or inactive.' });
  }
  if (isActive !== undefined && typeof isActive !== 'boolean') {
    throw new BadRequestException({ is_active: 'is_active must be true or false.' });
  }
  if (status === undefined) return isActive as boolean | undefined;
  const active = status === 'active';
  if (isActive !== undefined && isActive !== active) {
    throw new BadRequestException({ status: 'status and is_active contradict each other. Send one of them, or the same state in both.' });
  }
  return active;
}
