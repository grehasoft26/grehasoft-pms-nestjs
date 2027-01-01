import { BadRequestException } from '@nestjs/common';
import { AccountInactiveException, accountStatusData, isAccountActive, requestedAccountActive } from './account-status.util';

describe('account status: one rule for users.status and users.is_active', () => {
  it('an account is active only when both columns say so; anything missing or contradictory is not active', () => {
    expect(isAccountActive({ status: 'active', is_active: true })).toBe(true);
    for (const user of [
      { status: 'inactive', is_active: false },
      { status: 'inactive', is_active: true },
      { status: 'active', is_active: false },
      { status: 'active' },
      { is_active: true },
      {},
      null,
      undefined,
    ]) {
      expect(isAccountActive(user)).toBe(false);
    }
  });

  it('both columns are always written together', () => {
    expect(accountStatusData(true)).toEqual({ status: 'active', is_active: true });
    expect(accountStatusData(false)).toEqual({ status: 'inactive', is_active: false });
  });

  it('a request may use either field, or both when they agree', () => {
    expect(requestedAccountActive({})).toBeUndefined();
    expect(requestedAccountActive({ status: 'active' })).toBe(true);
    expect(requestedAccountActive({ status: 'inactive' })).toBe(false);
    expect(requestedAccountActive({ is_active: true })).toBe(true);
    expect(requestedAccountActive({ is_active: false })).toBe(false);
    expect(requestedAccountActive({ status: 'inactive', is_active: false })).toBe(false);
  });

  it('contradictory or unknown values are a 400', () => {
    for (const body of [
      { status: 'active', is_active: false },
      { status: 'inactive', is_active: true },
      { status: 'suspended' },
      { status: null },
      { status: '' },
      { is_active: 'false' },
      { is_active: 0 },
      { is_active: null },
    ]) {
      expect(() => requestedAccountActive(body)).toThrow(BadRequestException);
    }
  });

  it('the error is a 401 with a stable code', () => {
    const error = new AccountInactiveException();
    expect(error.getStatus()).toBe(401);
    expect(error.getResponse()).toEqual({
      statusCode: 401, error: 'Unauthorized', code: 'ACCOUNT_INACTIVE', message: 'Your account is inactive. Please contact your administrator.',
    });
  });
});
