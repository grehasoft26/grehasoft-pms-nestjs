import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';

/** Character classes of generated temporary passwords (no look-alike characters such as 0/O, 1/l/I). */
const TEMP_PASSWORD_CLASSES = [
  'ABCDEFGHJKLMNPQRSTUVWXYZ',
  'abcdefghijkmnopqrstuvwxyz',
  '23456789',
  '!@#$%^&*-_=+?',
] as const;
export const TEMP_PASSWORD_LENGTH = 16;

export class PasswordUtil {
  /**
   * A temporary password from the operating system's CSPRNG (crypto.randomInt, no modulo bias):
   * TEMP_PASSWORD_LENGTH characters with at least one upper-case letter, lower-case letter, digit and
   * symbol (the guarantee the previous `+ 'A1!'` suffix gave), in a random order. About 95 bits of
   * entropy. Never logged or returned by this utility's callers.
   */
  static generateTemporaryPassword(length: number = TEMP_PASSWORD_LENGTH): string {
    if (!Number.isInteger(length) || length < TEMP_PASSWORD_CLASSES.length) {
      throw new Error(`Temporary passwords need at least ${TEMP_PASSWORD_CLASSES.length} characters.`);
    }
    const all = TEMP_PASSWORD_CLASSES.join('');
    const pick = (alphabet: string) => alphabet[crypto.randomInt(alphabet.length)];
    const chars = TEMP_PASSWORD_CLASSES.map(pick);
    while (chars.length < length) chars.push(pick(all));
    // Fisher-Yates shuffle so the guaranteed characters are not at fixed positions
    for (let i = chars.length - 1; i > 0; i--) {
      const j = crypto.randomInt(i + 1);
      [chars[i], chars[j]] = [chars[j], chars[i]];
    }
    return chars.join('');
  }

  /**
   * Hash a plain password using bcrypt (10 rounds)
   */
  static async hashPassword(password: string): Promise<string> {
    const salt = await bcrypt.genSalt(10);
    return bcrypt.hash(password, salt);
  }

  /**
   * Verify a password against either bcrypt or Django pbkdf2_sha256 hash
   */
  static async verifyPassword(plainPassword: string, storedHash: string): Promise<boolean> {
    if (!storedHash || !plainPassword) return false;

    // Check if Django pbkdf2_sha256 format: pbkdf2_sha256$iterations$salt$hash
    if (storedHash.startsWith('pbkdf2_sha256$')) {
      const parts = storedHash.split('$');
      if (parts.length === 4) {
        const iterations = parseInt(parts[1], 10);
        const salt = parts[2];
        const expectedHash = parts[3];

        const derivedKey = crypto.pbkdf2Sync(
          plainPassword,
          salt,
          iterations,
          32,
          'sha256',
        );
        const derivedHashBase64 = derivedKey.toString('base64');
        return derivedHashBase64 === expectedHash;
      }
    }

    // Standard bcrypt verification
    try {
      return await bcrypt.compare(plainPassword, storedHash);
    } catch {
      return false;
    }
  }
}
