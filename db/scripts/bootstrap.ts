import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { Client } from 'pg';
import { DB_NAME_PREFIX } from '@app/shared-types';

const REQUIRED_EXTENSIONS = ['vector', 'unaccent', 'pg_trgm', 'pgcrypto'] as const;
const TARGET_DATABASES = ['chatbox_dev', 'chatbox_test_template'] as const;
const MANAGED_ROLES = [
  { role: 'app_chat', passwordEnv: 'APP_CHAT_PASSWORD' },
  { role: 'app_worker', passwordEnv: 'APP_WORKER_PASSWORD' },
  { role: 'app_admin', passwordEnv: 'APP_ADMIN_PASSWORD' },
  { role: 'app_report', passwordEnv: 'APP_REPORT_PASSWORD' },
] as const;

const VALID_IDENT_REGEX = /^[a-z_][a-z0-9_]*$/;

export class BootstrapError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BootstrapError';
  }
}

export class RoleConflictError extends BootstrapError {
  constructor(public readonly roleName: string) {
    super(
      `Role "${roleName}" đã tồn tại trên cụm PostgreSQL nhưng KHÔNG có COMMENT 'chatbox'. ` +
        'DỪNG để tránh ghi đè role của dự án khác. Vui lòng báo teamlead kiểm tra.',
    );
    this.name = 'RoleConflictError';
  }
}

export function assertChatboxDbName(dbName: string): void {
  if (!dbName.startsWith(DB_NAME_PREFIX) || !VALID_IDENT_REGEX.test(dbName)) {
    throw new BootstrapError(
      `Tên database "${dbName}" không hợp lệ: bắt buộc bắt đầu bằng "${DB_NAME_PREFIX}" và chỉ gồm chữ thường, số, gạch dưới.`,
    );
  }
}

function quoteIdent(ident: string): string {
  if (!VALID_IDENT_REGEX.test(ident)) {
    throw new BootstrapError(`Invalid SQL identifier: "${ident}"`);
  }
  return `"${ident}"`;
}

function withDatabase(rawUrl: string, dbName: string): string {
  const parsed = new URL(rawUrl);
  parsed.pathname = `/${dbName}`;
  return parsed.toString();
}

export function loadEnvLocal(startDir: string = process.cwd()): void {
  let dir = path.resolve(startDir);
  for (let depth = 0; depth < 6; depth += 1) {
    const candidate = path.join(dir, '.env.local');
    if (fs.existsSync(candidate)) {
      dotenv.config({ path: candidate, override: false });
      return;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
}

export interface BootstrapOptions {
  databases?: readonly string[];
  roles?: readonly { role: string; passwordEnv: string }[];
  silent?: boolean;
}

export interface BootstrapResult {
  databasesCreated: string[];
  databasesExisting: string[];
  rolesCreated: string[];
  rolesUpdated: string[];
  extensionsEnsured: string[];
}

/**
 * Same advisory lock key as `@app/test-infra` (postgres.ts). ALTER ROLE is cluster-wide, so two
 * concurrent bootstraps would otherwise fail with "tuple concurrently updated".
 */
const INFRA_LOCK_KEY = 'chatbox_test_template_setup';

export async function runBootstrap(
  env: NodeJS.ProcessEnv = process.env,
  options: BootstrapOptions = {},
): Promise<BootstrapResult> {
  const superuserUrl = env['LOCAL_PG_SUPERUSER_URL'];
  const roles = options.roles ?? MANAGED_ROLES;
  const databases = options.databases ?? TARGET_DATABASES;

  const missing: string[] = [];
  if (!superuserUrl || superuserUrl.trim().length === 0) {
    missing.push('LOCAL_PG_SUPERUSER_URL');
  }
  for (const r of roles) {
    const val = env[r.passwordEnv];
    if (!val || val.trim().length === 0) {
      missing.push(r.passwordEnv);
    }
  }
  if (missing.length > 0) {
    throw new BootstrapError(
      `Thiếu biến môi trường bắt buộc cho infra:bootstrap: ${missing.join(', ')}. ` +
        'Vui lòng khai báo trong .env.local (không commit).',
    );
  }

  for (const dbName of databases) {
    assertChatboxDbName(dbName);
  }

  const log = (msg: string): void => {
    if (!options.silent) {
      process.stdout.write(`${msg}\n`);
    }
  };

  const result: BootstrapResult = {
    databasesCreated: [],
    databasesExisting: [],
    rolesCreated: [],
    rolesUpdated: [],
    extensionsEnsured: [],
  };

  const adminClient = new Client({ connectionString: superuserUrl });
  await adminClient.connect();
  try {
    // Held until adminClient disconnects, i.e. also while extensions are being ensured below
    await adminClient.query('SELECT pg_advisory_lock(hashtext($1))', [INFRA_LOCK_KEY]);

    // (a) Verify required OS-level extensions exist in pg_available_extensions BEFORE modifying anything
    const extAvail = await adminClient.query<{ name: string }>(
      'SELECT name FROM pg_available_extensions WHERE name = ANY($1::text[])',
      [REQUIRED_EXTENSIONS],
    );
    const availableSet = new Set(extAvail.rows.map((r) => r.name));
    const missingExts = REQUIRED_EXTENSIONS.filter((ext) => !availableSet.has(ext));
    if (missingExts.length > 0) {
      throw new BootstrapError(
        `Thiếu extension ở mức hệ điều hành trên PostgreSQL: ${missingExts.join(', ')}. ` +
          'Xem hướng dẫn cài đặt trong ops/postgres/README.md. Không tự cài đè.',
      );
    }

    // (b) Create or verify managed roles with COMMENT ON ROLE ... IS 'chatbox'
    for (const r of roles) {
      const password = env[r.passwordEnv] as string;
      const check = await adminClient.query<{ rolname: string; description: string | null }>(
        `SELECT r.rolname, pg_catalog.shobj_description(r.oid, 'pg_authid') AS description
         FROM pg_catalog.pg_roles r
         WHERE r.rolname = $1`,
        [r.role],
      );

      const escapedPassword = adminClient.escapeLiteral(password);
      const roleIdent = quoteIdent(r.role);

      if (check.rows.length === 0) {
        await adminClient.query(`CREATE ROLE ${roleIdent} LOGIN PASSWORD ${escapedPassword}`);
        await adminClient.query(`COMMENT ON ROLE ${roleIdent} IS 'chatbox'`);
        result.rolesCreated.push(r.role);
        log(`[OK] Created role ${r.role} (comment='chatbox')`);
      } else {
        const existingDesc = check.rows[0]?.description ?? null;
        if (existingDesc !== 'chatbox') {
          throw new RoleConflictError(r.role);
        }
        await adminClient.query(`ALTER ROLE ${roleIdent} WITH LOGIN PASSWORD ${escapedPassword}`);
        result.rolesUpdated.push(r.role);
        log(`[OK] Verified existing chatbox role ${r.role}`);
      }
    }

    // (c) Create target databases owned by app_admin (if app_admin exists)
    const ownerRole = roles.some((r) => r.role === 'app_admin') ? 'app_admin' : null;
    for (const dbName of databases) {
      const dbIdent = quoteIdent(dbName);
      const existsRes = await adminClient.query<{ datname: string }>(
        'SELECT datname FROM pg_database WHERE datname = $1',
        [dbName],
      );

      if (existsRes.rows.length === 0) {
        const ownerClause = ownerRole ? ` OWNER ${quoteIdent(ownerRole)}` : '';
        await adminClient.query(`CREATE DATABASE ${dbIdent}${ownerClause} ENCODING 'UTF8'`);
        result.databasesCreated.push(dbName);
        log(`[OK] Created database ${dbName}`);
      } else {
        if (ownerRole) {
          await adminClient.query(`ALTER DATABASE ${dbIdent} OWNER TO ${quoteIdent(ownerRole)}`);
        }
        result.databasesExisting.push(dbName);
        log(`[OK] Database ${dbName} already exists`);
      }

      await adminClient.query(`REVOKE CONNECT ON DATABASE ${dbIdent} FROM PUBLIC`);
      for (const r of roles) {
        await adminClient.query(`GRANT CONNECT ON DATABASE ${dbIdent} TO ${quoteIdent(r.role)}`);
      }
    }

    // (d) Connect to each target DB to ensure extensions and schema ownership
    for (const dbName of databases) {
      const dbClient = new Client({
        connectionString: withDatabase(superuserUrl as string, dbName),
      });
      await dbClient.connect();
      try {
        for (const ext of REQUIRED_EXTENSIONS) {
          await dbClient.query(`CREATE EXTENSION IF NOT EXISTS ${quoteIdent(ext)}`);
          result.extensionsEnsured.push(`${dbName}.${ext}`);
        }
        if (roles.some((r) => r.role === 'app_admin')) {
          await dbClient.query('ALTER SCHEMA public OWNER TO "app_admin"');
        }
        log(`[OK] Extensions ensured in ${dbName}: ${REQUIRED_EXTENSIONS.join(', ')}`);
      } finally {
        await dbClient.end();
      }
    }
  } finally {
    await adminClient.end();
  }

  return result;
}

async function main(): Promise<void> {
  loadEnvLocal();
  try {
    await runBootstrap(process.env);
    process.stdout.write('Bootstrap completed successfully.\n');
    process.exit(0);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown bootstrap error';
    process.stderr.write(`[ERROR] ${message}\n`);
    process.exit(1);
  }
}

if (require.main === module) {
  void main();
}
