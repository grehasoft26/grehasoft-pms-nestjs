import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { BackupsService } from './backups.service';
import { PrismaService } from '../../core/prisma.service';
import { PdfService } from '../../core/pdf.service';

/**
 * Employee Code after a FULL restore: a dump made before Employee Codes recreates `users` without
 * employee_code. The column and its unique index are added back and the approved 2026 rule is re-applied.
 */
describe('BackupsService: users.employee_code after a FULL restore', () => {
  let service: BackupsService;
  let statements: string[];
  let columnCount: number;
  const prisma: any = { $queryRaw: jest.fn(), $executeRaw: jest.fn() };

  beforeEach(async () => {
    jest.clearAllMocks();
    statements = [];
    prisma.$queryRaw.mockImplementation(async () => [{ n: BigInt(columnCount) }]);
    prisma.$executeRaw.mockImplementation(async (strings: TemplateStringsArray) => {
      statements.push(strings.join('?').replace(/\s+/g, ' ').trim());
      return statements.length === 3 ? 7 : 0;
    });
    const module = await Test.createTestingModule({
      providers: [BackupsService, { provide: PrismaService, useValue: prisma }, { provide: PdfService, useValue: {} }],
    }).compile();
    service = module.get(BackupsService);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  it('dump with the column: nothing is changed', async () => {
    columnCount = 1;
    const result = await (service as any).ensureEmployeeCodeColumnAfterFullRestore();
    expect(result).toEqual({ column_added: false, backfilled_2026_codes: 0 });
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('older dump: adds the column and unique index, then restores 2026 staff codes only', async () => {
    columnCount = 0;
    const result = await (service as any).ensureEmployeeCodeColumnAfterFullRestore();
    expect(result).toEqual({ column_added: true, backfilled_2026_codes: 7 });
    expect(statements[0]).toBe('ALTER TABLE users ADD COLUMN employee_code VARCHAR(20) NULL');
    expect(statements[1]).toBe('CREATE UNIQUE INDEX users_employee_code_key ON users(employee_code)');
    const backfill = statements[2];
    expect(backfill).toContain("CONCAT('GS-26-', IF(u.id < 1000, LPAD(u.id, 3, '0'), u.id))");
    expect(backfill).toContain("u.joining_date >= '2026-01-01' AND u.joining_date < '2027-01-01'");
    expect(backfill).toContain("r.name <> 'CLIENT'");
    expect(backfill).toContain("cr.name = 'CLIENT'");
    expect(backfill).toContain('u.employee_code IS NULL');
  });
});
