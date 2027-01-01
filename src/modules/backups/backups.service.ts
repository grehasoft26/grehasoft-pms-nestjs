import {
  Injectable,
  Logger,
  NotFoundException,
  ConflictException,
  BadRequestException,
  ForbiddenException,
  InternalServerErrorException,
} from '@nestjs/common';
import { PrismaService } from '../../core/prisma.service';
import { PdfService } from '../../core/pdf.service';
import { GenerateBackupDto } from './dto/generate-backup.dto';
import { BackupCategory } from './enums/backup-category.enum';
import { RestorePreviewDto } from './dto/restore-preview.dto';
import { TriggerRestoreDto, ConflictStrategy } from './dto/trigger-restore.dto';
import { BackupRecord, BackupType, BackupStatus, Prisma } from '@prisma/client';
import * as fs from 'fs';
import * as path from 'path';
import * as readline from 'readline';
import { exec, spawn } from 'child_process';
import { promisify } from 'util';
import * as unzipper from 'unzipper';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const archiver = require('archiver');

const execAsync = promisify(exec);

const ENTITY_DISPLAY_NAMES: Record<string, string> = {
  invoices: 'Invoices',
  invoice_items: 'Invoice Items',
  invoice_payments: 'Invoice Payments',
  proposals: 'Proposals',
  proposal_items: 'Proposal Items',
  proposal_templates: 'Proposal Templates',
  proposal_template_versions: 'Proposal Template Versions',
  clients: 'Clients / CRM',
  leads: 'Leads',
  lead_assignments: 'Lead Assignments',
  lead_followups: 'Lead Followups',
  portal_user_audit: 'Portal User Audits',
  projects: 'Projects',
  milestones: 'Milestones',
  project_members: 'Project Members',
  project_activity_logs: 'Project Activity Logs',
  tasks: 'Tasks',
  task_types: 'Task Types',
  task_assignments: 'Task Assignments',
  task_progress: 'Task Progress Updates',
  task_files: 'Task Files & Attachments',
  task_reviews: 'Task Reviews',
  task_comments: 'Task Comments',
  global_activity_logs: 'Global Activity Logs',
  employees: 'Employees',
  hr_documents: 'HR Documents',
  holidays: 'Holidays',
  leave_requests: 'Leave Requests',
  leave_request_history: 'Leave Request History',
  users: 'Team Members',
  user_roles: 'User Role Assignments',
  roles: 'Roles & Permissions',
  departments: 'Departments',
  reminders: 'Reminders',
  servers: 'Servers',
  domains: 'Domains',
  asset_renewals: 'Domain & Server Renewal History',
  website_credentials: 'Website Credentials',
  seo_website: 'SEO Websites',
  seo_keyword: 'SEO Keywords',
  seo_daily_work_log: 'SEO Daily Work Logs',
  seo_daily_work_proof: 'SEO Proof Files',
  seo_daily_work_log_item: 'SEO Work Log Items',
  seo_monthly_target: 'SEO Monthly Targets',
  seo_task: 'SEO Tasks',
  seo_reminder: 'SEO Reminders',
  seo_credential: 'SEO Credentials',
  seo_task_timeline: 'SEO Task Timelines',
  seo_activity_type: 'SEO Activity Types',
  tracking_user_profile: 'Tracking User Profiles',
  tracking_work_session: 'Tracking Work Sessions',
  tracking_activity_log: 'Tracking Activity Logs',
  tracking_app_activity: 'Tracking App Activities',
  tracking_screenshot: 'Tracking Screenshots',
  notifications: 'Notifications',
  client_notifications: 'Client Notifications',
};

/** Entities the backup explorer can open: exactly the data/<name>.json files the exports write. */
const EXPLORER_ENTITIES: readonly string[] = Object.freeze(Object.keys(ENTITY_DISPLAY_NAMES));

/** Outcome of a category restore that finished without failures. */
interface CategoryRestoreResult {
  restored_tables: string[];
  attempted: number;
  restored: number;
  skipped: number;
  failed: number;
}

/**
 * What a FULL restore did to user_roles afterwards (see reconcileUserRolesAfterFullRestore).
 * - 'backup': the dump contained user_roles; its rows were kept, minus rows whose user or role no
 *   longer exists, plus any missing primary-role row.
 * - 'rebuilt_from_primary_role': an older dump without user_roles; every row was replaced by one
 *   row per restored user from users.role_id (no stale rows from before the restore can survive).
 */
interface UserRolesReconciliation {
  source: 'backup' | 'rebuilt_from_primary_role';
  removed_rows: number;
  inserted_primary_rows: number;
  users_with_missing_primary_role: number;
}

/**
 * What a FULL restore did about users.employee_code (see ensureEmployeeCodeColumnAfterFullRestore).
 * column_added is true when the dump predates Employee Codes: the column and its unique index were
 * recreated, and 2026 staff got their codes back by the approved backfill rule (GS-26-<id>).
 */
interface EmployeeCodeRestore {
  column_added: boolean;
  backfilled_2026_codes: number;
}

/** Placeholder sanitizeRecordForSnapshot writes instead of a password; never restored. */
const SNAPSHOT_REDACTED = '[REDACTED]';

/**
 * Fields left out of JSON snapshots and explorer responses entirely (not even a placeholder, so no
 * restore can write one back). servers.password holds credential ciphertext; the SQL dump keeps it
 * for a full restore (keys are never in a backup).
 */
const SNAPSHOT_OMITTED_FIELDS: Readonly<Record<string, readonly string[]>> = {
  servers: ['password'],
};

/**
 * Tables a CATEGORY restore may write for each category: the tables
 * exportCategorySnapshotsAndDocuments exports for it. The reference records it adds for foreign
 * keys (users, roles, departments, task_types, and clients outside CLIENTS) are never restored:
 * users and roles carry passwords and permissions, which need a separate, deliberately authorized
 * workflow. DOCUMENTS has documents only, no tables; CUSTOM has nothing to restore.
 */
const CATEGORY_RESTORE_TABLES: Readonly<Record<Exclude<BackupCategory, BackupCategory.CUSTOM>, readonly string[]>> = {
  [BackupCategory.FINANCE]: [
    'invoices',
    'invoice_items',
    'invoice_payments',
    'proposal_templates',
    'proposal_template_versions',
    'proposals',
    'proposal_items',
  ],
  [BackupCategory.CLIENTS]: ['clients', 'leads', 'lead_assignments', 'lead_followups', 'portal_user_audit'],
  [BackupCategory.OPERATIONS]: [
    'projects',
    'milestones',
    'project_members',
    'project_activity_logs',
    'tasks',
    'task_assignments',
    'task_progress',
    'task_files',
    'task_reviews',
    'task_comments',
  ],
  [BackupCategory.HR]: ['employees', 'hr_documents', 'holidays', 'leave_requests', 'leave_request_history'],
  [BackupCategory.DOCUMENTS]: [],
};

/**
 * Category restore of proposal templates (FINANCE): the columns written per table. Versions are
 * insert-if-missing only (immutable); author references to users missing in the target become NULL.
 */
const PROPOSAL_TEMPLATE_RESTORE_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  proposal_templates: [
    'id',
    'name',
    'service_key',
    'description',
    'crm_services',
    'is_active',
    'archived_at',
    'draft_content',
    'draft_revision',
    'draft_updated_at',
    'draft_updated_by_id',
    'created_by_id',
    'created_at',
    'updated_at',
  ],
  proposal_template_versions: [
    'id',
    'template_id',
    'version_number',
    'schema_version',
    'content',
    'content_sha256',
    'change_notes',
    'published_by_id',
    'published_at',
  ],
};
const PROPOSAL_TEMPLATE_USER_COLUMNS = ['created_by_id', 'draft_updated_by_id', 'published_by_id'] as const;
const PROPOSAL_TEMPLATE_DATE_COLUMNS = new Set(['archived_at', 'draft_updated_at', 'created_at', 'updated_at', 'published_at']);
const PROPOSAL_TEMPLATE_JSON_COLUMNS = new Set(['crm_services', 'draft_content']);

/**
 * Category restore of holidays (HR): the columns written. active_date is restored as backed up (it equals
 * holiday_date for an active holiday and is NULL for a soft-deleted one; holidays_active_date_check enforces this).
 * created_by / updated_by referencing a user missing in the target become NULL (nullable, ON DELETE SET NULL).
 * A row whose date is already taken by a different active holiday in the target fails (unique active_date) and is
 * reported like any other failed row.
 */
const HOLIDAY_RESTORE_COLUMNS: readonly string[] = [
  'id',
  'holiday_date',
  'active_date',
  'name',
  'description',
  'created_by_id',
  'updated_by_id',
  'created_at',
  'updated_at',
  'deleted_at',
];
const HOLIDAY_USER_COLUMNS = ['created_by_id', 'updated_by_id'] as const;
const HOLIDAY_DATE_COLUMNS = new Set(['holiday_date', 'active_date', 'created_at', 'updated_at', 'deleted_at']);

/**
 * Category restore of leave (HR): leave_requests, then leave_request_history. Only the tables' own columns are
 * written. Reviewer, creator and history actor references to a user missing in the target become NULL (nullable,
 * ON DELETE SET NULL). leave_requests.user_id (the employee) is required: a row whose employee is missing fails and
 * is reported, and its history rows then fail too.
 */
const LEAVE_REQUEST_RESTORE_COLUMNS: readonly string[] = [
  'id', 'user_id', 'start_date', 'end_date', 'day_type', 'days', 'reason', 'status', 'source',
  'review_note', 'reviewed_by_id', 'reviewed_at', 'created_by_id', 'created_at', 'updated_at',
];
const LEAVE_HISTORY_RESTORE_COLUMNS: readonly string[] = ['id', 'leave_request_id', 'from_status', 'to_status', 'actor_id', 'note', 'created_at'];

/** Tables restored column by column (see the constants above): columns written, date columns, optional user columns. */
const COLUMN_RESTORE_TABLES: Readonly<Record<string, { columns: readonly string[]; dates: ReadonlySet<string>; users: readonly string[] }>> = {
  holidays: { columns: HOLIDAY_RESTORE_COLUMNS, dates: HOLIDAY_DATE_COLUMNS, users: HOLIDAY_USER_COLUMNS },
  leave_requests: {
    columns: LEAVE_REQUEST_RESTORE_COLUMNS,
    dates: new Set(['start_date', 'end_date', 'reviewed_at', 'created_at', 'updated_at']),
    users: ['reviewed_by_id', 'created_by_id'],
  },
  leave_request_history: { columns: LEAVE_HISTORY_RESTORE_COLUMNS, dates: new Set(['created_at']), users: ['actor_id'] },
};

@Injectable()
export class BackupsService {
  private readonly logger = new Logger(BackupsService.name);
  private readonly mediaRoot = path.resolve(process.cwd(), 'media');

  private getBackupStorageDir(): string {
    const customDir = process.env.BACKUP_STORAGE_DIR;
    if (customDir && customDir.trim() !== '') {
      return path.resolve(customDir.trim());
    }
    return path.resolve(process.cwd(), 'private_storage', 'backups');
  }

  private getTmpDir(): string {
    const customDir = process.env.BACKUP_STORAGE_DIR;
    if (customDir && customDir.trim() !== '') {
      return path.resolve(customDir.trim(), '../tmp');
    }
    return path.resolve(process.cwd(), 'private_storage', 'tmp');
  }

  private getCacheRootDir(): string {
    const customDir = process.env.BACKUP_STORAGE_DIR;
    if (customDir && customDir.trim() !== '') {
      return path.resolve(customDir.trim(), '../cache', 'backups');
    }
    return path.resolve(process.cwd(), 'private_storage', 'cache', 'backups');
  }

  private readonly activeBackupProcesses = new Map<
    number,
    { childProcess?: any; workDir?: string; isCancelled?: boolean }
  >();

  // Restore order (parents first) of the tables in CATEGORY_RESTORE_TABLES
  private readonly categoryTopologicalTables: string[] = [
    'clients',
    'leads',
    'lead_assignments',
    'lead_followups',
    'portal_user_audit',
    'projects',
    'milestones',
    'project_members',
    'project_activity_logs',
    'tasks',
    'task_assignments',
    'task_progress',
    'task_files',
    'task_reviews',
    'task_comments',
    'invoices',
    'invoice_items',
    'invoice_payments',
    // Templates before their versions (FK). Proposals do not reference them: they keep their own snapshot.
    'proposal_templates',
    'proposal_template_versions',
    'proposals',
    'proposal_items',
    'employees',
    'hr_documents',
    // No dependency on other restored tables (only user references, cleared when the user is missing)
    'holidays',
    // The employee must exist in the target (users are not restored); history after its request
    'leave_requests',
    'leave_request_history',
  ];

  constructor(
    private readonly prisma: PrismaService,
    private readonly pdfService: PdfService,
  ) {
    this.ensureDirectoryExists(this.getBackupStorageDir());
    this.ensureDirectoryExists(this.getTmpDir());
    this.ensureDirectoryExists(this.getCacheRootDir());
  }

  private ensureDirectoryExists(dirPath: string): void {
    if (!fs.existsSync(dirPath)) {
      fs.mkdirSync(dirPath, { recursive: true });
    }
  }

  /**
   * Safe URL parser for DATABASE_URL with credential extraction
   */
  private parseDatabaseUrl(): {
    host: string;
    port: string;
    username: string;
    password: string;
    database: string;
  } {
    const dbUrl = process.env.DATABASE_URL;
    if (!dbUrl) {
      throw new InternalServerErrorException('DATABASE_URL environment variable is not defined.');
    }
    try {
      const parsed = new URL(dbUrl);
      return {
        host: parsed.hostname || 'localhost',
        port: parsed.port || '3306',
        username: decodeURIComponent(parsed.username || ''),
        password: decodeURIComponent(parsed.password || ''),
        database: parsed.pathname ? parsed.pathname.replace(/^\//, '') : '',
      };
    } catch (err) {
      throw new InternalServerErrorException('Failed to parse DATABASE_URL.');
    }
  }

  /**
   * Escape literal values safely for MySQL SQL dump output
   */
  private escapeSqlValue(val: any): string {
    if (val === null || val === undefined) {
      return 'NULL';
    }
    if (typeof val === 'number') {
      return String(val);
    }
    if (typeof val === 'bigint') {
      return val.toString();
    }
    if (typeof val === 'boolean') {
      return val ? '1' : '0';
    }
    if (val instanceof Date) {
      return `'${val.toISOString().slice(0, 23).replace('T', ' ')}'`;
    }
    if (typeof val === 'object') {
      val = JSON.stringify(val);
    }

    const str = String(val);
    const escaped = str
      .replace(/\\/g, '\\\\')
      .replace(/'/g, "\\'")
      .replace(/\0/g, '\\0')
      .replace(/\n/g, '\\n')
      .replace(/\r/g, '\\r')
      .replace(/\x1a/g, '\\Z');

    return `'${escaped}'`;
  }

  /**
   * Generate executable INSERT INTO statement for array of records
   */
  private generateTableSql(tableName: string, rows: Record<string, any>[]): string {
    if (!rows || rows.length === 0) {
      return `-- No records exported for ${tableName}\n\n`;
    }

    const columns = Object.keys(rows[0]);
    const colList = columns.map((c) => `\`${c}\``).join(', ');

    let sql = `-- Records for ${tableName}\n`;
    for (const row of rows) {
      const values = columns.map((col) => this.escapeSqlValue(row[col])).join(', ');
      sql += `INSERT INTO \`${tableName}\` (${colList}) VALUES (${values});\n`;
    }
    sql += '\n';
    return sql;
  }

  /**
   * Redact sensitive credentials/passwords for JSON snapshot output (and explorer responses).
   * Returns a copy; the source row is not modified.
   */
  private sanitizeRecordForSnapshot(tableName: string, row: Record<string, any>): Record<string, any> {
    const clean = { ...row };
    // "servers", "servers.json" and, on case-insensitive file systems, "SERVERS" name the same file
    tableName = tableName.replace(/\.json$/i, '').toLowerCase();
    for (const field of SNAPSHOT_OMITTED_FIELDS[tableName] ?? []) delete clean[field];
    if (tableName === 'users' || tableName === 'users.json') {
      if (clean.password) clean.password = SNAPSHOT_REDACTED;
    } else if (tableName === 'website_credentials' || tableName === 'website_credentials.json') {
      if (clean.admin_password) clean.admin_password = SNAPSHOT_REDACTED;
      if (clean.cpanel_password) clean.cpanel_password = SNAPSHOT_REDACTED;
      if (clean.ftp_password) clean.ftp_password = SNAPSHOT_REDACTED;
      if (clean.client_email_password) clean.client_email_password = SNAPSHOT_REDACTED;
      if (clean.business_email_password) clean.business_email_password = SNAPSHOT_REDACTED;
    } else if (tableName === 'seo_credential' || tableName === 'seo_credential.json') {
      if (clean.password) clean.password = SNAPSHOT_REDACTED;
    } else if (tableName === 'seo_daily_work_log_item' || tableName === 'seo_daily_work_log_item.json') {
      if (clean.password) clean.password = SNAPSHOT_REDACTED;
    } else if (tableName === 'hr_documents') {
      // Exported with employee.user (the full user row): the password hash is omitted, the rest kept
      const user = clean.employee?.user;
      if (user && typeof user === 'object' && 'password' in user) {
        const userWithoutPassword = { ...user };
        delete userWithoutPassword.password;
        clean.employee = { ...clean.employee, user: userWithoutPassword };
      }
    }
    return clean;
  }

  /**
   * Atomic check & lock generation request
   */
  async generateBackup(user: any, dto: GenerateBackupDto): Promise<BackupRecord> {
    if (!dto || !dto.backupType || !Object.values(BackupType).includes(dto.backupType)) {
      throw new BadRequestException('Invalid or missing backupType.');
    }

    if (dto.backupType === BackupType.CATEGORY) {
      if (!dto.categories || !Array.isArray(dto.categories) || dto.categories.length === 0) {
        throw new BadRequestException('At least one category must be selected for CATEGORY backup.');
      }
      const validCategories = Object.values(BackupCategory);
      for (const cat of dto.categories) {
        if (!validCategories.includes(cat)) {
          throw new BadRequestException(`Invalid category specified: ${cat}`);
        }
      }
    }

    const active = await this.prisma.$transaction(async (tx) => {
      const running = await tx.backupRecord.findFirst({
        where: {
          status: { in: [BackupStatus.PENDING, BackupStatus.RUNNING] },
        },
      });
      if (running) {
        throw new ConflictException('A backup operation is currently in progress.');
      }

      const timestamp = new Date()
        .toISOString()
        .replace(/[-:]/g, '')
        .replace('T', '-')
        .split('.')[0];
      const typeStr = dto.backupType === BackupType.FULL_SYSTEM ? 'full' : 'category';
      const filename = `grehasoft-backup-${typeStr}-${timestamp}.zip`;

      return await tx.backupRecord.create({
        data: {
          filename,
          backup_type: dto.backupType,
          selected_categories: dto.categories ? (dto.categories as any) : null,
          status: BackupStatus.PENDING,
          created_by_id: user.id,
        },
      });
    });

    // Execute background worker (non-blocking)
    setImmediate(() => {
      this.executeBackupJob(active.id, dto).catch((err) => {
        this.logger.error(`Unhandled background backup error for record #${active.id}: ${err.message}`);
      });
    });

    return active;
  }

  /**
   * Background Backup Execution Engine (Dual-Purpose Archive Generator)
   */
  private async executeBackupJob(recordId: number, dto: GenerateBackupDto): Promise<void> {
    const workDir = path.join(this.getTmpDir(), `backup_job_${recordId}_${Date.now()}`);
    this.ensureDirectoryExists(workDir);

    const jobInfo = { workDir, isCancelled: false, childProcess: null as any };
    this.activeBackupProcesses.set(recordId, jobInfo);

    try {
      await this.prisma.backupRecord.update({
        where: { id: recordId },
        data: { status: BackupStatus.RUNNING },
      });

      const dbDir = path.join(workDir, 'database');
      const dataDir = path.join(workDir, 'data');
      const docsDir = path.join(workDir, 'documents');
      const mediaDir = path.join(workDir, 'media');

      this.ensureDirectoryExists(dbDir);
      this.ensureDirectoryExists(dataDir);
      this.ensureDirectoryExists(docsDir);
      this.ensureDirectoryExists(mediaDir);

      let sqlFilename = 'database.sql';
      let mediaIncluded: string[] = [];
      let totalFilesCopied = 0;

      const entityCounts: Record<string, number> = {};
      const documentCounts: Record<string, number> = {};

      if (jobInfo.isCancelled) {
        throw new Error('Operation cancelled by administrator.');
      }

      if (dto.backupType === BackupType.FULL_SYSTEM) {
        sqlFilename = 'database.sql';
        await this.dumpFullDatabase(path.join(dbDir, sqlFilename), recordId);
        if (jobInfo.isCancelled) throw new Error('Operation cancelled by administrator.');
        totalFilesCopied = await this.copyFullMedia(mediaDir);
        mediaIncluded = ['./media/*'];

        if (jobInfo.isCancelled) throw new Error('Operation cancelled by administrator.');
        // Generate full snapshots for all 49 database tables & documents
        await this.exportFullSnapshotsAndDocuments(dataDir, docsDir, entityCounts, documentCounts);
      } else {
        const categories = dto.categories || [];
        sqlFilename = `${categories.join('_').toLowerCase() || 'category'}.sql`;
        const categoryResult = await this.exportCategorySnapshotsAndDocuments(
          categories,
          path.join(dbDir, sqlFilename),
          dataDir,
          docsDir,
          mediaDir,
          entityCounts,
          documentCounts,
        );
        totalFilesCopied = categoryResult.fileCount;
        mediaIncluded = categoryResult.mediaIncluded;
      }

      if (jobInfo.isCancelled) throw new Error('Operation cancelled by administrator.');
      const totalDocuments = Object.values(documentCounts).reduce((a, b) => a + b, 0);

      // Generate Manifest v2. manifest_version stays '2.0': anything else counts as a legacy backup
      // (no category restore). includes_user_roles marks backups that contain user_roles (multi-role);
      // FULL restores do not rely on it, they inspect the SQL dump itself.
      const manifest = {
        manifest_version: '2.0',
        includes_user_roles: true,
        application_name: 'Grehasoft PMS',
        backup_id: recordId,
        backup_type: dto.backupType,
        selected_categories: dto.categories || null,
        created_at: new Date().toISOString(),
        database_dump_filename: `database/${sqlFilename}`,
        entity_counts: entityCounts,
        document_counts: documentCounts,
        total_documents: totalDocuments,
        media_included: mediaIncluded,
        total_files_included: totalFilesCopied,
      };
      fs.writeFileSync(path.join(workDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');

      if (jobInfo.isCancelled) throw new Error('Operation cancelled by administrator.');

      // Create ZIP Archive
      const record = await this.prisma.backupRecord.findUnique({ where: { id: recordId } });
      const archivePath = path.join(this.getBackupStorageDir(), record.filename);
      const archiveSize = await this.createZipArchive(workDir, archivePath);

      if (jobInfo.isCancelled) {
        if (fs.existsSync(archivePath)) {
          fs.rmSync(archivePath, { force: true });
        }
        throw new Error('Operation cancelled by administrator.');
      }

      // Mark COMPLETED
      await this.prisma.backupRecord.update({
        where: { id: recordId },
        data: {
          status: BackupStatus.COMPLETED,
          completed_at: new Date(),
          size_bytes: archiveSize,
        },
      });

      this.logger.log(`Backup #${recordId} completed successfully. Size: ${archiveSize} bytes.`);
    } catch (error) {
      const safeErrorMsg = error.message || 'An error occurred during backup generation.';
      this.logger.error(`Backup #${recordId} job ended: ${safeErrorMsg}`);

      await this.prisma.backupRecord.update({
        where: { id: recordId },
        data: {
          status: BackupStatus.FAILED,
          completed_at: new Date(),
          error_message: safeErrorMsg.substring(0, 1000),
        },
      }).catch((e) => this.logger.error(`Failed to update FAILED status: ${e.message}`));
    } finally {
      this.activeBackupProcesses.delete(recordId);
      if (fs.existsSync(workDir)) {
        fs.rmSync(workDir, { recursive: true, force: true });
      }
    }
  }

  /**
   * Cancel RUNNING or PENDING Backup Operation API
   */
  async cancelBackup(id: number): Promise<{ message: string; backup_id: number }> {
    const record = await this.findOne(id);

    if (
      record.status === BackupStatus.FAILED &&
      record.error_message?.toLowerCase().includes('cancelled')
    ) {
      return { message: 'Backup operation is already cancelled.', backup_id: id };
    }

    if (record.status !== BackupStatus.PENDING && record.status !== BackupStatus.RUNNING) {
      throw new BadRequestException(
        `Only PENDING or RUNNING backup operations can be cancelled (status: ${record.status}).`,
      );
    }

    const activeJob = this.activeBackupProcesses.get(id);
    if (activeJob) {
      activeJob.isCancelled = true;
      if (activeJob.childProcess) {
        try {
          activeJob.childProcess.kill('SIGTERM');
        } catch (e) {
          this.logger.warn(`Failed to terminate child process for backup #${id}: ${e.message}`);
        }
      }
      if (activeJob.workDir && fs.existsSync(activeJob.workDir)) {
        try {
          fs.rmSync(activeJob.workDir, { recursive: true, force: true });
        } catch {}
      }
      this.activeBackupProcesses.delete(id);
    }

    // Mark status as FAILED with cancellation message
    await this.prisma.backupRecord.update({
      where: { id },
      data: {
        status: BackupStatus.FAILED,
        completed_at: new Date(),
        error_message: 'Operation cancelled by administrator.',
      },
    });

    // Delete incomplete archive ZIP if created
    const archivePath = path.join(this.getBackupStorageDir(), record.filename);
    if (fs.existsSync(archivePath)) {
      try {
        fs.rmSync(archivePath, { force: true });
      } catch {}
    }

    this.logger.log(`Backup #${id} operation cancelled successfully.`);
    return { message: 'Backup operation cancelled.', backup_id: id };
  }

  /**
   * Full Database Dump using mysqldump with process handle tracking
   */
  private async dumpFullDatabase(outputPath: string, recordId?: number): Promise<void> {
    const creds = this.parseDatabaseUrl();

    return new Promise<void>((resolve, reject) => {
      const child = spawn(
        'mysqldump',
        [
          '--host=' + creds.host,
          '--port=' + creds.port,
          '--user=' + creds.username,
          '--single-transaction',
          '--quick',
          '--routines',
          '--triggers',
          '--events',
          creds.database,
        ],
        { env: { ...process.env, MYSQL_PWD: creds.password } },
      );

      if (recordId && this.activeBackupProcesses.has(recordId)) {
        this.activeBackupProcesses.get(recordId)!.childProcess = child;
      }

      let stderrOutput = '';
      child.stderr.on('data', (data) => {
        stderrOutput += data.toString();
      });

      child.on('error', (err) => {
        reject(new InternalServerErrorException(`Full database dump failed: ${err.message}`));
      });

      child.on('close', (code) => {
        if (code !== 0) {
          reject(new InternalServerErrorException(`mysqldump process exited with code ${code}: ${stderrOutput}`));
        } else {
          resolve();
        }
      });

      const writeStream = fs.createWriteStream(outputPath);
      child.stdout.pipe(writeStream);
    });
  }

  /**
   * Copy complete ./media storage for Full System Backup
   */
  private async copyFullMedia(destMediaDir: string): Promise<number> {
    if (!fs.existsSync(this.mediaRoot)) {
      return 0;
    }
    let count = 0;
    const copyRecursive = (src: string, dest: string) => {
      const entries = fs.readdirSync(src, { withFileTypes: true });
      this.ensureDirectoryExists(dest);
      for (const entry of entries) {
        const srcPath = path.join(src, entry.name);
        const destPath = path.join(dest, entry.name);
        if (entry.isDirectory()) {
          copyRecursive(srcPath, destPath);
        } else if (entry.isFile()) {
          fs.copyFileSync(srcPath, destPath);
          count++;
        }
      }
    };
    copyRecursive(this.mediaRoot, destMediaDir);
    return count;
  }

  /**
   * Write sanitized table JSON snapshot file to data/ directory
   */
  private writeJsonSnapshot(
    dataDir: string,
    entityName: string,
    rows: Record<string, any>[],
    entityCounts: Record<string, number>,
  ): void {
    const sanitizedRows = rows.map((r) => this.sanitizeRecordForSnapshot(entityName, r));
    fs.writeFileSync(
      path.join(dataDir, `${entityName}.json`),
      JSON.stringify(sanitizedRows, null, 2),
      'utf8',
    );
    entityCounts[entityName] = sanitizedRows.length;
  }

  /**
   * Generate Full System Data Snapshots for ALL 49 Prisma Tables & Documents
   */
  private async exportFullSnapshotsAndDocuments(
    dataDir: string,
    docsDir: string,
    entityCounts: Record<string, number>,
    documentCounts: Record<string, number>,
  ): Promise<void> {
    const roles = await this.prisma.role.findMany();
    const depts = await this.prisma.department.findMany();
    const users = await this.prisma.user.findMany();
    const userRoles = await this.prisma.userRole.findMany();
    const clients = await this.prisma.client.findMany();
    const portalAudits = await this.prisma.portalUserAudit.findMany();
    const projects = await this.prisma.project.findMany();
    const milestones = await this.prisma.milestone.findMany();
    const projectMembers = await this.prisma.projectMember.findMany();
    const projectActivityLogs = await this.prisma.projectActivityLog.findMany();
    const leads = await this.prisma.lead.findMany();
    const leadAssignments = await this.prisma.leadAssignment.findMany();
    const leadFollowups = await this.prisma.leadFollowup.findMany();
    const taskTypes = await this.prisma.taskType.findMany();
    const tasks = await this.prisma.task.findMany();
    const taskAssignments = await this.prisma.taskAssignment.findMany();
    const taskProgresses = await this.prisma.taskProgress.findMany();
    const taskFiles = await this.prisma.taskFile.findMany();
    const taskReviews = await this.prisma.taskReview.findMany();
    const taskComments = await this.prisma.taskComment.findMany();
    const globalLogs = await this.prisma.globalActivityLog.findMany();
    const seoActivityTypes = await this.prisma.sEOActivityType.findMany();
    const seoWebsites = await this.prisma.sEOWebsite.findMany();
    const seoKeywords = await this.prisma.sEOKeyword.findMany();
    const seoDailyWorkLogs = await this.prisma.sEODailyWorkLog.findMany();
    const seoDailyWorkProofs = await this.prisma.sEODailyWorkProof.findMany();
    const seoDailyWorkLogItems = await this.prisma.sEODailyWorkLogItem.findMany();
    const seoMonthlyTargets = await this.prisma.sEOMonthlyTarget.findMany();
    const seoTasks = await this.prisma.sEOTask.findMany();
    const seoReminders = await this.prisma.sEOReminder.findMany();
    const seoCredentials = await this.prisma.sEOCredential.findMany();
    const seoTaskTimelines = await this.prisma.sEOTaskTimeline.findMany();
    const invoices = await this.prisma.invoice.findMany({ include: { items: true, payments: true, client: true } });
    const invoiceItems = await this.prisma.invoiceItem.findMany();
    const invoicePayments = await this.prisma.invoicePayment.findMany();
    const proposals = await this.prisma.proposal.findMany({ include: { items: true, client: true, lead: true } });
    const proposalItems = await this.prisma.proposalItem.findMany();
    const proposalTemplates = await this.prisma.proposalTemplate.findMany({ orderBy: { id: 'asc' } });
    const proposalTemplateVersions = await this.prisma.proposalTemplateVersion.findMany({ orderBy: { id: 'asc' } });
    const reminders = await this.prisma.reminder.findMany();
    const servers = await this.prisma.server.findMany();
    const domains = await this.prisma.domain.findMany();
    const assetRenewals = await this.prisma.assetRenewal.findMany();
    const websiteCredentials = await this.prisma.websiteCredential.findMany();
    const employees = await this.prisma.employee.findMany();
    const hrDocs = await this.prisma.hRDocument.findMany({ include: { employee: { include: { user: true } } } });
    const holidays = await this.prisma.holiday.findMany({ orderBy: { id: 'asc' } });
    const leaveRequests = await this.prisma.leaveRequest.findMany({ orderBy: { id: 'asc' } });
    const leaveHistory = await this.prisma.leaveRequestHistory.findMany({ orderBy: { id: 'asc' } });
    const trackingProfiles = await this.prisma.trackingUserProfile.findMany();
    const workSessions = await this.prisma.workSession.findMany();
    const trackingActivityLogs = await this.prisma.trackingActivityLog.findMany();
    const appActivities = await this.prisma.appActivity.findMany();
    const screenshots = await this.prisma.screenshot.findMany();
    const notifications = await this.prisma.notification.findMany();
    const clientNotifications = await this.prisma.clientNotification.findMany();

    this.writeJsonSnapshot(dataDir, 'roles', roles, entityCounts);
    this.writeJsonSnapshot(dataDir, 'departments', depts, entityCounts);
    this.writeJsonSnapshot(dataDir, 'users', users, entityCounts);
    this.writeJsonSnapshot(dataDir, 'user_roles', userRoles, entityCounts);
    this.writeJsonSnapshot(dataDir, 'clients', clients, entityCounts);
    this.writeJsonSnapshot(dataDir, 'portal_user_audit', portalAudits, entityCounts);
    this.writeJsonSnapshot(dataDir, 'projects', projects, entityCounts);
    this.writeJsonSnapshot(dataDir, 'milestones', milestones, entityCounts);
    this.writeJsonSnapshot(dataDir, 'project_members', projectMembers, entityCounts);
    this.writeJsonSnapshot(dataDir, 'project_activity_logs', projectActivityLogs, entityCounts);
    this.writeJsonSnapshot(dataDir, 'leads', leads, entityCounts);
    this.writeJsonSnapshot(dataDir, 'lead_assignments', leadAssignments, entityCounts);
    this.writeJsonSnapshot(dataDir, 'lead_followups', leadFollowups, entityCounts);
    this.writeJsonSnapshot(dataDir, 'task_types', taskTypes, entityCounts);
    this.writeJsonSnapshot(dataDir, 'tasks', tasks, entityCounts);
    this.writeJsonSnapshot(dataDir, 'task_assignments', taskAssignments, entityCounts);
    this.writeJsonSnapshot(dataDir, 'task_progress', taskProgresses, entityCounts);
    this.writeJsonSnapshot(dataDir, 'task_files', taskFiles, entityCounts);
    this.writeJsonSnapshot(dataDir, 'task_reviews', taskReviews, entityCounts);
    this.writeJsonSnapshot(dataDir, 'task_comments', taskComments, entityCounts);
    this.writeJsonSnapshot(dataDir, 'global_activity_logs', globalLogs, entityCounts);
    this.writeJsonSnapshot(dataDir, 'seo_activity_type', seoActivityTypes, entityCounts);
    this.writeJsonSnapshot(dataDir, 'seo_website', seoWebsites, entityCounts);
    this.writeJsonSnapshot(dataDir, 'seo_keyword', seoKeywords, entityCounts);
    this.writeJsonSnapshot(dataDir, 'seo_daily_work_log', seoDailyWorkLogs, entityCounts);
    this.writeJsonSnapshot(dataDir, 'seo_daily_work_proof', seoDailyWorkProofs, entityCounts);
    this.writeJsonSnapshot(dataDir, 'seo_daily_work_log_item', seoDailyWorkLogItems, entityCounts);
    this.writeJsonSnapshot(dataDir, 'seo_monthly_target', seoMonthlyTargets, entityCounts);
    this.writeJsonSnapshot(dataDir, 'seo_task', seoTasks, entityCounts);
    this.writeJsonSnapshot(dataDir, 'seo_reminder', seoReminders, entityCounts);
    this.writeJsonSnapshot(dataDir, 'seo_credential', seoCredentials, entityCounts);
    this.writeJsonSnapshot(dataDir, 'seo_task_timeline', seoTaskTimelines, entityCounts);
    this.writeJsonSnapshot(dataDir, 'invoices', invoices, entityCounts);
    this.writeJsonSnapshot(dataDir, 'invoice_items', invoiceItems, entityCounts);
    this.writeJsonSnapshot(dataDir, 'invoice_payments', invoicePayments, entityCounts);
    this.writeJsonSnapshot(dataDir, 'proposals', proposals, entityCounts);
    this.writeJsonSnapshot(dataDir, 'proposal_items', proposalItems, entityCounts);
    this.writeJsonSnapshot(dataDir, 'proposal_templates', proposalTemplates, entityCounts);
    this.writeJsonSnapshot(dataDir, 'proposal_template_versions', proposalTemplateVersions, entityCounts);
    this.writeJsonSnapshot(dataDir, 'reminders', reminders, entityCounts);
    this.writeJsonSnapshot(dataDir, 'servers', servers, entityCounts);
    this.writeJsonSnapshot(dataDir, 'domains', domains, entityCounts);
    // Restored with the rest of the database by the FULL (mysqldump) restore. Like servers and
    // domains, it is in no backup category, so CATEGORY restores leave it untouched.
    this.writeJsonSnapshot(dataDir, 'asset_renewals', assetRenewals, entityCounts);
    this.writeJsonSnapshot(dataDir, 'website_credentials', websiteCredentials, entityCounts);
    this.writeJsonSnapshot(dataDir, 'employees', employees, entityCounts);
    this.writeJsonSnapshot(dataDir, 'hr_documents', hrDocs, entityCounts);
    // Includes soft-deleted holidays (history)
    this.writeJsonSnapshot(dataDir, 'holidays', holidays, entityCounts);
    // Every status, including rejected and cancelled requests, with the full audit trail
    this.writeJsonSnapshot(dataDir, 'leave_requests', leaveRequests, entityCounts);
    this.writeJsonSnapshot(dataDir, 'leave_request_history', leaveHistory, entityCounts);
    this.writeJsonSnapshot(dataDir, 'tracking_user_profile', trackingProfiles, entityCounts);
    this.writeJsonSnapshot(dataDir, 'tracking_work_session', workSessions, entityCounts);
    this.writeJsonSnapshot(dataDir, 'tracking_activity_log', trackingActivityLogs, entityCounts);
    this.writeJsonSnapshot(dataDir, 'tracking_app_activity', appActivities, entityCounts);
    this.writeJsonSnapshot(dataDir, 'tracking_screenshot', screenshots, entityCounts);
    this.writeJsonSnapshot(dataDir, 'notifications', notifications, entityCounts);
    this.writeJsonSnapshot(dataDir, 'client_notifications', clientNotifications, entityCounts);

    // Generate Invoices PDFs
    const invDocsDir = path.join(docsDir, 'invoices');
    this.ensureDirectoryExists(invDocsDir);
    let invPdfCount = 0;
    for (const inv of invoices) {
      try {
        const pdfBuffer = await this.pdfService.generateInvoicePdf(inv);
        const safeInvNum = (inv.invoice_number || `invoice_${inv.id}`).replace(/[\/\\]/g, '_');
        const pdfPath = path.join(invDocsDir, `${safeInvNum}.pdf`);
        fs.writeFileSync(pdfPath, pdfBuffer);
        invPdfCount++;
      } catch (err) {
        this.logger.warn(`Failed to render PDF for invoice #${inv.id}: ${err.message}`);
      }
    }
    documentCounts['invoices'] = invPdfCount;

    // Generate Proposals PDFs
    const propDocsDir = path.join(docsDir, 'proposals');
    this.ensureDirectoryExists(propDocsDir);
    let propPdfCount = 0;
    for (const prop of proposals) {
      try {
        const pdfBuffer = await this.pdfService.generateProposalPdf(prop);
        const pdfPath = path.join(propDocsDir, `proposal_${prop.id}.pdf`);
        fs.writeFileSync(pdfPath, pdfBuffer);
        propPdfCount++;
      } catch (err) {
        this.logger.warn(`Failed to render PDF for proposal #${prop.id}: ${err.message}`);
      }
    }
    documentCounts['proposals'] = propPdfCount;

    // Archive Task Attachment Files
    const taskDocsDir = path.join(docsDir, 'tasks');
    this.ensureDirectoryExists(taskDocsDir);
    let taskFileCount = 0;
    for (const tf of taskFiles) {
      if (tf.file_path) {
        const cleanRelPath = tf.file_path.replace(/^media[\/\\]/, '');
        const srcPath = path.resolve(this.mediaRoot, cleanRelPath);
        if (srcPath.startsWith(this.mediaRoot) && fs.existsSync(srcPath)) {
          const targetPath = path.join(taskDocsDir, path.basename(srcPath));
          fs.copyFileSync(srcPath, targetPath);
          taskFileCount++;
        }
      }
    }
    documentCounts['tasks'] = taskFileCount;

    // Archive HR Document PDFs
    const hrDocsDir = path.join(docsDir, 'hr');
    this.ensureDirectoryExists(hrDocsDir);
    let hrPdfCount = 0;
    for (const hrd of hrDocs) {
      if (hrd.pdf_file) {
        const cleanRelPath = hrd.pdf_file.replace(/^media[\/\\]/, '');
        const srcPath = path.resolve(this.mediaRoot, cleanRelPath);
        if (srcPath.startsWith(this.mediaRoot) && fs.existsSync(srcPath)) {
          const targetPath = path.join(hrDocsDir, path.basename(srcPath));
          fs.copyFileSync(srcPath, targetPath);
          hrPdfCount++;
          continue;
        }
      }
      try {
        const title = (hrd.doc_type || 'hr_doc').toUpperCase();
        const ctx = {
          employee_name: hrd.employee?.user?.name || 'Employee',
          designation: hrd.employee?.position || 'Staff',
          payload: hrd.payload || {},
        };
        const pdfBuf = await this.pdfService.generateHrDocumentPdf(title, ctx);
        const targetPath = path.join(hrDocsDir, `${hrd.doc_type}_${hrd.id}.pdf`);
        fs.writeFileSync(targetPath, pdfBuf);
        hrPdfCount++;
      } catch (err) {
        this.logger.warn(`Failed to render HR doc PDF #${hrd.id}: ${err.message}`);
      }
    }
    documentCounts['hr'] = hrPdfCount;
  }

  /**
   * Export Record-Scoped Category Data & Snapshots
   */
  private async exportCategorySnapshotsAndDocuments(
    categories: BackupCategory[],
    sqlOutputPath: string,
    dataDir: string,
    docsDir: string,
    destMediaDir: string,
    entityCounts: Record<string, number>,
    documentCounts: Record<string, number>,
  ): Promise<{ fileCount: number; mediaIncluded: string[] }> {
    let sqlContent = `-- Grehasoft PMS Category Backup Dump\n`;
    sqlContent += `-- Generated: ${new Date().toISOString()}\n`;
    sqlContent += `-- Categories: ${categories.join(', ')}\n\n`;
    sqlContent += `SET FOREIGN_KEY_CHECKS=0;\n`;
    sqlContent += `SET SQL_MODE="NO_AUTO_VALUE_ON_ZERO";\n\n`;

    const referencedMediaPaths = new Set<string>();
    const mediaIncluded: string[] = [];

    const clientIds = new Set<number>();
    const userIds = new Set<number>();
    const deptIds = new Set<number>();
    const roleIds = new Set<number>();
    const taskTypeIds = new Set<number>();
    const leadIds = new Set<number>();

    // Processing FINANCE
    if (categories.includes(BackupCategory.FINANCE)) {
      const invoices = await this.prisma.invoice.findMany({ include: { items: true, payments: true, client: true } });
      const invoiceIds = invoices.map((i) => i.id);
      invoices.forEach((i) => {
        if (i.client_id) clientIds.add(i.client_id);
      });

      const invoiceItems = invoiceIds.length > 0
        ? await this.prisma.invoiceItem.findMany({ where: { invoice_id: { in: invoiceIds } } })
        : [];
      const invoicePayments = invoiceIds.length > 0
        ? await this.prisma.invoicePayment.findMany({ where: { invoice_id: { in: invoiceIds } } })
        : [];

      const proposals = await this.prisma.proposal.findMany({ include: { items: true, client: true, lead: true } });
      const proposalIds = proposals.map((p) => p.id);
      proposals.forEach((p) => {
        if (p.client_id) clientIds.add(p.client_id);
        if (p.lead_id) leadIds.add(p.lead_id);
      });

      const proposalItems = proposalIds.length > 0
        ? await this.prisma.proposalItem.findMany({ where: { proposal_id: { in: proposalIds } } })
        : [];

      // Proposal templates and their immutable versions: plain rows (no relations), parents first.
      // Their user references (authors) are exported as reference users like every other user FK.
      const proposalTemplates = await this.prisma.proposalTemplate.findMany({ orderBy: { id: 'asc' } });
      const proposalTemplateVersions = await this.prisma.proposalTemplateVersion.findMany({ orderBy: { id: 'asc' } });
      proposalTemplates.forEach((t) => {
        if (t.created_by_id) userIds.add(t.created_by_id);
        if (t.draft_updated_by_id) userIds.add(t.draft_updated_by_id);
      });
      proposalTemplateVersions.forEach((v) => {
        if (v.published_by_id) userIds.add(v.published_by_id);
      });

      sqlContent += `-- Category: FINANCE --\n`;
      sqlContent += this.generateTableSql('invoices', invoices);
      sqlContent += this.generateTableSql('invoice_items', invoiceItems);
      sqlContent += this.generateTableSql('invoice_payments', invoicePayments);
      sqlContent += this.generateTableSql('proposal_templates', proposalTemplates);
      sqlContent += this.generateTableSql('proposal_template_versions', proposalTemplateVersions);
      sqlContent += this.generateTableSql('proposals', proposals);
      sqlContent += this.generateTableSql('proposal_items', proposalItems);

      this.writeJsonSnapshot(dataDir, 'invoices', invoices, entityCounts);
      this.writeJsonSnapshot(dataDir, 'invoice_items', invoiceItems, entityCounts);
      this.writeJsonSnapshot(dataDir, 'invoice_payments', invoicePayments, entityCounts);
      this.writeJsonSnapshot(dataDir, 'proposal_templates', proposalTemplates, entityCounts);
      this.writeJsonSnapshot(dataDir, 'proposal_template_versions', proposalTemplateVersions, entityCounts);
      this.writeJsonSnapshot(dataDir, 'proposals', proposals, entityCounts);
      this.writeJsonSnapshot(dataDir, 'proposal_items', proposalItems, entityCounts);

      // Generate Invoice & Proposal PDFs
      const invDocsDir = path.join(docsDir, 'invoices');
      this.ensureDirectoryExists(invDocsDir);
      let invPdfCount = 0;
      for (const inv of invoices) {
        try {
          const pdfBuf = await this.pdfService.generateInvoicePdf(inv);
          const safeInvNum = (inv.invoice_number || `invoice_${inv.id}`).replace(/[\/\\]/g, '_');
          fs.writeFileSync(path.join(invDocsDir, `${safeInvNum}.pdf`), pdfBuf);
          invPdfCount++;
        } catch (err) {
          this.logger.warn(`Failed to render invoice PDF #${inv.id}: ${err.message}`);
        }
      }
      documentCounts['invoices'] = invPdfCount;

      const propDocsDir = path.join(docsDir, 'proposals');
      this.ensureDirectoryExists(propDocsDir);
      let propPdfCount = 0;
      for (const prop of proposals) {
        try {
          const pdfBuf = await this.pdfService.generateProposalPdf(prop);
          fs.writeFileSync(path.join(propDocsDir, `proposal_${prop.id}.pdf`), pdfBuf);
          propPdfCount++;
        } catch (err) {
          this.logger.warn(`Failed to render proposal PDF #${prop.id}: ${err.message}`);
        }
      }
      documentCounts['proposals'] = propPdfCount;
    }

    // Processing CLIENTS / CRM
    if (categories.includes(BackupCategory.CLIENTS)) {
      const clients = await this.prisma.client.findMany();
      clients.forEach((c) => clientIds.add(c.id));

      const leads = await this.prisma.lead.findMany();
      const lIds = leads.map((l) => l.id);
      leads.forEach((l) => {
        if (l.client_id) clientIds.add(l.client_id);
        // The lead's creator (leads.created_by_id, RBAC Phase 6.3) is a users foreign key too
        if (l.created_by_id) userIds.add(l.created_by_id);
      });

      const leadAssignments = lIds.length > 0
        ? await this.prisma.leadAssignment.findMany({ where: { lead_id: { in: lIds } } })
        : [];
      leadAssignments.forEach((la) => {
        if (la.sales_exec_id) userIds.add(la.sales_exec_id);
      });

      const leadFollowups = lIds.length > 0
        ? await this.prisma.leadFollowup.findMany({ where: { lead_id: { in: lIds } } })
        : [];
      leadFollowups.forEach((lf) => {
        if (lf.created_by_id) userIds.add(lf.created_by_id);
      });

      const portalAudits = await this.prisma.portalUserAudit.findMany();
      portalAudits.forEach((pa) => {
        if (pa.client_id) clientIds.add(pa.client_id);
        if (pa.portal_user_id) userIds.add(pa.portal_user_id);
        if (pa.performed_by_id) userIds.add(pa.performed_by_id);
      });

      sqlContent += `-- Category: CLIENTS / CRM --\n`;
      sqlContent += this.generateTableSql('clients', clients);
      sqlContent += this.generateTableSql('leads', leads);
      sqlContent += this.generateTableSql('lead_assignments', leadAssignments);
      sqlContent += this.generateTableSql('lead_followups', leadFollowups);
      sqlContent += this.generateTableSql('portal_user_audit', portalAudits);

      this.writeJsonSnapshot(dataDir, 'clients', clients, entityCounts);
      this.writeJsonSnapshot(dataDir, 'leads', leads, entityCounts);
      this.writeJsonSnapshot(dataDir, 'lead_assignments', leadAssignments, entityCounts);
      this.writeJsonSnapshot(dataDir, 'lead_followups', leadFollowups, entityCounts);
      this.writeJsonSnapshot(dataDir, 'portal_user_audit', portalAudits, entityCounts);
    }

    // Processing OPERATIONS
    if (categories.includes(BackupCategory.OPERATIONS)) {
      const projects = await this.prisma.project.findMany();
      const projIds = projects.map((p) => p.id);
      projects.forEach((p) => {
        if (p.client_id) clientIds.add(p.client_id);
        if (p.department_id) deptIds.add(p.department_id);
        if (p.project_manager_id) userIds.add(p.project_manager_id);
        if (p.created_by_id) userIds.add(p.created_by_id);
      });

      const milestones = projIds.length > 0
        ? await this.prisma.milestone.findMany({ where: { project_id: { in: projIds } } })
        : [];
      const projectMembers = projIds.length > 0
        ? await this.prisma.projectMember.findMany({ where: { project_id: { in: projIds } } })
        : [];
      projectMembers.forEach((pm) => userIds.add(pm.user_id));

      const projectActivityLogs = projIds.length > 0
        ? await this.prisma.projectActivityLog.findMany({ where: { project_id: { in: projIds } } })
        : [];
      projectActivityLogs.forEach((pal) => userIds.add(pal.user_id));

      const tasks = projIds.length > 0
        ? await this.prisma.task.findMany({ where: { project_id: { in: projIds } } })
        : [];
      const taskIds = tasks.map((t) => t.id);
      tasks.forEach((t) => {
        if (t.task_type_id) taskTypeIds.add(t.task_type_id);
        if (t.created_by_id) userIds.add(t.created_by_id);
      });

      const taskAssignments = taskIds.length > 0
        ? await this.prisma.taskAssignment.findMany({ where: { task_id: { in: taskIds } } })
        : [];
      taskAssignments.forEach((ta) => {
        if (ta.employee_id) userIds.add(ta.employee_id);
        if (ta.assigned_by_id) userIds.add(ta.assigned_by_id);
      });

      const taskProgresses = taskIds.length > 0
        ? await this.prisma.taskProgress.findMany({ where: { task_id: { in: taskIds } } })
        : [];
      taskProgresses.forEach((tp) => userIds.add(tp.updated_by_id));

      const taskFiles = taskIds.length > 0
        ? await this.prisma.taskFile.findMany({ where: { task_id: { in: taskIds } } })
        : [];
      const taskFileIds = taskFiles.map((tf) => tf.id);
      taskFiles.forEach((tf) => {
        if (tf.uploaded_by_id) userIds.add(tf.uploaded_by_id);
        if (tf.file_path) referencedMediaPaths.add(tf.file_path);
      });

      const taskReviews = taskFileIds.length > 0
        ? await this.prisma.taskReview.findMany({ where: { task_file_id: { in: taskFileIds } } })
        : [];
      taskReviews.forEach((tr) => userIds.add(tr.reviewer_id));

      const taskComments = taskIds.length > 0
        ? await this.prisma.taskComment.findMany({ where: { task_id: { in: taskIds } } })
        : [];
      taskComments.forEach((tc) => userIds.add(tc.user_id));

      sqlContent += `-- Category: OPERATIONS --\n`;
      sqlContent += this.generateTableSql('projects', projects);
      sqlContent += this.generateTableSql('milestones', milestones);
      sqlContent += this.generateTableSql('project_members', projectMembers);
      sqlContent += this.generateTableSql('project_activity_logs', projectActivityLogs);
      sqlContent += this.generateTableSql('tasks', tasks);
      sqlContent += this.generateTableSql('task_assignments', taskAssignments);
      sqlContent += this.generateTableSql('task_progress', taskProgresses);
      sqlContent += this.generateTableSql('task_files', taskFiles);
      sqlContent += this.generateTableSql('task_reviews', taskReviews);
      sqlContent += this.generateTableSql('task_comments', taskComments);

      this.writeJsonSnapshot(dataDir, 'projects', projects, entityCounts);
      this.writeJsonSnapshot(dataDir, 'milestones', milestones, entityCounts);
      this.writeJsonSnapshot(dataDir, 'project_members', projectMembers, entityCounts);
      this.writeJsonSnapshot(dataDir, 'project_activity_logs', projectActivityLogs, entityCounts);
      this.writeJsonSnapshot(dataDir, 'tasks', tasks, entityCounts);
      this.writeJsonSnapshot(dataDir, 'task_assignments', taskAssignments, entityCounts);
      this.writeJsonSnapshot(dataDir, 'task_progress', taskProgresses, entityCounts);
      this.writeJsonSnapshot(dataDir, 'task_files', taskFiles, entityCounts);
      this.writeJsonSnapshot(dataDir, 'task_reviews', taskReviews, entityCounts);
      this.writeJsonSnapshot(dataDir, 'task_comments', taskComments, entityCounts);

      mediaIncluded.push('./media/task_files/');

      // Copy task files to documents/tasks/
      const taskDocsDir = path.join(docsDir, 'tasks');
      this.ensureDirectoryExists(taskDocsDir);
      let tfCount = 0;
      for (const tf of taskFiles) {
        if (tf.file_path) {
          const cleanRelPath = tf.file_path.replace(/^media[\/\\]/, '');
          const srcPath = path.resolve(this.mediaRoot, cleanRelPath);
          if (srcPath.startsWith(this.mediaRoot) && fs.existsSync(srcPath)) {
            fs.copyFileSync(srcPath, path.join(taskDocsDir, path.basename(srcPath)));
            tfCount++;
          }
        }
      }
      documentCounts['tasks'] = tfCount;
    }

    // Processing HR
    if (categories.includes(BackupCategory.HR)) {
      const employees = await this.prisma.employee.findMany();
      const empIds = employees.map((e) => e.id);
      employees.forEach((e) => {
        userIds.add(e.user_id);
        if (e.department_id) deptIds.add(e.department_id);
      });

      const hrDocs = empIds.length > 0
        ? await this.prisma.hRDocument.findMany({ where: { employee_id: { in: empIds } }, include: { employee: { include: { user: true } } } })
        : [];
      hrDocs.forEach((hrd) => {
        if (hrd.created_by_id) userIds.add(hrd.created_by_id);
        if (hrd.pdf_file) referencedMediaPaths.add(hrd.pdf_file);
      });

      // Holidays (all, including soft-deleted ones: history). Their author user ids are exported as reference users.
      const holidays = await this.prisma.holiday.findMany({ orderBy: { id: 'asc' } });
      holidays.forEach((h) => {
        if (h.created_by_id) userIds.add(h.created_by_id);
        if (h.updated_by_id) userIds.add(h.updated_by_id);
      });

      // Leave requests (every status) and their audit trail. Employees, reviewers, creators and actors are exported
      // as reference users.
      const leaveRequests = await this.prisma.leaveRequest.findMany({ orderBy: { id: 'asc' } });
      const leaveHistory = await this.prisma.leaveRequestHistory.findMany({ orderBy: { id: 'asc' } });
      leaveRequests.forEach((l) => {
        userIds.add(l.user_id);
        if (l.reviewed_by_id) userIds.add(l.reviewed_by_id);
        if (l.created_by_id) userIds.add(l.created_by_id);
      });
      leaveHistory.forEach((h) => {
        if (h.actor_id) userIds.add(h.actor_id);
      });

      sqlContent += `-- Category: HR --\n`;
      sqlContent += this.generateTableSql('employees', employees);
      sqlContent += this.generateTableSql('hr_documents', hrDocs);
      sqlContent += this.generateTableSql('holidays', holidays);
      sqlContent += this.generateTableSql('leave_requests', leaveRequests);
      sqlContent += this.generateTableSql('leave_request_history', leaveHistory);

      this.writeJsonSnapshot(dataDir, 'employees', employees, entityCounts);
      this.writeJsonSnapshot(dataDir, 'hr_documents', hrDocs, entityCounts);
      this.writeJsonSnapshot(dataDir, 'holidays', holidays, entityCounts);
      this.writeJsonSnapshot(dataDir, 'leave_requests', leaveRequests, entityCounts);
      this.writeJsonSnapshot(dataDir, 'leave_request_history', leaveHistory, entityCounts);

      mediaIncluded.push('./media/hr_documents/');

      // Copy/render HR documents
      const hrDocsDir = path.join(docsDir, 'hr');
      this.ensureDirectoryExists(hrDocsDir);
      let hrPdfCount = 0;
      for (const hrd of hrDocs) {
        if (hrd.pdf_file) {
          const cleanRelPath = hrd.pdf_file.replace(/^media[\/\\]/, '');
          const srcPath = path.resolve(this.mediaRoot, cleanRelPath);
          if (srcPath.startsWith(this.mediaRoot) && fs.existsSync(srcPath)) {
            fs.copyFileSync(srcPath, path.join(hrDocsDir, path.basename(srcPath)));
            hrPdfCount++;
            continue;
          }
        }
        try {
          const title = (hrd.doc_type || 'hr_doc').toUpperCase();
          const ctx = {
            employee_name: hrd.employee?.user?.name || 'Employee',
            designation: hrd.employee?.position || 'Staff',
            payload: hrd.payload || {},
          };
          const pdfBuf = await this.pdfService.generateHrDocumentPdf(title, ctx);
          fs.writeFileSync(path.join(hrDocsDir, `${hrd.doc_type}_${hrd.id}.pdf`), pdfBuf);
          hrPdfCount++;
        } catch (err) {
          this.logger.warn(`Failed to render HR PDF #${hrd.id}: ${err.message}`);
        }
      }
      documentCounts['hr'] = hrPdfCount;
    }

    // Export Parent Reference Records
    if (clientIds.size > 0 && !categories.includes(BackupCategory.CLIENTS)) {
      const cArr = Array.from(clientIds);
      const clients = await this.prisma.client.findMany({ where: { id: { in: cArr } } });
      sqlContent += `-- Parent Reference Records: clients --\n`;
      sqlContent += this.generateTableSql('clients', clients);
      this.writeJsonSnapshot(dataDir, 'clients', clients, entityCounts);
    }

    if (userIds.size > 0) {
      const uArr = Array.from(userIds);
      const users = await this.prisma.user.findMany({ where: { id: { in: uArr } } });
      users.forEach((u) => {
        if (u.role_id) roleIds.add(u.role_id);
        if (u.department_id) deptIds.add(u.department_id);
      });
      sqlContent += `-- Parent Reference Records: users --\n`;
      sqlContent += this.generateTableSql('users', users);
      this.writeJsonSnapshot(dataDir, 'users', users, entityCounts);

      // Every role these users hold (primary and secondary), so the referenced roles are exported too
      const userRoles = await this.prisma.userRole.findMany({ where: { user_id: { in: uArr } } });
      userRoles.forEach((ur) => roleIds.add(ur.role_id));
      sqlContent += `-- Reference Records: user_roles --\n`;
      sqlContent += this.generateTableSql('user_roles', userRoles);
      this.writeJsonSnapshot(dataDir, 'user_roles', userRoles, entityCounts);
    }

    if (roleIds.size > 0) {
      const rArr = Array.from(roleIds);
      const roles = await this.prisma.role.findMany({ where: { id: { in: rArr } } });
      sqlContent += `-- Reference Records: roles --\n`;
      sqlContent += this.generateTableSql('roles', roles);
      this.writeJsonSnapshot(dataDir, 'roles', roles, entityCounts);
    }

    if (deptIds.size > 0) {
      const dArr = Array.from(deptIds);
      const depts = await this.prisma.department.findMany({ where: { id: { in: dArr } } });
      sqlContent += `-- Reference Records: departments --\n`;
      sqlContent += this.generateTableSql('departments', depts);
      this.writeJsonSnapshot(dataDir, 'departments', depts, entityCounts);
    }

    if (taskTypeIds.size > 0) {
      const ttArr = Array.from(taskTypeIds);
      const taskTypes = await this.prisma.taskType.findMany({ where: { id: { in: ttArr } } });
      sqlContent += `-- Reference Records: task_types --\n`;
      sqlContent += this.generateTableSql('task_types', taskTypes);
      this.writeJsonSnapshot(dataDir, 'task_types', taskTypes, entityCounts);
    }

    sqlContent += `SET FOREIGN_KEY_CHECKS=1;\n`;
    fs.writeFileSync(sqlOutputPath, sqlContent, 'utf8');

    // Scoped Media Copying
    let fileCount = 0;
    for (const relPath of referencedMediaPaths) {
      if (!relPath) continue;
      const cleanRelPath = relPath.replace(/^media[\/\\]/, '');
      const fullSrcPath = path.resolve(this.mediaRoot, cleanRelPath);

      if (!fullSrcPath.startsWith(this.mediaRoot)) {
        continue;
      }

      if (
        fs.existsSync(fullSrcPath) &&
        !cleanRelPath.startsWith('icons') &&
        !cleanRelPath.startsWith('logo')
      ) {
        const destPath = path.join(destMediaDir, cleanRelPath);
        this.ensureDirectoryExists(path.dirname(destPath));
        fs.copyFileSync(fullSrcPath, destPath);
        fileCount++;
      }
    }

    return { fileCount, mediaIncluded: Array.from(new Set(mediaIncluded)) };
  }

  /**
   * Zip Builder using archiver
   */
  private createZipArchive(sourceDir: string, targetZipPath: string): Promise<number> {
    return new Promise((resolve, reject) => {
      const output = fs.createWriteStream(targetZipPath);
      const archive = archiver('zip', { zlib: { level: 9 } });

      output.on('close', () => {
        resolve(archive.pointer());
      });

      archive.on('error', (err) => {
        reject(err);
      });

      archive.pipe(output);
      archive.directory(sourceDir, false);
      archive.finalize();
    });
  }

  /**
   * Get all backup records
   */
  async findAll(): Promise<any[]> {
    return this.prisma.backupRecord.findMany({
      orderBy: { created_at: 'desc' },
      include: {
        created_by: {
          select: {
            id: true,
            username: true,
            email: true,
            name: true,
          },
        },
      },
    });
  }

  /**
   * Get backup status by ID
   */
  async findOne(id: number): Promise<any> {
    const record = await this.prisma.backupRecord.findUnique({
      where: { id },
      include: {
        created_by: {
          select: {
            id: true,
            username: true,
            email: true,
            name: true,
          },
        },
      },
    });

    if (!record) {
      throw new NotFoundException(`Backup record #${id} not found.`);
    }
    return record;
  }

  /**
   * Path Security Verification & Download Stream File Provider
   */
  async getDownloadPath(id: number): Promise<{ filePath: string; filename: string }> {
    const record = await this.findOne(id);

    if (record.status !== BackupStatus.COMPLETED) {
      throw new BadRequestException(`Backup #${id} is not ready for download (status: ${record.status}).`);
    }

    const storageDir = this.getBackupStorageDir();
    const filePath = path.resolve(storageDir, record.filename);

    if (!filePath.startsWith(storageDir)) {
      throw new ForbiddenException('Invalid backup file path traversal attempt.');
    }

    if (!fs.existsSync(filePath)) {
      throw new NotFoundException(`Backup archive file "${record.filename}" is missing from server storage.`);
    }

    return { filePath, filename: record.filename };
  }

  /**
   * Delete backup archive & BackupRecord
   */
  async remove(id: number): Promise<void> {
    const record = await this.findOne(id);
    const storageDir = this.getBackupStorageDir();
    const filePath = path.resolve(storageDir, record.filename);

    if (filePath.startsWith(storageDir) && fs.existsSync(filePath)) {
      try {
        fs.unlinkSync(filePath);
      } catch (err) {
        this.logger.error(`Failed to delete archive file ${filePath}: ${err.message}`);
      }
    }

    const cacheDir = path.join(this.getCacheRootDir(), `backup_${id}`);
    if (fs.existsSync(cacheDir)) {
      try {
        fs.rmSync(cacheDir, { recursive: true, force: true });
      } catch {}
    }

    await this.prisma.backupRecord.delete({ where: { id } });
  }

  // ============================================================================
  // BACKUP EXPLORER ENGINE & CACHE MANAGEMENT
  // ============================================================================

  /**
   * Stream extract ZIP into temporary cache directory with 30-minute TTL cleanup
   */
  private async ensureExtractedCache(id: number): Promise<string> {
    const record = await this.findOne(id);

    if (record.status !== BackupStatus.COMPLETED) {
      throw new BadRequestException(`Backup #${id} is not COMPLETED (status: ${record.status}).`);
    }

    const storageDir = this.getBackupStorageDir();
    const zipPath = path.resolve(storageDir, record.filename);
    if (!zipPath.startsWith(storageDir) || !fs.existsSync(zipPath)) {
      throw new NotFoundException(`Backup archive file "${record.filename}" is missing from server storage.`);
    }

    this.cleanExpiredCaches();

    const targetCacheDir = path.join(this.getCacheRootDir(), `backup_${id}`);
    const manifestPath = path.join(targetCacheDir, 'manifest.json');

    if (fs.existsSync(manifestPath)) {
      const now = new Date();
      fs.utimesSync(targetCacheDir, now, now);
      return targetCacheDir;
    }

    this.ensureDirectoryExists(targetCacheDir);
    try {
      await fs
        .createReadStream(zipPath)
        .pipe(unzipper.Extract({ path: targetCacheDir }))
        .promise();
    } catch (err) {
      this.logger.error(`Failed to extract backup #${id} for explorer: ${err.message}`);
      throw new InternalServerErrorException(`Failed to extract backup archive for browsing.`);
    }

    return targetCacheDir;
  }

  /**
   * Fast inline eviction of expired explorer cache folders (>30 min)
   */
  private cleanExpiredCaches(): void {
    const cacheRootDir = this.getCacheRootDir();
    if (!fs.existsSync(cacheRootDir)) return;
    const now = Date.now();
    const ttlMs = 30 * 60 * 1000;

    try {
      const entries = fs.readdirSync(cacheRootDir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory()) {
          const dirPath = path.join(cacheRootDir, entry.name);
          const stat = fs.statSync(dirPath);
          if (now - stat.mtimeMs > ttlMs) {
            fs.rmSync(dirPath, { recursive: true, force: true });
          }
        }
      }
    } catch (err) {
      this.logger.warn(`Failed during cache cleanup check: ${err.message}`);
    }
  }

  /**
   * Explorer Summary Endpoint API (with Legacy Archive Detection)
   */
  async getExplorerSummary(id: number): Promise<any> {
    const cacheDir = await this.ensureExtractedCache(id);
    const manifestPath = path.join(cacheDir, 'manifest.json');

    let manifest: any = null;
    if (fs.existsSync(manifestPath)) {
      try {
        manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      } catch {}
    }

    if (!manifest || manifest.manifest_version !== '2.0') {
      return {
        backup_id: id,
        filename: (await this.findOne(id)).filename,
        is_legacy: true,
        supports_explorer: false,
        message: 'This backup was created with a legacy format (v1.0 or plain SQL) and does not support historical snapshot browsing.',
      };
    }

    const dataDir = path.join(cacheDir, 'data');
    const entities: any[] = [];

    if (fs.existsSync(dataDir)) {
      const files = fs.readdirSync(dataDir).filter((f) => f.endsWith('.json'));
      for (const file of files) {
        const entityName = file.replace('.json', '');
        const jsonPath = path.join(dataDir, file);
        try {
          const content = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
          entities.push({
            name: entityName,
            display_name: ENTITY_DISPLAY_NAMES[entityName] || entityName,
            count: Array.isArray(content) ? content.length : 0,
          });
        } catch {}
      }
    }

    return {
      backup_id: id,
      filename: manifest.filename || (await this.findOne(id)).filename,
      backup_type: manifest.backup_type,
      selected_categories: manifest.selected_categories,
      created_at: manifest.created_at,
      is_legacy: false,
      supports_explorer: true,
      manifest,
      entities,
    };
  }

  /**
   * Rows of a snapshot file as the explorer returns them: sanitized again on read, by the name of
   * the file actually read, so archives written before a field was omitted never expose it.
   */
  private readExplorerRows(jsonPath: string): any[] {
    const rows = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    if (!Array.isArray(rows)) return [];
    return rows.map((row) => this.sanitizeRecordForSnapshot(path.basename(jsonPath), row));
  }

  /**
   * The allowlisted explorer entity for a requested name. Only an exact, case-sensitive name from
   * EXPLORER_ENTITIES is accepted; anything else (unknown names, paths, separators, dot segments,
   * encoded or case variants) is a 404 that does not echo the input. Callers build the snapshot
   * path from the returned allowlist entry, never from the request.
   */
  private explorerEntity(entityName: unknown): string {
    const entity = typeof entityName === 'string' ? EXPLORER_ENTITIES.find((name) => name === entityName) : undefined;
    if (!entity) throw new NotFoundException('Unknown backup explorer entity.');
    return entity;
  }

  /** The values of a (sanitized) snapshot row as text, at any depth (nested related records too); no field names. */
  private recordValues(value: unknown, depth = 0): string[] {
    if (depth > 8 || value === null || value === undefined) return [];
    if (Array.isArray(value)) return value.flatMap((item) => this.recordValues(item, depth + 1));
    if (typeof value === 'object') return Object.values(value as object).flatMap((item) => this.recordValues(item, depth + 1));
    return [String(value)];
  }

  /**
   * Explorer Entity Record List API (Paginated & Searchable)
   */
  async getExplorerEntityRecords(
    id: number,
    entityName: string,
    query: { page?: string; limit?: string; search?: string },
  ): Promise<any> {
    entityName = this.explorerEntity(entityName); // validated before any file access
    const cacheDir = await this.ensureExtractedCache(id);
    const jsonPath = path.join(cacheDir, 'data', `${entityName}.json`);

    if (!fs.existsSync(jsonPath)) {
      throw new NotFoundException(`Entity "${entityName}" does not exist in backup snapshot #${id}.`);
    }

    let records: any[] = [];
    try {
      // Sanitized before searching, so omitted values cannot be probed through search either
      records = this.readExplorerRows(jsonPath);
    } catch {
      throw new InternalServerErrorException(`Failed to parse entity "${entityName}" snapshot data.`);
    }

    // Values only (field names, quotes and braces of the JSON never match), partial, ignoring case
    const search = String(query.search ?? '').trim().toLowerCase();
    if (search) {
      records = records.filter((r) => this.recordValues(r).some((value) => value.toLowerCase().includes(search)));
    }

    // Invalid values fall back to the defaults (a NaN page/limit returned an empty page); at most
    // 100 records per page (the explorer offers 10, 20 or 50)
    const parsedPage = parseInt(String(query.page ?? ''), 10);
    const parsedLimit = parseInt(String(query.limit ?? ''), 10);
    const page = Number.isFinite(parsedPage) ? Math.max(1, parsedPage) : 1;
    const limit = Number.isFinite(parsedLimit)
      ? Math.min(100, Math.max(1, parsedLimit))
      : 10;

    const totalCount = records.length;
    const skip = (page - 1) * limit;
    const paginated = records.slice(skip, skip + limit);

    return {
      entity: entityName,
      display_name: ENTITY_DISPLAY_NAMES[entityName] || entityName,
      total_count: totalCount,
      page,
      limit,
      records: paginated,
    };
  }

  /**
   * Explorer Detailed Record View API (Strictly Live-DB Independent)
   */
  async getExplorerRecordDetail(id: number, entityName: string, recordId: number): Promise<any> {
    entityName = this.explorerEntity(entityName); // validated before any file access
    const cacheDir = await this.ensureExtractedCache(id);
    const jsonPath = path.join(cacheDir, 'data', `${entityName}.json`);

    if (!fs.existsSync(jsonPath)) {
      throw new NotFoundException(`Entity "${entityName}" does not exist in backup snapshot #${id}.`);
    }

    const records = this.readExplorerRows(jsonPath);
    const targetRecord = records.find((r: any) => Number(r.id) === Number(recordId));

    if (!targetRecord) {
      throw new NotFoundException(`Record #${recordId} in "${entityName}" was not found in backup #${id}.`);
    }

    const relations: Record<string, any> = {};

    const readSnapshotFile = (file: string) => {
      const p = path.join(cacheDir, 'data', `${file}.json`);
      if (fs.existsSync(p)) {
        try {
          return this.readExplorerRows(p);
        } catch {}
      }
      return [];
    };

    if (entityName === 'invoices') {
      const clients = readSnapshotFile('clients');
      if (targetRecord.client_id) {
        relations.client = clients.find((c: any) => c.id === targetRecord.client_id) || null;
      }
      const items = readSnapshotFile('invoice_items');
      relations.items = items.filter((i: any) => i.invoice_id === targetRecord.id);
      const payments = readSnapshotFile('invoice_payments');
      relations.payments = payments.filter((p: any) => p.invoice_id === targetRecord.id);
    } else if (entityName === 'clients') {
      const projects = readSnapshotFile('projects');
      relations.projects = projects.filter((p: any) => p.client_id === targetRecord.id);
      const invoices = readSnapshotFile('invoices');
      relations.invoices = invoices.filter((i: any) => i.client_id === targetRecord.id);
      const leads = readSnapshotFile('leads');
      relations.leads = leads.filter((l: any) => l.client_id === targetRecord.id);
      const proposals = readSnapshotFile('proposals');
      relations.proposals = proposals.filter((pr: any) => pr.client_id === targetRecord.id);
    } else if (entityName === 'projects') {
      const clients = readSnapshotFile('clients');
      if (targetRecord.client_id) {
        relations.client = clients.find((c: any) => c.id === targetRecord.client_id) || null;
      }
      const milestones = readSnapshotFile('milestones');
      relations.milestones = milestones.filter((m: any) => m.project_id === targetRecord.id);
      const members = readSnapshotFile('project_members');
      relations.members = members.filter((m: any) => m.project_id === targetRecord.id);
      const tasks = readSnapshotFile('tasks');
      relations.tasks = tasks.filter((t: any) => t.project_id === targetRecord.id);
    } else if (entityName === 'tasks') {
      const projects = readSnapshotFile('projects');
      if (targetRecord.project_id) {
        relations.project = projects.find((p: any) => p.id === targetRecord.project_id) || null;
      }
      const files = readSnapshotFile('task_files');
      relations.files = files.filter((f: any) => f.task_id === targetRecord.id);
      const assignments = readSnapshotFile('task_assignments');
      relations.assignments = assignments.filter((a: any) => a.task_id === targetRecord.id);
      const comments = readSnapshotFile('task_comments');
      relations.comments = comments.filter((c: any) => c.task_id === targetRecord.id);
      const reviews = readSnapshotFile('task_reviews');
      const fileIds = relations.files.map((f: any) => f.id);
      relations.reviews = reviews.filter((r: any) => fileIds.includes(r.task_file_id));
    } else if (entityName === 'employees') {
      const users = readSnapshotFile('users');
      if (targetRecord.user_id) {
        relations.user = users.find((u: any) => u.id === targetRecord.user_id) || null;
      }
      const depts = readSnapshotFile('departments');
      if (targetRecord.department_id) {
        relations.department = depts.find((d: any) => d.id === targetRecord.department_id) || null;
      }
      const hrDocs = readSnapshotFile('hr_documents');
      relations.hr_documents = hrDocs.filter((d: any) => d.employee_id === targetRecord.id);
    } else if (entityName === 'proposals') {
      const clients = readSnapshotFile('clients');
      if (targetRecord.client_id) {
        relations.client = clients.find((c: any) => c.id === targetRecord.client_id) || null;
      }
      const leads = readSnapshotFile('leads');
      if (targetRecord.lead_id) {
        relations.lead = leads.find((l: any) => l.id === targetRecord.lead_id) || null;
      }
      const items = readSnapshotFile('proposal_items');
      relations.items = items.filter((i: any) => i.proposal_id === targetRecord.id);
    }

    const docs: any[] = [];
    const docsDir = path.join(cacheDir, 'documents');
    if (fs.existsSync(docsDir)) {
      if (entityName === 'invoices') {
        const safeInvNum = (targetRecord.invoice_number || `invoice_${targetRecord.id}`).replace(/[\/\\]/g, '_');
        const pdfRelPath = `documents/invoices/${safeInvNum}.pdf`;
        if (fs.existsSync(path.join(cacheDir, pdfRelPath))) {
          docs.push({ title: 'Invoice PDF', relative_path: pdfRelPath });
        }
      } else if (entityName === 'proposals') {
        const pdfRelPath = `documents/proposals/proposal_${targetRecord.id}.pdf`;
        if (fs.existsSync(path.join(cacheDir, pdfRelPath))) {
          docs.push({ title: 'Proposal PDF', relative_path: pdfRelPath });
        }
      } else if (entityName === 'hr_documents') {
        const pdfRelPath = `documents/hr/${targetRecord.doc_type}_${targetRecord.id}.pdf`;
        if (fs.existsSync(path.join(cacheDir, pdfRelPath))) {
          docs.push({ title: 'HR Document PDF', relative_path: pdfRelPath });
        }
      } else if (entityName === 'tasks') {
        const taskFiles = readSnapshotFile('task_files');
        const tFiles = taskFiles.filter((f: any) => f.task_id === targetRecord.id);
        for (const tf of tFiles) {
          if (tf.file_path) {
            const relPath = `documents/tasks/${path.basename(tf.file_path)}`;
            if (fs.existsSync(path.join(cacheDir, relPath))) {
              docs.push({ title: tf.file_path, relative_path: relPath });
            }
          }
        }
      }
    }

    return {
      entity: entityName,
      record: targetRecord,
      relations,
      documents: docs,
    };
  }

  /**
   * Explorer List All Snapshot Documents API
   */
  async getExplorerDocuments(id: number): Promise<any[]> {
    const cacheDir = await this.ensureExtractedCache(id);
    const docsDir = path.join(cacheDir, 'documents');

    if (!fs.existsSync(docsDir)) {
      return [];
    }

    const fileList: any[] = [];
    const walkSync = (currentDir: string) => {
      const entries = fs.readdirSync(currentDir, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(currentDir, entry.name);
        if (entry.isDirectory()) {
          walkSync(fullPath);
        } else if (entry.isFile()) {
          const relPath = path.relative(cacheDir, fullPath).replace(/\\/g, '/');
          const stat = fs.statSync(fullPath);
          fileList.push({
            filename: entry.name,
            relative_path: relPath,
            size_bytes: stat.size,
            category: relPath.split('/')[1] || 'general',
          });
        }
      }
    };

    walkSync(docsDir);
    return fileList;
  }

  /**
   * Explorer Stream / Download Document File Provider with Path Traversal Protection
   */
  async getExplorerDocumentPath(id: number, relativePath: unknown): Promise<{ filePath: string; filename: string }> {
    if (relativePath === undefined || relativePath === null || relativePath === '') {
      throw new BadRequestException('Query parameter "path" is required.');
    }
    // Validated before the archive is extracted or any file is touched
    const segments = this.documentPathSegments(relativePath);

    const cacheDir = await this.ensureExtractedCache(id);
    const docsRoot = path.resolve(cacheDir, 'documents');
    const filePath = path.resolve(docsRoot, ...segments);
    if (!this.isInside(docsRoot, filePath)) throw new BadRequestException('Invalid document path.');

    const notFound = () => new NotFoundException(`Requested document was not found in backup #${id}.`);
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) throw notFound();
    // A link inside documents/ must not lead out of this backup's documents/ either
    if (!this.isInside(fs.realpathSync(docsRoot), fs.realpathSync(filePath))) throw notFound();

    return { filePath, filename: path.basename(filePath) };
  }

  /**
   * The segments below documents/ of a document path from the explorer listing
   * ("documents/<category>/.../<file>", forward slashes). Anything else is a 400 that does not echo
   * the input: other backup files (data/, manifest.json, database/), absolute, drive or UNC paths,
   * backslashes, empty, "." or ".." segments, control characters, and percent-encoded dots,
   * separators or percent signs (double encoding).
   */
  private documentPathSegments(relativePath: unknown): string[] {
    const invalid = () => new BadRequestException('Invalid document path.');
    if (typeof relativePath !== 'string' || relativePath.length > 1024) throw invalid();
    if (/[\x00-\x1f\x7f\\]/.test(relativePath) || /%(2e|2f|5c|25|00)/i.test(relativePath)) throw invalid();
    const [root, ...segments] = relativePath.split('/');
    if (root !== 'documents' || segments.length === 0) throw invalid();
    if (segments.some((s) => s === '' || s === '.' || s === '..' || /^[a-z]:/i.test(s))) throw invalid();
    return segments;
  }

  /** True when `target` is strictly below `root` (whole path segments, not a string prefix). */
  private isInside(root: string, target: string): boolean {
    const rel = path.relative(root, target);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  }

  // ============================================================================
  // PHASE 2 STEP 1: SAFE RESTORE WORKFLOW ENGINE
  // ============================================================================

  /**
   * Pre-Restore Impact & Safety Preview API
   */
  async previewRestore(id: number, dto: RestorePreviewDto): Promise<any> {
    const record = await this.findOne(id);

    if (record.status !== BackupStatus.COMPLETED) {
      throw new BadRequestException(`Backup #${id} is not COMPLETED (status: ${record.status}).`);
    }
    const categorySelection = dto.restoreMode === 'CATEGORY' ? this.resolveCategoryRestore(record, dto.categories) : null;

    const isProduction = process.env.NODE_ENV === 'production';
    const allowProd = process.env.ALLOW_PRODUCTION_RESTORE === 'true';
    const productionBlocked = isProduction && !allowProd;

    const cacheDir = await this.ensureExtractedCache(id);
    const manifestPath = path.join(cacheDir, 'manifest.json');

    let manifest: any = null;
    if (fs.existsSync(manifestPath)) {
      try {
        manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      } catch {}
    }

    const isLegacy = !manifest || manifest.manifest_version !== '2.0';

    if (dto.restoreMode === 'CATEGORY' && isLegacy) {
      throw new BadRequestException('Category restore is not supported on legacy backups.');
    }

    const confirmationRequired = `RESTORE DATABASE ${id}`;
    let totalRecords = 0;
    const tablesAffected: string[] = [];

    const dataDir = path.join(cacheDir, 'data');
    if (fs.existsSync(dataDir)) {
      const files = fs.readdirSync(dataDir).filter((f) => f.endsWith('.json'));
      for (const file of files) {
        const tableName = file.replace('.json', '');
        // A category restore writes only the selected categories' tables
        if (categorySelection && !categorySelection.tables.includes(tableName)) continue;
        tablesAffected.push(tableName);
        try {
          const rows = JSON.parse(fs.readFileSync(path.join(dataDir, file), 'utf8'));
          totalRecords += Array.isArray(rows) ? rows.length : 0;
        } catch {}
      }
    }

    return {
      backup_id: id,
      filename: record.filename,
      backup_type: record.backup_type,
      restore_mode: dto.restoreMode,
      selected_categories: categorySelection ? categorySelection.categories : dto.categories || record.selected_categories || null,
      is_legacy: isLegacy,
      production_blocked: productionBlocked,
      production_warning: productionBlocked
        ? 'Production database restore is disabled by safety environment configuration (ALLOW_PRODUCTION_RESTORE is not true).'
        : null,
      confirmation_required: confirmationRequired,
      tables_affected: tablesAffected,
      total_records_in_snapshot: totalRecords,
      documents_in_snapshot: manifest?.total_documents || 0,
      pre_restore_backup_notice:
        'A full pre-restore safety backup will be automatically created before applying any changes to the database.',
    };
  }

  /**
   * Execute Restore Workflow Engine (Full SQL or Record-Scoped Category Restore)
   */
  async executeRestore(id: number, user: any, dto: TriggerRestoreDto): Promise<any> {
    const record = await this.findOne(id);

    if (record.status !== BackupStatus.COMPLETED) {
      throw new BadRequestException(`Backup #${id} is not COMPLETED (status: ${record.status}).`);
    }

    // 1. Production Safety Guard
    const isProduction = process.env.NODE_ENV === 'production';
    const allowProd = process.env.ALLOW_PRODUCTION_RESTORE === 'true';
    if (isProduction && !allowProd) {
      throw new ForbiddenException(
        'Production database restore is disabled by safety environment configuration. Set ALLOW_PRODUCTION_RESTORE=true to enable.',
      );
    }

    // 2. Strict Confirmation Code Check
    const expectedCode = `RESTORE DATABASE ${id}`;
    if (!dto.confirmationCode || dto.confirmationCode.trim() !== expectedCode) {
      throw new BadRequestException(
        `Invalid confirmation code. Must exactly match: ${expectedCode}`,
      );
    }

    // 3. Mode Validation
    if (!['FULL', 'CATEGORY'].includes(dto.restoreMode)) {
      throw new BadRequestException('Invalid restoreMode. Must be FULL or CATEGORY.');
    }

    // 4. Strategy Validation
    if (!['UPSERT', 'SKIP_EXISTING'].includes(dto.conflictStrategy)) {
      throw new BadRequestException('Invalid conflictStrategy. Must be UPSERT or SKIP_EXISTING.');
    }

    // 4b. Category selection: validated before the safety backup and any write
    const categorySelection = dto.restoreMode === 'CATEGORY' ? this.resolveCategoryRestore(record, dto.categories) : null;

    // 5. Active Concurrency Lock Check
    const running = await this.prisma.backupRecord.findFirst({
      where: {
        status: { in: [BackupStatus.PENDING, BackupStatus.RUNNING] },
      },
    });
    if (running) {
      throw new ConflictException('Another backup or restore operation is currently in progress.');
    }

    // 6. Extracted Cache & Legacy Check
    const cacheDir = await this.ensureExtractedCache(id);
    const manifestPath = path.join(cacheDir, 'manifest.json');
    let manifest: any = null;
    if (fs.existsSync(manifestPath)) {
      try {
        manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      } catch {}
    }

    const isLegacy = !manifest || manifest.manifest_version !== '2.0';
    if (dto.restoreMode === 'CATEGORY' && isLegacy) {
      throw new BadRequestException('Category restore is not supported on legacy backups.');
    }

    // 7. Automatic Pre-Restore FULL_SYSTEM Safety Backup
    this.logger.log(`Triggering pre-restore FULL_SYSTEM safety backup before restoring #${id}...`);
    let preRestoreRecord: BackupRecord;
    try {
      preRestoreRecord = await this.generateBackup(user, {
        backupType: BackupType.FULL_SYSTEM,
      });

      // Await safety backup completion
      let preStatus: BackupStatus = BackupStatus.PENDING;
      for (let i = 0; i < 60; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        const cur = await this.findOne(preRestoreRecord.id);
        preStatus = cur.status;
        if (preStatus === BackupStatus.COMPLETED || preStatus === BackupStatus.FAILED) break;
      }

      if (preStatus !== BackupStatus.COMPLETED) {
        throw new InternalServerErrorException(
          'Pre-restore safety backup failed. Restore operation aborted to prevent data loss.',
        );
      }
      this.logger.log(`Pre-restore safety backup #${preRestoreRecord.id} completed successfully.`);
    } catch (err) {
      this.logger.error(`Pre-restore safety backup error: ${err.message}`);
      throw new InternalServerErrorException(`Pre-restore safety backup failed: ${err.message}`);
    }

    // 8. Execute Database & File Restore
    try {
      let categoryResult: CategoryRestoreResult | null = null;
      let userRolesReconciliation: UserRolesReconciliation | null = null;
      let employeeCodeRestore: EmployeeCodeRestore | null = null;
      if (dto.restoreMode === 'FULL') {
        const sqlPath = path.join(cacheDir, 'database', 'database.sql');
        if (!fs.existsSync(sqlPath)) {
          throw new NotFoundException(`Database dump file database.sql was not found in backup #${id}.`);
        }
        await this.runFullSqlRestore(sqlPath);
        // Directly after the SQL import, before anything else: user_roles must match the restored users
        userRolesReconciliation = await this.reconcileUserRolesAfterFullRestore(sqlPath);
        // A dump made before Employee Codes recreates users without the column the app now reads
        employeeCodeRestore = await this.ensureEmployeeCodeColumnAfterFullRestore();
        await this.restoreMediaFiles(cacheDir, 'FULL');
      } else {
        categoryResult = await this.runCategoryJsonRestore(cacheDir, categorySelection!.tables, dto.conflictStrategy);
        await this.restoreMediaFiles(cacheDir, 'CATEGORY');
      }

      return {
        message: 'Restore operation completed successfully.',
        backup_id: id,
        pre_restore_backup_id: preRestoreRecord.id,
        restore_mode: dto.restoreMode,
        conflict_strategy: dto.conflictStrategy,
        ...(categoryResult ? { selected_categories: categorySelection!.categories, ...categoryResult } : {}),
        ...(userRolesReconciliation ? { user_roles_reconciliation: userRolesReconciliation } : {}),
        ...(employeeCodeRestore?.column_added ? { employee_code_restore: employeeCodeRestore } : {}),
        completed_at: new Date().toISOString(),
      };
    } catch (err) {
      this.logger.error(`Restore operation failed for backup #${id}: ${err.message}`, err.stack);
      throw new InternalServerErrorException(
        `Restore operation failed: ${err.message}. A pre-restore safety backup (#${preRestoreRecord.id}) exists to revert the database state.`,
      );
    }
  }

  /**
   * Helper to strip relation fields and non-scalar properties from snapshot rows
   */
  private stripRelationFields(row: Record<string, any>): Record<string, any> {
    const clean = { ...row };
    const relationKeys = [
      '_documents',
      'client_name',
      'total_paid',
      'balance',
      'items',
      'payments',
      'client',
      'lead',
      'user',
      'project',
      'department',
      'role',
      'milestones',
      'members',
      'tasks',
      'employee',
      'hr_documents',
      'assignments',
      'followups',
      'files',
      'reviews',
      'comments',
      'sales_exec',
      'assigned_by',
      'portal_user',
      'performed_by',
      'uploaded_by',
      'reviewer',
      'task_type',
      'parent_task',
      'activity_logs',
      'progresses',
    ];

    for (const key of relationKeys) {
      delete clean[key];
    }

    for (const key of Object.keys(clean)) {
      if (
        typeof clean[key] === 'string' &&
        /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2})?/.test(clean[key])
      ) {
        clean[key] = new Date(clean[key]);
      }
    }

    return clean;
  }

  /**
   * Run Full MySQL Dump SQL Restore using child process STDIN pipe for cross-platform safety
   */
  private async runFullSqlRestore(sqlPath: string): Promise<void> {
    const creds = this.parseDatabaseUrl();

    return new Promise<void>((resolve, reject) => {
      const child = spawn(
        'mysql',
        ['--host=' + creds.host, '--port=' + creds.port, '--user=' + creds.username, creds.database],
        { env: { ...process.env, MYSQL_PWD: creds.password } },
      );

      let stderrOutput = '';
      child.stderr.on('data', (data) => {
        stderrOutput += data.toString();
      });

      child.on('error', (err) => {
        this.logger.error(`Failed to spawn mysql client: ${err.message}`);
        reject(new InternalServerErrorException(`Failed to spawn mysql client: ${err.message}`));
      });

      child.on('close', (code) => {
        if (code !== 0) {
          this.logger.error(`mysql restore process exited with code ${code}: ${stderrOutput}`);
          reject(new InternalServerErrorException(`Full SQL restore failed: ${stderrOutput || 'mysql process exited with code ' + code}`));
        } else {
          resolve();
        }
      });

      const readStream = fs.createReadStream(sqlPath);
      readStream.pipe(child.stdin);
    });
  }

  /** True when the SQL dump creates `tableName` (mysqldump writes "CREATE TABLE `name` (" at the start of a line). */
  private async sqlDumpDefinesTable(sqlPath: string, tableName: string): Promise<boolean> {
    const marker = `CREATE TABLE \`${tableName}\``;
    const input = fs.createReadStream(sqlPath, { encoding: 'utf8' });
    const lines = readline.createInterface({ input, crlfDelay: Infinity });
    try {
      for await (const line of lines) {
        if (line.startsWith(marker)) return true;
      }
      return false;
    } finally {
      lines.close();
      input.destroy();
    }
  }

  /**
   * Makes user_roles consistent with the users a FULL restore just wrote, in one transaction.
   *
   * mysqldump drops and recreates only the tables in the dump, so after restoring a dump made before
   * multi-role (no user_roles table in it) the table would still hold the rows from BEFORE the
   * restore: stale roles, possibly for other users with the same ids. Those must never survive:
   * - older dump (no user_roles): every row is deleted and rebuilt as one row per user from the
   *   restored users.role_id (primary role), as the user_roles migration's backfill does;
   * - newer dump (user_roles restored from the backup): its rows are kept, except rows whose user or
   *   role does not exist (possible because the import runs with FOREIGN_KEY_CHECKS=0), and a row is
   *   added for any users.role_id that has none, so the primary role is always among the user's roles.
   * Users whose role_id points to a missing role get no row (they are counted, not invented).
   */
  private async reconcileUserRolesAfterFullRestore(sqlPath: string): Promise<UserRolesReconciliation> {
    const dumpHasUserRoles = await this.sqlDumpDefinesTable(sqlPath, 'user_roles');

    const result = await this.prisma.$transaction(async (tx) => {
      const removed = dumpHasUserRoles
        ? await tx.$executeRaw`
            DELETE ur FROM user_roles ur
            LEFT JOIN users u ON u.id = ur.user_id
            LEFT JOIN roles r ON r.id = ur.role_id
            WHERE u.id IS NULL OR r.id IS NULL`
        : await tx.$executeRaw`DELETE FROM user_roles`;

      const inserted = await tx.$executeRaw`
        INSERT INTO user_roles (user_id, role_id, created_at)
        SELECT u.id, u.role_id, CURRENT_TIMESTAMP(3)
        FROM users u
        JOIN roles r ON r.id = u.role_id
        WHERE NOT EXISTS (SELECT 1 FROM user_roles ur WHERE ur.user_id = u.id AND ur.role_id = u.role_id)`;

      const missing = await tx.$queryRaw<{ n: bigint | number }[]>`
        SELECT COUNT(*) AS n FROM users u
        LEFT JOIN roles r ON r.id = u.role_id
        WHERE u.role_id IS NOT NULL AND r.id IS NULL`;

      return { removed, inserted, missingRole: Number(missing?.[0]?.n ?? 0) };
    });

    const reconciliation: UserRolesReconciliation = {
      source: dumpHasUserRoles ? 'backup' : 'rebuilt_from_primary_role',
      removed_rows: Number(result.removed),
      inserted_primary_rows: Number(result.inserted),
      users_with_missing_primary_role: result.missingRole,
    };
    this.logger.log(
      `user_roles after FULL restore: source=${reconciliation.source}, removed=${reconciliation.removed_rows}, ` +
        `inserted=${reconciliation.inserted_primary_rows}, users with missing primary role=${reconciliation.users_with_missing_primary_role}`,
    );
    return reconciliation;
  }

  /**
   * After a FULL restore: users.employee_code must exist. A dump made before Employee Codes recreates
   * `users` without it, and every user query would then fail. The column and unique index are added
   * back and the approved backfill rule is re-applied (staff with a 2026 joining date get GS-26-<id>;
   * others stay empty for review, as in the production package). A dump that has the column is left as is.
   */
  private async ensureEmployeeCodeColumnAfterFullRestore(): Promise<EmployeeCodeRestore> {
    const present = await this.prisma.$queryRaw<{ n: bigint | number }[]>`
      SELECT COUNT(*) AS n FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'employee_code'`;
    if (Number(present?.[0]?.n ?? 0) > 0) return { column_added: false, backfilled_2026_codes: 0 };

    // DDL commits on its own in MySQL, so these are not in a transaction
    await this.prisma.$executeRaw`ALTER TABLE users ADD COLUMN employee_code VARCHAR(20) NULL`;
    await this.prisma.$executeRaw`CREATE UNIQUE INDEX users_employee_code_key ON users(employee_code)`;
    const backfilled = await this.prisma.$executeRaw`
      UPDATE users u
      LEFT JOIN roles r ON r.id = u.role_id
      SET u.employee_code = CONCAT('GS-26-', IF(u.id < 1000, LPAD(u.id, 3, '0'), u.id))
      WHERE u.employee_code IS NULL
        AND u.joining_date >= '2026-01-01' AND u.joining_date < '2027-01-01'
        AND (r.name IS NULL OR r.name <> 'CLIENT')
        AND NOT EXISTS (
          SELECT 1 FROM user_roles ur JOIN roles cr ON cr.id = ur.role_id
          WHERE ur.user_id = u.id AND cr.name = 'CLIENT'
        )`;
    this.logger.warn(
      `FULL restore: the dump had no users.employee_code; the column was added and ${Number(backfilled)} 2026 staff codes were restored. ` +
        'Other staff codes must be reassigned through the reviewed Employee Code step.',
    );
    return { column_added: true, backfilled_2026_codes: Number(backfilled) };
  }

  /**
   * Validates a CATEGORY restore selection; returns the (de-duplicated) categories and the tables
   * they may write, in restore order. A missing or empty selection is rejected (there is no
   * fallback to every table), as are unknown values, CUSTOM, and categories that a CATEGORY backup
   * does not contain.
   */
  private resolveCategoryRestore(
    record: { id: number; backup_type?: BackupType; selected_categories?: unknown },
    raw: unknown,
  ): { categories: BackupCategory[]; tables: string[] } {
    if (!Array.isArray(raw) || raw.length === 0) {
      throw new BadRequestException('Select at least one category for a category restore.');
    }
    const restorable = Object.keys(CATEGORY_RESTORE_TABLES);
    const categories = [...new Set(raw as unknown[])];
    for (const category of categories) {
      // The value is not echoed back: it is arbitrary request input
      if (typeof category !== 'string' || !(Object.values(BackupCategory) as string[]).includes(category)) {
        throw new BadRequestException(`Invalid category. Must be one of: ${restorable.join(', ')}.`);
      }
      if (!restorable.includes(category)) {
        throw new BadRequestException(`The ${category} category cannot be restored.`);
      }
    }
    if (record.backup_type === BackupType.CATEGORY) {
      const contained = Array.isArray(record.selected_categories) ? (record.selected_categories as unknown[]) : [];
      const missing = categories.filter((c) => !contained.includes(c));
      if (missing.length > 0) {
        throw new BadRequestException(
          `Backup #${record.id} does not contain: ${missing.join(', ')}. It contains: ${contained.join(', ') || 'no categories'}.`,
        );
      }
    }
    const allowed = new Set(categories.flatMap((c) => CATEGORY_RESTORE_TABLES[c as keyof typeof CATEGORY_RESTORE_TABLES]));
    return {
      categories: categories as BackupCategory[],
      tables: this.categoryTopologicalTables.filter((table) => allowed.has(table)),
    };
  }

  /** Rows of data/<table>.json in an extracted backup; null when the backup has no such file. Throws when unreadable. */
  private readSnapshotRows(dataDir: string, table: string): any[] | null {
    const jsonPath = path.join(dataDir, `${table}.json`);
    if (!fs.existsSync(jsonPath)) return null;
    const rows = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    if (!Array.isArray(rows)) throw new Error(`${table}.json is not an array`);
    return rows;
  }

  /** Snapshot row -> write data: relation fields removed, and never a password or the redaction placeholder. */
  private toCategoryRestoreData(row: Record<string, any>): Record<string, any> {
    const data = this.stripRelationFields(row);
    delete data.password;
    for (const key of Object.keys(data)) {
      if (data[key] === SNAPSHOT_REDACTED) delete data[key];
    }
    return data;
  }

  /**
   * Snapshot row -> write data for proposal_templates / proposal_template_versions: only the table's own
   * columns, dates parsed only in date columns (a name or note that starts with a date stays text), and
   * JSON NULL written as a database NULL.
   */
  private toProposalTemplateRestoreData(table: string, row: Record<string, any>): Record<string, any> {
    const data: Record<string, any> = {};
    for (const column of PROPOSAL_TEMPLATE_RESTORE_COLUMNS[table]) {
      if (!(column in row)) continue;
      const value = row[column];
      if (PROPOSAL_TEMPLATE_DATE_COLUMNS.has(column)) data[column] = value === null ? null : new Date(value);
      else if (PROPOSAL_TEMPLATE_JSON_COLUMNS.has(column)) data[column] = value === null ? Prisma.DbNull : value;
      else data[column] = value;
    }
    return data;
  }

  /**
   * Snapshot row -> write data for a COLUMN_RESTORE_TABLES table (holidays, leave): only the table's own columns,
   * dates parsed in date columns only.
   */
  private toColumnRestoreData(table: string, row: Record<string, any>): Record<string, any> {
    const spec = COLUMN_RESTORE_TABLES[table];
    const data: Record<string, any> = {};
    for (const column of spec.columns) {
      if (!(column in row)) continue;
      const value = row[column];
      data[column] = spec.dates.has(column) && value !== null && value !== undefined ? new Date(value) : value;
    }
    return data;
  }

  /**
   * Restores `tables` (from resolveCategoryRestore) from the backup's JSON snapshots, parents first.
   * Rows are written one at a time without a transaction, so the result counts exactly what was
   * restored, skipped and failed. Failures name the table and the Prisma error code only: database
   * messages can quote row values.
   */
  private async runCategoryJsonRestore(
    cacheDir: string,
    tables: string[],
    strategy: ConflictStrategy,
  ): Promise<CategoryRestoreResult> {
    const dataDir = path.join(cacheDir, 'data');
    const result: CategoryRestoreResult = { restored_tables: [], attempted: 0, restored: 0, skipped: 0, failed: 0 };
    const failedByTable: Record<string, number> = {};
    const unreadable: string[] = [];

    // users, roles, departments and task_types are deliberately absent (see CATEGORY_RESTORE_TABLES)
    const modelMap: Record<string, any> = {
      clients: this.prisma.client,
      leads: this.prisma.lead,
      lead_assignments: this.prisma.leadAssignment,
      lead_followups: this.prisma.leadFollowup,
      portal_user_audit: this.prisma.portalUserAudit,
      projects: this.prisma.project,
      milestones: this.prisma.milestone,
      project_members: this.prisma.projectMember,
      project_activity_logs: this.prisma.projectActivityLog,
      tasks: this.prisma.task,
      task_assignments: this.prisma.taskAssignment,
      task_progress: this.prisma.taskProgress,
      task_files: this.prisma.taskFile,
      task_reviews: this.prisma.taskReview,
      task_comments: this.prisma.taskComment,
      invoices: this.prisma.invoice,
      invoice_items: this.prisma.invoiceItem,
      invoice_payments: this.prisma.invoicePayment,
      proposal_templates: this.prisma.proposalTemplate,
      proposal_template_versions: this.prisma.proposalTemplateVersion,
      proposals: this.prisma.proposal,
      proposal_items: this.prisma.proposalItem,
      employees: this.prisma.employee,
      hr_documents: this.prisma.hRDocument,
      holidays: this.prisma.holiday,
      leave_requests: this.prisma.leaveRequest,
      leave_request_history: this.prisma.leaveRequestHistory,
    };

    // Users are never restored by a category restore: an author reference to a user that does not exist in
    // the target database is cleared (the columns are nullable, ON DELETE SET NULL) instead of failing the row.
    const knownUsers = new Map<number, boolean>();
    const userExists = async (id: number) => {
      if (!knownUsers.has(id)) knownUsers.set(id, !!(await this.prisma.user.findUnique({ where: { id }, select: { id: true } })));
      return knownUsers.get(id)!;
    };

    for (const table of this.categoryTopologicalTables) {
      if (!tables.includes(table)) continue;
      const delegate = modelMap[table];
      if (!delegate) continue;

      let rows: any[] | null;
      try {
        rows = this.readSnapshotRows(dataDir, table);
      } catch {
        this.logger.warn(`Category restore: snapshot file ${table}.json could not be read; table not restored.`);
        unreadable.push(table);
        continue;
      }
      if (rows === null) continue; // not in this backup
      result.restored_tables.push(table);

      const isTemplateTable = table in PROPOSAL_TEMPLATE_RESTORE_COLUMNS;
      const columnSpec = COLUMN_RESTORE_TABLES[table];
      for (const row of rows) {
        result.attempted++;
        const data = isTemplateTable
          ? this.toProposalTemplateRestoreData(table, row)
          : columnSpec
            ? this.toColumnRestoreData(table, row)
            : this.toCategoryRestoreData(row);

        try {
          if (isTemplateTable || columnSpec) {
            for (const key of isTemplateTable ? PROPOSAL_TEMPLATE_USER_COLUMNS : columnSpec.users) {
              if (typeof data[key] === 'number' && !(await userExists(data[key]))) data[key] = null;
            }
          }
          const existing = await delegate.findUnique({ where: { id: data.id } });
          if (existing && table === 'proposal_template_versions') {
            // Published versions are immutable: never overwritten, even with UPSERT. Different content under the
            // same id is a conflict, reported (ids only) and skipped.
            if (existing.content_sha256 !== data.content_sha256) {
              this.logger.warn(`Category restore: proposal_template_versions row #${Number(data.id) || '?'} differs from the existing version; kept the existing one.`);
            }
            result.skipped++;
          } else if (existing) {
            if (strategy === 'UPSERT') {
              await delegate.update({ where: { id: data.id }, data });
              result.restored++;
            } else {
              result.skipped++;
            }
          } else {
            await delegate.create({ data });
            result.restored++;
          }
        } catch (rowErr: any) {
          result.failed++;
          failedByTable[table] = (failedByTable[table] || 0) + 1;
          this.logger.warn(`Category restore: ${table} row #${Number(data.id) || '?'} failed (${rowErr?.code || rowErr?.name || 'error'}).`);
        }
      }
    }

    this.logger.log(
      `Category Restore Completed: Attempted=${result.attempted}, Restored=${result.restored}, Skipped=${result.skipped}, Failed=${result.failed}, Unreadable=${unreadable.length}`,
    );

    if (result.failed > 0 || unreadable.length > 0) {
      const problems = [
        result.failed > 0
          ? `${result.failed} of ${result.attempted} record(s) could not be restored (${Object.entries(failedByTable).map(([table, n]) => `${table}: ${n}`).join(', ')})`
          : null,
        unreadable.length > 0 ? `unreadable snapshot file(s): ${unreadable.join(', ')}` : null,
      ].filter(Boolean);
      throw new InternalServerErrorException(
        `Category restore partially failed: ${problems.join('; ')}. ${result.restored} record(s) were restored and ` +
          `${result.skipped} skipped; restored records were not rolled back.`,
      );
    }
    return result;
  }

  /**
   * Restore Media / File Storage Assets
   */
  private async restoreMediaFiles(cacheDir: string, mode: 'FULL' | 'CATEGORY'): Promise<void> {
    const srcDir = mode === 'FULL' ? path.join(cacheDir, 'media') : path.join(cacheDir, 'documents');
    if (!fs.existsSync(srcDir)) return;

    const copyRecursive = (src: string, dest: string) => {
      if (!fs.existsSync(src)) return;
      const entries = fs.readdirSync(src, { withFileTypes: true });
      this.ensureDirectoryExists(dest);
      for (const entry of entries) {
        const srcPath = path.join(src, entry.name);
        const destPath = path.join(dest, entry.name);
        if (entry.isDirectory()) {
          copyRecursive(srcPath, destPath);
        } else if (entry.isFile()) {
          fs.copyFileSync(srcPath, destPath);
        }
      }
    };

    copyRecursive(srcDir, this.mediaRoot);
  }
}
