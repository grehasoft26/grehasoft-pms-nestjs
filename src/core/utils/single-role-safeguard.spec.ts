import * as fs from 'fs';
import * as path from 'path';

/**
 * Multi-role safeguard (Phase 3). Authorization must look at ALL of a user's roles, through
 * role-access.util (isClientUser, hasRole, hasAnyRole, isTeamMemberOnly, isSuperAdmin, ...) or
 * the user_roles filters in user-roles.util. This test fails when backend code (not tests)
 * reads the primary role's name directly, compares a role name directly, or filters users by
 * their primary role in a Prisma query. Each exception below says why it is allowed, and an
 * exception that no longer matches anything fails too, so the list cannot go stale.
 */
const SRC = path.resolve(__dirname, '..', '..');
const ROLE_NAMES = 'SUPER_ADMIN|ADMIN|PROJECT_MANAGER|TEAM_MEMBER|SALES_MANAGER|SALES_EXECUTIVE|CLIENT|SEO_MANAGER|SEO_EXECUTIVE';

type Rule = { id: string; pattern: RegExp; allowed: Record<string, string> };

const RULES: Rule[] = [
  {
    id: 'reads the primary role name (user.role.name / user.role?.name)',
    pattern: /\.role\??\.name\b/,
    allowed: {
      'modules/users/user.serializer.ts': 'API field role_name is the primary role by design',
    },
  },
  {
    id: 'roleName variable (primary role name copied for comparison)',
    pattern: /\broleName\b/,
    allowed: {
      'core/utils/role-access.util.ts': 'the central resolver',
    },
  },
  {
    id: 'role_name (serialized primary role name)',
    pattern: /\brole_name\b/,
    allowed: {
      'core/utils/role-access.util.ts': 'isClientUser fallback for serialized users',
      'modules/users/user.serializer.ts': 'API field role_name is the primary role by design',
      'modules/users/users.service.ts': '?role_name= list filter (matches primary and secondary roles)',
    },
  },
  {
    id: 'Prisma filter on the primary role name (role: { name: ... })',
    // A filter value (object or string literal), not a type annotation such as `role: { name: string }`
    pattern: /role:\s*\{\s*name\s*:\s*[{'"]/,
    allowed: {
      'core/utils/user-roles.util.ts': 'primary-role clause of the multi-role user filters',
      'modules/projects/clients.service.ts': "a client's portal users: CLIENT is exclusive and always the primary role",
      'modules/invoices/invoice-payments.service.ts': 'PUBLIC pseudo-user for signed receipt links (not a database query)',
    },
  },
  {
    id: 'direct comparison with a built-in role name',
    pattern: new RegExp(`[!=]==\\s*'(${ROLE_NAMES})'|'(${ROLE_NAMES})'\\s*[!=]==`),
    allowed: {
      'core/utils/user-roles.util.ts': 'excludes CLIENT from secondary-role filters',
      'modules/users/users.service.ts': "?role=PROJECT_MANAGER list filter (compares the query parameter, not a user's role)",
    },
  },
  {
    id: 'comparison with role_id (primary role only)',
    pattern: /\brole_id\b[^;]*[!=]==|[!=]==[^;]*\brole_id\b/,
    allowed: {
      'modules/users/users.service.ts': 'role-change request compares the requested primary role with the current one',
    },
  },
];

const sourceFiles = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts') ? [full] : [];
  });

/** Code only: drop // line comments and block-comment lines (comments may describe old checks). */
const codeLines = (file: string) =>
  fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .map((line, i) => ({ n: i + 1, text: line.replace(/\/\/.*$/, '') }))
    .filter(({ text }) => !/^\s*(\*|\/\*)/.test(text));

describe('multi-role safeguard: no direct single-role checks in backend code', () => {
  const files = sourceFiles(SRC).map((full) => ({ full, rel: path.relative(SRC, full).split(path.sep).join('/') }));

  it('scans the backend sources', () => {
    expect(files.length).toBeGreaterThan(100);
    expect(files.some((f) => f.rel === 'core/utils/role-access.util.ts')).toBe(true);
  });

  describe.each(RULES)('$id', (rule) => {
    const hits = files.flatMap(({ full, rel }) =>
      codeLines(full)
        .filter(({ text }) => rule.pattern.test(text))
        .map(({ n, text }) => ({ rel, where: `${rel}:${n}  ${text.trim()}` })),
    );

    it('appears only in the allowed files (use role-access.util / user-roles.util instead)', () => {
      expect(hits.filter((hit) => !(hit.rel in rule.allowed)).map((hit) => hit.where)).toEqual([]);
    });

    it('every allowed exception is still needed', () => {
      const stale = Object.keys(rule.allowed).filter((rel) => !hits.some((hit) => hit.rel === rel));
      expect(stale).toEqual([]);
    });
  });

  it('detects the old patterns (self-check)', () => {
    const samples = [
      "if (user.role?.name === 'CLIENT') {",
      'const roleName = user.role?.name;',
      "const isAdmin = user?.role?.name === 'ADMIN';",
      "where: { role: { name: 'SEO_EXECUTIVE' } },",
      "if ('TEAM_MEMBER' === name) {",
      'const own = reqUser.role_id === role.id;',
    ];
    for (const sample of samples) expect(RULES.some((rule) => rule.pattern.test(sample))).toBe(true);
  });
});
