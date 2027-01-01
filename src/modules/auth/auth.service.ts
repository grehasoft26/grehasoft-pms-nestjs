import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../../core/prisma.service';
import { AccountInactiveException, isAccountActive } from '../../core/utils/account-status.util';
import { PasswordUtil } from '../../core/utils/password.util';
import { DEACTIVATED_ROLE_MESSAGE, USER_ROLES_INCLUDE, applyRoleStatus } from '../../core/utils/role-access.util';
import { formatUserResponse } from '../users/user.serializer';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
  ) {}

  async login(credentials: { username?: string; password?: string }) {
    const { username, password } = credentials;
    if (!username || !password) {
      throw new UnauthorizedException('Username and password are required.');
    }

    const user = await this.prisma.user.findFirst({
      where: {
        username,
        deleted_at: null,
      },
      include: {
        role: true,
        department: true,
        client: true,
        ...USER_ROLES_INCLUDE,
      },
    });

    if (!user) {
      throw new UnauthorizedException('No active account found with the given credentials');
    }

    const isValidPassword = await PasswordUtil.verifyPassword(password, user.password);
    if (!isValidPassword) {
      throw new UnauthorizedException('No active account found with the given credentials');
    }

    // Only after the password: a wrong password never reveals that an account exists or is inactive
    if (!isAccountActive(user)) {
      throw new AccountInactiveException();
    }

    // Same rule as JwtStrategy: no tokens for users on a soft-deleted role
    if (!applyRoleStatus(user)) {
      throw new UnauthorizedException(DEACTIVATED_ROLE_MESSAGE);
    }

    // Update last_login
    const now = new Date();
    await this.prisma.user.update({
      where: { id: user.id },
      data: { last_login: now },
    });

    user.last_login = now;

    const payload = {
      sub: user.id,
      username: user.username,
      email: user.email,
    };

    const access = this.jwtService.sign(payload, { expiresIn: '1d' });
    const refresh = this.jwtService.sign(payload, { expiresIn: '7d' });

    return {
      access,
      refresh,
      user: formatUserResponse(user),
    };
  }

  async refreshToken(refreshToken: string) {
    if (!refreshToken) {
      throw new UnauthorizedException('Refresh token is required');
    }

    try {
      const payload = this.jwtService.verify(refreshToken);
      const userId = Number(payload.sub || payload.user_id || payload.id);

      const found = await this.prisma.user.findFirst({
        where: { id: userId, deleted_at: null },
        // Primary role only: refresh just checks it before issuing a token; JwtStrategy resolves
        // every assigned role on each request
        include: { role: true },
      });

      if (!found) {
        throw new UnauthorizedException('User not found');
      }
      if (!isAccountActive(found)) {
        throw new AccountInactiveException();
      }

      // Same rule as JwtStrategy: users still assigned to a soft-deleted role get no new token
      // (is_superuser keeps access). Previously a token was issued that every request then refused.
      const user = applyRoleStatus(found);
      if (!user) {
        throw new UnauthorizedException(DEACTIVATED_ROLE_MESSAGE);
      }

      const newPayload = {
        sub: user.id,
        username: user.username,
        email: user.email,
      };

      const access = this.jwtService.sign(newPayload, { expiresIn: '1d' });
      return { access };
    } catch (error) {
      if (error instanceof AccountInactiveException) throw error;
      throw new UnauthorizedException('Invalid or expired refresh token');
    }
  }
}
