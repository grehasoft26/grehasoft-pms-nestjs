import { BadRequestException, NotFoundException } from '@nestjs/common';
import { SeoReportsService } from './seo-reports.service';
import { SEO_CLIENT_SELECT } from '../seo/seo.service';

/**
 * Phase 5.6 (LOW-A): every SEO report query loads the client relation with SEO_CLIENT_SELECT (id,
 * name, company_name), so report responses never carry the client's email, phone, GST number,
 * address, status or timestamps. client_name/company_name (UI and PDF) are unchanged.
 */
const FULL_CLIENT = {
  id: 1,
  name: 'Client A',
  company_name: 'Client A Ltd',
  email: 'contact@a.test',
  phone: '+91-0000-1',
  gst_no: 'GST1',
  address: '1 Private Road',
  status: 'active',
  created_at: new Date('2026-01-01T00:00:00Z'),
  updated_at: new Date('2026-01-01T00:00:00Z'),
  deleted_at: null,
};
const REPORT = {
  id: 9,
  client_id: 1,
  website_id: 3,
  report_month: '2026-11',
  status: 'draft',
  pdf_file_path: null,
};
const WEBSITE = {
  id: 3,
  client_id: 1,
  website_name: 'site.test',
  domain_url: 'https://site.test',
};

/** The report row Prisma would return for `args`: the client relation shaped by its select. */
const withRelations = (args: any = {}, row: any = REPORT) => {
  const out: any = { ...row };
  const clientSpec = args.include?.client;
  if (clientSpec) {
    out.client =
      clientSpec === true
        ? { ...FULL_CLIENT }
        : Object.fromEntries(
            Object.keys(clientSpec.select).map((k) => [
              k,
              (FULL_CLIENT as any)[k],
            ]),
          );
  }
  if (args.include?.website) out.website = { ...WEBSITE };
  return out;
};

const buildPrisma = (report: any = REPORT) => ({
  client: {
    findUnique: jest.fn(async () => ({ ...FULL_CLIENT })),
    findFirst: jest.fn(async ({ where }: any) =>
      where.id === 1 ? { id: 1 } : null,
    ),
    findMany: jest.fn(async () => []),
  },
  sEOWebsite: { findUnique: jest.fn(async () => ({ ...WEBSITE })) },
  sEOReport: {
    count: jest.fn(async () => 1),
    findFirst: jest.fn(async () => null),
    findMany: jest.fn(async (args: any) => [withRelations(args, report)]),
    findUnique: jest.fn(async (args: any) => withRelations(args, report)),
    create: jest.fn(async (args: any) =>
      withRelations(args, { ...report, ...args.data }),
    ),
    update: jest.fn(async (args: any) =>
      withRelations(args, { ...report, ...args.data }),
    ),
  },
});

const manager = { id: 2, role: { name: 'SEO_MANAGER' } };
const clientUser = { id: 50, client_id: 1, role: { name: 'CLIENT' } };
const CLIENT_KEYS = ['company_name', 'id', 'name'];
const SENSITIVE = /contact@a\.test|\+91-0000|GST1|Private Road/;

describe('SEO report client fields (Phase 5.6, LOW-A)', () => {
  const expectMinimalClient = (formatted: any) => {
    expect(Object.keys(formatted.client).sort()).toEqual(CLIENT_KEYS);
    expect(formatted.client).toEqual({
      id: 1,
      name: 'Client A',
      company_name: 'Client A Ltd',
    });
    expect(formatted.client_name).toBe('Client A');
    expect(formatted.company_name).toBe('Client A Ltd');
    expect(JSON.stringify(formatted)).not.toMatch(SENSITIVE);
  };
  const clientIncludeOf = (mock: jest.Mock, call = 0) =>
    mock.mock.calls[call][0].include.client;

  it('SEO_CLIENT_SELECT is the label only', () => {
    expect(SEO_CLIENT_SELECT).toEqual({
      id: true,
      name: true,
      company_name: true,
    });
  });

  it('create', async () => {
    const prisma = buildPrisma();
    const service = new SeoReportsService(prisma as any, {} as any);
    const created = await service.create(manager, {
      client_id: 1,
      website_id: 3,
      report_month: '2026-11',
      period_start_date: '2026-11-01',
      period_end_date: '2026-11-30',
    } as any);
    expect(clientIncludeOf(prisma.sEOReport.create)).toEqual({
      select: SEO_CLIENT_SELECT,
    });
    expectMinimalClient(created);
  });

  it('list (staff and CLIENT) and detail', async () => {
    for (const user of [manager, clientUser]) {
      const report =
        user === clientUser ? { ...REPORT, status: 'published' } : REPORT;
      const prisma = buildPrisma(report);
      const service = new SeoReportsService(prisma as any, {} as any);
      const list: any = await service.findAll(user, {});
      expect(clientIncludeOf(prisma.sEOReport.findMany)).toEqual({
        select: SEO_CLIENT_SELECT,
      });
      expectMinimalClient(list.results[0]);
      const detail = await service.findOne(9, user);
      expect(clientIncludeOf(prisma.sEOReport.findUnique)).toEqual({
        select: SEO_CLIENT_SELECT,
      });
      expectMinimalClient(detail);
    }
  });

  it('update', async () => {
    const prisma = buildPrisma();
    const service = new SeoReportsService(prisma as any, {} as any);
    const updated = await service.update(9, manager, {
      report_title: 'New title',
    } as any);
    expect(clientIncludeOf(prisma.sEOReport.update)).toEqual({
      select: SEO_CLIENT_SELECT,
    });
    expectMinimalClient(updated);
  });

  it('PDF generation and download load the label only', async () => {
    // Generation: the report is loaded (then refused as not approved, before any file is written)
    const prisma = buildPrisma();
    const service = new SeoReportsService(prisma as any, {} as any);
    await expect(service.generatePdf(9, manager)).rejects.toThrow(
      BadRequestException,
    );
    expect(clientIncludeOf(prisma.sEOReport.findUnique)).toEqual({
      select: SEO_CLIENT_SELECT,
    });

    // Download: the access check runs on the loaded report (then "not generated yet")
    const prisma2 = buildPrisma({ ...REPORT, status: 'published' });
    const service2 = new SeoReportsService(prisma2 as any, {} as any);
    await expect(service2.getReportPdf(9, clientUser)).rejects.toThrow(
      NotFoundException,
    );
    expect(clientIncludeOf(prisma2.sEOReport.findUnique)).toEqual({
      select: SEO_CLIENT_SELECT,
    });
  });

  it('the PDF payload keeps the company label the generator prints', () => {
    const service = new SeoReportsService({} as any, {} as any);
    const payload: any = service.formatReport(
      withRelations({
        include: { client: { select: SEO_CLIENT_SELECT }, website: true },
      }),
    );
    expect(payload.company_name || payload.client_name).toBe('Client A Ltd');
    expect(payload.domain_url).toBe('https://site.test');
    expect(JSON.stringify(payload)).not.toMatch(SENSITIVE);
  });
});
