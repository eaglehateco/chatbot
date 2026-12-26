import crypto from 'node:crypto';
import path from 'node:path';
import { Client, Pool } from 'pg';
import { runner as runMigrations } from 'node-pg-migrate';
import {
  assertChatboxDbName,
  buildRoleUrl,
  findRepoRoot,
  loadTestInfraEnv,
  withDatabaseUrl,
} from './guards';

const TEMPLATE_DB = 'chatbox_test_template';
const E2E_DB = 'chatbox_e2e';
const CLONE_MAX_ATTEMPTS = 6;
/** Serializes bootstrap, template migration and cloning. Same key as db/scripts/bootstrap.ts. */
const INFRA_LOCK_KEY = 'chatbox_test_template_setup';

export interface TestDbHandle {
  dbName: string;
  /** app_chat connection URL */
  url: string;
  /** app_worker connection URL */
  workerUrl: string;
  /** app_admin connection URL */
  adminUrl: string;
  /** app_report connection URL */
  reportUrl: string;
  /** Pool connected as app_admin (convenient for test setup/assertions) */
  pool: Pool;
  drop(): Promise<void>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function terminateConnections(adminClient: Client, dbName: string): Promise<void> {
  await adminClient.query(
    `SELECT pg_terminate_backend(pid)
     FROM pg_stat_activity
     WHERE datname = $1 AND pid <> pg_backend_pid()`,
    [dbName],
  );
}

/**
 * Vitest globalSetup: migrates `chatbox_test_template` once before workers start.
 * Uses a PostgreSQL session advisory lock so concurrent invocations never race.
 */
export async function globalSetup(): Promise<void> {
  const env = loadTestInfraEnv();
  const repoRoot = findRepoRoot();
  const migrationsDir = path.join(repoRoot, 'db', 'migrations');

  const lockClient = new Client({ connectionString: env.localPgSuperuserUrl });
  await lockClient.connect();
  try {
    await lockClient.query('SELECT pg_advisory_lock(hashtext($1))', [INFRA_LOCK_KEY]);

    const exists = await lockClient.query<{ datname: string }>(
      'SELECT datname FROM pg_database WHERE datname = $1',
      [TEMPLATE_DB],
    );
    if (exists.rows.length === 0) {
      throw new Error(
        `Database "${TEMPLATE_DB}" chưa tồn tại. Hãy chạy "pnpm infra:bootstrap" trước khi chạy test tích hợp.`,
      );
    }
    await terminateConnections(lockClient, TEMPLATE_DB);

    const templateAdminUrl = buildRoleUrl(
      env.localPgSuperuserUrl,
      'app_admin',
      env.appAdminPassword,
      TEMPLATE_DB,
    );
    await runMigrations({
      databaseUrl: templateAdminUrl,
      dir: migrationsDir,
      direction: 'up',
      migrationsTable: 'pgmigrations',
      checkOrder: true,
      verbose: false,
      log: () => undefined,
    });

    // Terminate any leftover migration connections so template is immediately cloneable
    await terminateConnections(lockClient, TEMPLATE_DB);
  } finally {
    await lockClient
      .query('SELECT pg_advisory_unlock(hashtext($1))', [INFRA_LOCK_KEY])
      .catch(() => undefined);
    await lockClient.end().catch(() => undefined);
  }
}

async function cloneDatabase(
  targetDbName: string,
  templateDbName: string,
  dropIfExists: boolean,
): Promise<TestDbHandle> {
  assertChatboxDbName(targetDbName);
  assertChatboxDbName(templateDbName);
  if (targetDbName === 'chatbox_dev' || targetDbName === TEMPLATE_DB) {
    throw new Error(`Từ chối tạo/ghi đè DB bảo vệ "${targetDbName}" trong test.`);
  }

  const env = loadTestInfraEnv();
  const adminClient = new Client({ connectionString: env.localPgSuperuserUrl });
  await adminClient.connect();

  try {
    // Cloning terminates template connections, so it must not overlap a running migration/bootstrap
    await adminClient.query('SELECT pg_advisory_lock(hashtext($1))', [INFRA_LOCK_KEY]);

    if (dropIfExists) {
      await terminateConnections(adminClient, targetDbName);
      await adminClient.query(`DROP DATABASE IF EXISTS "${targetDbName}"`);
    }

    let lastErr: unknown;
    for (let attempt = 1; attempt <= CLONE_MAX_ATTEMPTS; attempt += 1) {
      try {
        await terminateConnections(adminClient, templateDbName);
        await adminClient.query(
          `CREATE DATABASE "${targetDbName}" TEMPLATE "${templateDbName}" OWNER "app_admin"`,
        );
        lastErr = undefined;
        break;
      } catch (err) {
        const pgCode = (err as { code?: string }).code;
        // 55006 = object_in_use (another worker briefly connected to template)
        if (pgCode === '55006' && attempt < CLONE_MAX_ATTEMPTS) {
          lastErr = err;
          await sleep(100 * attempt);
          continue;
        }
        throw err;
      }
    }
    if (lastErr) {
      throw lastErr;
    }

    await adminClient.query(`REVOKE CONNECT ON DATABASE "${targetDbName}" FROM PUBLIC`);
    await adminClient.query(
      `GRANT CONNECT ON DATABASE "${targetDbName}" TO "app_chat", "app_worker", "app_admin", "app_report"`,
    );
  } finally {
    await adminClient.end();
  }

  const url = buildRoleUrl(env.localPgSuperuserUrl, 'app_chat', env.appChatPassword, targetDbName);
  const workerUrl = buildRoleUrl(
    env.localPgSuperuserUrl,
    'app_worker',
    env.appWorkerPassword,
    targetDbName,
  );
  const adminUrl = buildRoleUrl(
    env.localPgSuperuserUrl,
    'app_admin',
    env.appAdminPassword,
    targetDbName,
  );
  const reportUrl = buildRoleUrl(
    env.localPgSuperuserUrl,
    'app_report',
    env.appReportPassword,
    targetDbName,
  );
  const pool = new Pool({ connectionString: adminUrl, max: 5 });

  let dropped = false;
  return {
    dbName: targetDbName,
    url,
    workerUrl,
    adminUrl,
    reportUrl,
    pool,
    async drop(): Promise<void> {
      if (dropped) return;
      dropped = true;
      assertChatboxDbName(targetDbName);
      if (targetDbName === 'chatbox_dev' || targetDbName === TEMPLATE_DB) {
        throw new Error(`Từ chối xóa DB bảo vệ "${targetDbName}".`);
      }
      await pool.end().catch(() => undefined);
      const dropClient = new Client({ connectionString: env.localPgSuperuserUrl });
      await dropClient.connect();
      try {
        await terminateConnections(dropClient, targetDbName);
        await dropClient.query(`DROP DATABASE IF EXISTS "${targetDbName}"`);
      } finally {
        await dropClient.end();
      }
    },
  };
}

export async function createTestDb(options?: {
  dbName?: string;
  templateName?: string;
}): Promise<TestDbHandle> {
  const rand = crypto.randomBytes(4).toString('hex');
  const dbName = options?.dbName ?? `chatbox_test_${process.pid}_${rand}`;
  const templateName = options?.templateName ?? TEMPLATE_DB;
  return cloneDatabase(dbName, templateName, false);
}

export async function createE2eDb(): Promise<TestDbHandle> {
  return cloneDatabase(E2E_DB, TEMPLATE_DB, true);
}

export interface FixtureResult {
  promptId: string;
  siteId: string;
  projectId: string;
  buildingId: string;
  unitId: string;
  staffId: string;
}

/**
 * Inserts a minimal deterministic real-estate fixture into a test database.
 * Uses fake data only (no real PII or real project prices).
 */
export async function seedFixture(db: Pool): Promise<FixtureResult> {
  const promptRes = await db.query<{ id: string }>(
    `INSERT INTO ai_prompts (name, version, system_prompt, persona, is_active, created_by)
     VALUES ('test_fixture_default', 1, 'Test prompt', '{"assistant_name":"Minh Anh"}', true, 'test-infra')
     ON CONFLICT (name, version) DO UPDATE SET is_active = true
     RETURNING id`,
  );
  const promptId = promptRes.rows[0]?.id as string;

  const projectRes = await db.query<{ id: string }>(
    `INSERT INTO projects (code, name, developer, project_type, district, city, status, is_active)
     VALUES ('FIXTURE_PRJ', 'Fixture Project', 'Fixture Dev', 'chung cư', 'Quận 7', 'TP.HCM', 'selling', true)
     ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
  );
  const projectId = projectRes.rows[0]?.id as string;

  const siteRes = await db.query<{ id: string }>(
    `INSERT INTO sites (name, site_key, allowed_origins, project_ids, llm_config, prompt_id, is_active)
     VALUES (
       'Fixture Site',
       'sk_fixture_test',
       ARRAY['http://localhost:5173', 'http://localhost:3000'],
       ARRAY[$1::uuid],
       '{"primary":{"provider":"gemini","model":"__SET_ME__"},"fallback":null,"temperature":0.2,"max_output_tokens":700}'::jsonb,
       $2::uuid,
       true
     )
     ON CONFLICT (site_key) DO UPDATE SET project_ids = EXCLUDED.project_ids
     RETURNING id`,
    [projectId, promptId],
  );
  const siteId = siteRes.rows[0]?.id as string;

  const buildingRes = await db.query<{ id: string }>(
    `INSERT INTO buildings (project_id, name, total_floors)
     VALUES ($1::uuid, 'Tòa A1', 30)
     ON CONFLICT (project_id, name) DO UPDATE SET total_floors = EXCLUDED.total_floors
     RETURNING id`,
    [projectId],
  );
  const buildingId = buildingRes.rows[0]?.id as string;

  const unitRes = await db.query<{ id: string }>(
    `INSERT INTO units (project_id, building_id, code, floor, unit_type, bedrooms, bathrooms, area_gross_m2, area_net_m2, direction, view, price, price_per_m2, status)
     VALUES ($1::uuid, $2::uuid, 'A1-1001', 10, '2PN', 2, 2, 72.5, 66.8, 'Đông Nam', 'Công viên', 3200000000, 44137931, 'available')
     ON CONFLICT (project_id, code) DO UPDATE SET price = EXCLUDED.price
     RETURNING id`,
    [projectId, buildingId],
  );
  const unitId = unitRes.rows[0]?.id as string;

  const staffRes = await db.query<{ id: string }>(
    `INSERT INTO staff_members (full_name, role, messenger_psid, last_messenger_interaction_at, messenger_window_expires_at, backup_email, is_active)
     VALUES ('Fixture Staff', 'agent', 'psid_fixture_001', now(), now() + interval '24 hours', 'fixture-staff@example.test', true)
     ON CONFLICT (messenger_psid) DO UPDATE SET messenger_window_expires_at = now() + interval '24 hours'
     RETURNING id`,
  );
  const staffId = staffRes.rows[0]?.id as string;

  await db.query(
    `INSERT INTO staff_shifts (staff_id, project_id, starts_at, ends_at)
     VALUES ($1::uuid, $2::uuid, now() - interval '1 hour', now() + interval '7 hours')`,
    [staffId, projectId],
  );

  return { promptId, siteId, projectId, buildingId, unitId, staffId };
}

export { withDatabaseUrl };
