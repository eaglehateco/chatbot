import crypto from 'node:crypto';
import path from 'node:path';
import { Client } from 'pg';
import { runner as runMigrations } from 'node-pg-migrate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, globalSetup, type TestDbHandle } from '@app/test-infra';
import { loadEnvLocal, runBootstrap } from '../scripts/bootstrap';
import { runSeed } from '../seed/index';

loadEnvLocal();
const skipInUnitOnlyCi = process.env['CI'] === 'true' && !process.env['LOCAL_PG_SUPERUSER_URL'];

function makeNormalizedVector(seed: number): string {
  const dims = 768;
  const vals: number[] = [];
  let normSq = 0;
  for (let i = 0; i < dims; i += 1) {
    // Non-zero deterministic components to guarantee valid cosine distance (no NaN)
    const v = Math.sin((i + 1) * (seed + 1) * 0.13) + 0.25;
    vals.push(v);
    normSq += v * v;
  }
  const norm = Math.sqrt(normSq);
  return `[${vals.map((v) => (v / norm).toFixed(6)).join(',')}]`;
}

describe.skipIf(skipInUnitOnlyCi)(
  'Database schema, triggers, constraints, search functions, seed & RBAC',
  () => {
    let db: TestDbHandle;

    beforeAll(async () => {
      await runBootstrap(process.env, { silent: true });
      await globalSetup();
      db = await createTestDb();
    }, 30_000);

    afterAll(async () => {
      if (db) {
        await db.drop();
      }
    });

    it('migration chạy lại (idempotent) không lỗi và hỗ trợ down -> up sạch', async () => {
      const migrationsDir = path.resolve(__dirname, '../migrations');
      const rerun = await runMigrations({
        databaseUrl: db.adminUrl,
        dir: migrationsDir,
        direction: 'up',
        migrationsTable: 'pgmigrations',
        checkOrder: true,
        verbose: false,
        log: () => undefined,
      });
      expect(rerun).toHaveLength(0);

      // Test down 5 steps (0006, 0005, 0004, 0003, 0002) then up again on this isolated test DB
      await runMigrations({
        databaseUrl: db.adminUrl,
        dir: migrationsDir,
        direction: 'down',
        count: 5,
        migrationsTable: 'pgmigrations',
        verbose: false,
        log: () => undefined,
      });
      const reapplied = await runMigrations({
        databaseUrl: db.adminUrl,
        dir: migrationsDir,
        direction: 'up',
        migrationsTable: 'pgmigrations',
        verbose: false,
        log: () => undefined,
      });
      expect(reapplied).toHaveLength(5);
    });

    it('hàm immutable_unaccent bỏ dấu tiếng Việt chính xác', async () => {
      const res = await db.pool.query<{ out: string }>(
        `SELECT immutable_unaccent('Đông Nam') AS out`,
      );
      expect(res.rows[0]?.out).toBe('Dong Nam');
    });

    it('seed idempotent: chạy 2 lần không nhân đôi và đúng số lượng yêu cầu', async () => {
      const s1 = await runSeed(db.pool);
      const s2 = await runSeed(db.pool);
      expect(s1.projectId).toBe(s2.projectId);

      const counts = await db.pool.query<{
        prompts: string;
        sites: string;
        projects: string;
        buildings: string;
        units: string;
        units_sold: string;
        units_reserved: string;
        units_null_price: string;
        amenities: string;
        policies: string;
        policies_expired: string;
        faqs: string;
        staff: string;
        shifts: string;
      }>(`
      SELECT
        (SELECT count(*) FROM ai_prompts WHERE name = 'sale_default') AS prompts,
        (SELECT count(*) FROM sites WHERE site_key = 'sk_test_local') AS sites,
        (SELECT count(*) FROM projects WHERE code = 'SUNRISE_RIVERSIDE') AS projects,
        (SELECT count(*) FROM buildings) AS buildings,
        (SELECT count(*) FROM units) AS units,
        (SELECT count(*) FROM units WHERE status = 'sold') AS units_sold,
        (SELECT count(*) FROM units WHERE status = 'reserved') AS units_reserved,
        (SELECT count(*) FROM units WHERE price IS NULL) AS units_null_price,
        (SELECT count(*) FROM amenities) AS amenities,
        (SELECT count(*) FROM sales_policies) AS policies,
        (SELECT count(*) FROM sales_policies WHERE valid_to < current_date) AS policies_expired,
        (SELECT count(*) FROM faqs) AS faqs,
        (SELECT count(*) FROM staff_members) AS staff,
        (SELECT count(*) FROM staff_shifts WHERE now() BETWEEN starts_at AND ends_at) AS shifts
    `);

      const row = counts.rows[0];
      expect(Number(row?.prompts)).toBe(1);
      expect(Number(row?.sites)).toBe(1);
      expect(Number(row?.projects)).toBe(1);
      expect(Number(row?.buildings)).toBe(3);
      expect(Number(row?.units)).toBe(40);
      expect(Number(row?.units_sold)).toBe(6);
      expect(Number(row?.units_reserved)).toBe(4);
      expect(Number(row?.units_null_price)).toBe(2);
      expect(Number(row?.amenities)).toBe(15);
      expect(Number(row?.policies)).toBe(5);
      expect(Number(row?.policies_expired)).toBe(1);
      expect(Number(row?.faqs)).toBe(20);
      expect(Number(row?.staff)).toBe(3);
      expect(Number(row?.shifts)).toBe(3);

      // Ensure llm_config has placeholder model, never hardcoded real model
      const siteCfg = await db.pool.query<{ model: string }>(
        `SELECT llm_config->'primary'->>'model' AS model FROM sites WHERE site_key = 'sk_test_local'`,
      );
      expect(siteCfg.rows[0]?.model).toBe('__SET_ME__');
    });

    it('trigger trg_enqueue_chunk_rebuild sinh sự kiện outbox cho UPDATE/DELETE units và UPDATE projects', async () => {
      const prjRes = await db.pool.query<{ id: string }>(
        `SELECT id FROM projects WHERE code = 'SUNRISE_RIVERSIDE'`,
      );
      const projectId = prjRes.rows[0]?.id as string;

      // 1. UPDATE price on a unit
      await db.pool.query(`DELETE FROM outbox_events`);
      const unitRes = await db.pool.query<{ id: string }>(
        `UPDATE units SET price = 3250000000 WHERE project_id = $1::uuid AND code = 'A1-1205' RETURNING id`,
        [projectId],
      );
      const unitId = unitRes.rows[0]?.id as string;

      const afterUpdateUnit = await db.pool.query<{
        event_type: string;
        aggregate_type: string;
        aggregate_id: string;
        payload: { project_id: string; op: string };
      }>(`SELECT event_type, aggregate_type, aggregate_id, payload FROM outbox_events`);
      expect(afterUpdateUnit.rows).toHaveLength(1);
      expect(afterUpdateUnit.rows[0]).toMatchObject({
        event_type: 'chunk.rebuild',
        aggregate_type: 'units',
        aggregate_id: unitId,
        payload: { project_id: projectId, op: 'UPDATE' },
      });

      // 2. DELETE a temporary unit
      const tmpUnit = await db.pool.query<{ id: string }>(
        `INSERT INTO units (project_id, code, status) VALUES ($1::uuid, 'TMP-DEL-01', 'available') RETURNING id`,
        [projectId],
      );
      await db.pool.query(`DELETE FROM outbox_events`);
      await db.pool.query(`DELETE FROM units WHERE id = $1::uuid`, [tmpUnit.rows[0]?.id]);

      const afterDeleteUnit = await db.pool.query<{
        payload: { project_id: string; op: string };
      }>(`SELECT payload FROM outbox_events`);
      expect(afterDeleteUnit.rows).toHaveLength(1);
      expect(afterDeleteUnit.rows[0]?.payload).toEqual({ project_id: projectId, op: 'DELETE' });

      // 3. UPDATE projects -> payload.project_id === projects.id
      await db.pool.query(`DELETE FROM outbox_events`);
      await db.pool.query(
        `UPDATE projects SET description = description || ' ' WHERE id = $1::uuid`,
        [projectId],
      );
      const afterUpdatePrj = await db.pool.query<{
        aggregate_type: string;
        payload: { project_id: string; op: string };
      }>(`SELECT aggregate_type, payload FROM outbox_events`);
      expect(afterUpdatePrj.rows).toHaveLength(1);
      expect(afterUpdatePrj.rows[0]?.aggregate_type).toBe('projects');
      expect(afterUpdatePrj.rows[0]?.payload).toEqual({ project_id: projectId, op: 'UPDATE' });
    });

    it('kiểm tra ràng buộc CHECK và UNIQUE trên units, customers, staff_shifts', async () => {
      const prj = await db.pool.query<{ id: string }>(
        `SELECT id FROM projects WHERE code = 'SUNRISE_RIVERSIDE'`,
      );
      const site = await db.pool.query<{ id: string }>(
        `SELECT id FROM sites WHERE site_key = 'sk_test_local'`,
      );
      const staff = await db.pool.query<{ id: string }>(`SELECT id FROM staff_members LIMIT 1`);
      const projectId = prj.rows[0]?.id as string;
      const siteId = site.rows[0]?.id as string;
      const staffId = staff.rows[0]?.id as string;

      // Invalid unit status
      await expect(
        db.pool.query(
          `INSERT INTO units (project_id, code, status) VALUES ($1::uuid, 'BAD-STATUS', 'invalid_status')`,
          [projectId],
        ),
      ).rejects.toMatchObject({ code: '23514' });

      // Customer missing both phone_hash and email_hash (and not anonymized)
      await expect(
        db.pool.query(
          `INSERT INTO customers (site_id, full_name, consent_at, consent_version)
         VALUES ($1::uuid, 'No Contact', now(), 'v1')`,
          [siteId],
        ),
      ).rejects.toMatchObject({ code: '23514' });

      // staff_shifts.ends_at <= starts_at
      await expect(
        db.pool.query(
          `INSERT INTO staff_shifts (staff_id, starts_at, ends_at)
         VALUES ($1::uuid, now(), now() - interval '1 hour')`,
          [staffId],
        ),
      ).rejects.toMatchObject({ code: '23514' });

      // Duplicate (site_id, phone_hash)
      const phoneHash = crypto.createHash('sha256').update('+84901234567').digest();
      await db.pool.query(
        `INSERT INTO customers (site_id, full_name, phone_hash, phone_last4, consent_at, consent_version)
       VALUES ($1::uuid, 'Khách A', $2, '4567', now(), 'v1')`,
        [siteId, phoneHash],
      );
      await expect(
        db.pool.query(
          `INSERT INTO customers (site_id, full_name, phone_hash, phone_last4, consent_at, consent_version)
         VALUES ($1::uuid, 'Khách Trùng', $2, '4567', now(), 'v1')`,
          [siteId, phoneHash],
        ),
      ).rejects.toMatchObject({ code: '23505' });
    });

    it('search_units lọc đúng giá/phòng ngủ/hướng không dấu, bỏ căn sold/reserved, giới hạn tối đa 10', async () => {
      const prj = await db.pool.query<{ id: string }>(
        `SELECT id FROM projects WHERE code = 'SUNRISE_RIVERSIDE'`,
      );
      const projectId = prj.rows[0]?.id as string;

      const filtered = await db.pool.query<{
        code: string;
        bedrooms: number;
        price: string;
        direction: string;
        status: string;
      }>(
        `SELECT code, bedrooms, price, direction, status
       FROM search_units(
         ARRAY[$1::uuid],
         p_min_price := 3000000000,
         p_max_price := 3500000000,
         p_bedrooms := 2::smallint,
         p_direction := 'dong nam',
         p_limit := 10
       )`,
        [projectId],
      );

      expect(filtered.rows.length).toBeGreaterThan(0);
      for (const row of filtered.rows) {
        expect(row.status).toBe('available');
        expect(row.bedrooms).toBe(2);
        expect(Number(row.price)).toBeGreaterThanOrEqual(3_000_000_000);
        expect(Number(row.price)).toBeLessThanOrEqual(3_500_000_000);
        expect(row.direction.toLowerCase()).toContain('đông nam');
      }

      // Even when p_limit = 100, must cap at 10 rows and never include sold/reserved
      const capped = await db.pool.query<{ status: string }>(
        `SELECT status FROM search_units(ARRAY[$1::uuid], p_limit := 100)`,
        [projectId],
      );
      expect(capped.rows).toHaveLength(10);
      expect(capped.rows.every((r) => r.status === 'available')).toBe(true);
    });

    it('hybrid_search tìm đúng chunk tiếng Việt có/không dấu và chỉ trả chunk is_active thuộc project_ids', async () => {
      const prj1Res = await db.pool.query<{ id: string }>(
        `SELECT id FROM projects WHERE code = 'SUNRISE_RIVERSIDE'`,
      );
      const prj1 = prj1Res.rows[0]?.id as string;

      const prj2Res = await db.pool.query<{ id: string }>(
        `INSERT INTO projects (code, name) VALUES ('OTHER_PRJ', 'Dự án khác') RETURNING id`,
      );
      const prj2 = prj2Res.rows[0]?.id as string;

      const vecPool = makeNormalizedVector(1);
      const vecGym = makeNormalizedVector(2);

      const activePool = await db.pool.query<{ id: string }>(
        `INSERT INTO knowledge_chunks (project_id, source_type, source_id, chunk_index, title, content, embedding, embedding_status, content_hash, is_active)
       VALUES ($1::uuid, 'amenity', gen_random_uuid(), 0, 'Hồ bơi vô cực', 'Tiện ích nội khu: Hồ bơi vô cực tầng 5 dài 50m mở cửa 6h-21h.', $2::vector, 'done', 'hash_pool_active', true)
       RETURNING id`,
        [prj1, vecPool],
      );
      const inactivePool = await db.pool.query<{ id: string }>(
        `INSERT INTO knowledge_chunks (project_id, source_type, source_id, chunk_index, title, content, embedding, embedding_status, content_hash, is_active)
       VALUES ($1::uuid, 'amenity', gen_random_uuid(), 0, 'Hồ bơi cũ', 'Hồ bơi đã ngưng hoạt động.', $2::vector, 'done', 'hash_pool_inactive', false)
       RETURNING id`,
        [prj1, vecPool],
      );
      const otherPrjPool = await db.pool.query<{ id: string }>(
        `INSERT INTO knowledge_chunks (project_id, source_type, source_id, chunk_index, title, content, embedding, embedding_status, content_hash, is_active)
       VALUES ($1::uuid, 'amenity', gen_random_uuid(), 0, 'Hồ bơi dự án khác', 'Hồ bơi của dự án khác.', $2::vector, 'done', 'hash_pool_other', true)
       RETURNING id`,
        [prj2, vecPool],
      );
      await db.pool.query(
        `INSERT INTO knowledge_chunks (project_id, source_type, source_id, chunk_index, title, content, embedding, embedding_status, content_hash, is_active)
       VALUES ($1::uuid, 'amenity', gen_random_uuid(), 0, 'Phòng gym', 'Phòng tập gym hiện đại 600 m2.', $2::vector, 'done', 'hash_gym', true)`,
        [prj1, vecGym],
      );

      // Search with accented Vietnamese
      const resAccented = await db.pool.query<{
        id: string;
        similarity: number;
        score: number;
      }>(
        `SELECT id, similarity, score FROM hybrid_search(ARRAY[$1::uuid], $2::vector, 'có hồ bơi không', 8)`,
        [prj1, vecPool],
      );
      const idsAccented = resAccented.rows.map((r) => r.id);
      expect(idsAccented[0]).toBe(activePool.rows[0]?.id);
      expect(idsAccented).not.toContain(inactivePool.rows[0]?.id);
      expect(idsAccented).not.toContain(otherPrjPool.rows[0]?.id);
      expect(resAccented.rows[0]?.similarity).toBeGreaterThan(0.99);

      // Search without accents
      const resUnaccented = await db.pool.query<{ id: string }>(
        `SELECT id FROM hybrid_search(ARRAY[$1::uuid], $2::vector, 'co ho boi khong', 8)`,
        [prj1, vecGym],
      );
      expect(resUnaccented.rows.map((r) => r.id)).toContain(activePool.rows[0]?.id);
    });

    it('kiểm tra phân quyền thực tế của 4 role app_chat, app_worker, app_admin, app_report', async () => {
      const siteRes = await db.pool.query<{ id: string }>(
        `SELECT id FROM sites WHERE site_key = 'sk_test_local'`,
      );
      const prjRes = await db.pool.query<{ id: string }>(
        `SELECT id FROM projects WHERE code = 'SUNRISE_RIVERSIDE'`,
      );
      const staffRes = await db.pool.query<{ id: string }>(`SELECT id FROM staff_members LIMIT 1`);
      const shiftRes = await db.pool.query<{ id: string }>(`SELECT id FROM staff_shifts LIMIT 1`);
      const siteId = siteRes.rows[0]?.id as string;
      const projectId = prjRes.rows[0]?.id as string;
      const staffId = staffRes.rows[0]?.id as string;
      const shiftId = shiftRes.rows[0]?.id as string;

      // --- 1. app_chat ---
      const chatClient = new Client({ connectionString: db.url });
      await chatClient.connect();
      let customerId: string;
      try {
        // Allowed: read project data + insert customer, session, message, ticket, outbox, audit_log
        const projRead = await chatClient.query(`SELECT id FROM projects LIMIT 1`);
        expect(projRead.rows).toHaveLength(1);

        const custIns = await chatClient.query<{ id: string }>(
          `INSERT INTO customers (site_id, full_name, phone_hash, phone_last4, consent_at, consent_version)
         VALUES ($1::uuid, 'Khách RBAC', $2, '8888', now(), 'v1') RETURNING id`,
          [siteId, crypto.createHash('sha256').update('+84908888888').digest()],
        );
        customerId = custIns.rows[0]?.id as string;

        const sessIns = await chatClient.query<{ id: string }>(
          `INSERT INTO chat_sessions (customer_id, site_id, project_id)
         VALUES ($1::uuid, $2::uuid, $3::uuid) RETURNING id`,
          [customerId, siteId, projectId],
        );
        const sessionId = sessIns.rows[0]?.id as string;

        await chatClient.query(
          `INSERT INTO chat_messages (session_id, role, content) VALUES ($1::uuid, 'user', 'Xin chào')`,
          [sessionId],
        );
        await chatClient.query(
          `INSERT INTO handoff_tickets (customer_id, session_id, site_id, project_id, question, reason, idempotency_key)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'Hỏi lãi suất?', 'no_data', 'idem_rbac_1')`,
          [customerId, sessionId, siteId, projectId],
        );
        await chatClient.query(
          `INSERT INTO outbox_events (event_type, aggregate_type, payload) VALUES ('handoff.notify', 'handoff_tickets', '{}')`,
        );
        await chatClient.query(
          `INSERT INTO audit_logs (actor_type, action) VALUES ('system', 'rbac_test')`,
        );

        // Forbidden: SELECT meta_page_credentials & SELECT audit_logs
        await expect(chatClient.query(`SELECT * FROM meta_page_credentials`)).rejects.toMatchObject(
          {
            code: '42501',
          },
        );
        await expect(chatClient.query(`SELECT * FROM audit_logs`)).rejects.toMatchObject({
          code: '42501',
        });
      } finally {
        await chatClient.end();
      }

      // --- 2. app_worker ---
      const workerClient = new Client({ connectionString: db.workerUrl });
      await workerClient.connect();
      try {
        await workerClient.query(
          `INSERT INTO meta_webhook_events (event_id, event_name, payload)
         VALUES ('mid_rbac_01', 'message', '{"text":"BATDAU"}'::jsonb)`,
        );
        await workerClient.query(
          `UPDATE staff_members SET messenger_window_expires_at = now() + interval '24 hours' WHERE id = $1::uuid`,
          [staffId],
        );
        await workerClient.query(
          `UPDATE staff_shifts SET ends_at = starts_at + interval '8 hours' WHERE id = $1::uuid`,
          [shiftId],
        );
        await workerClient.query(
          `UPDATE customers SET lead_status = 'handed_over' WHERE id = $1::uuid`,
          [customerId],
        );
        await workerClient.query(`DELETE FROM meta_webhook_events WHERE event_id = 'mid_rbac_01'`);
        // Forbidden: UPDATE units
        await expect(
          workerClient.query(`UPDATE units SET price = 1 WHERE code = 'A1-1205'`),
        ).rejects.toMatchObject({ code: '42501' });
      } finally {
        await workerClient.end();
      }

      // --- 3. app_admin ---
      const adminClient = new Client({ connectionString: db.adminUrl });
      await adminClient.connect();
      try {
        // Forbidden: SELECT chat_messages & SELECT meta_page_credentials
        await expect(adminClient.query(`SELECT * FROM chat_messages`)).rejects.toMatchObject({
          code: '42501',
        });
        await expect(
          adminClient.query(`SELECT * FROM meta_page_credentials`),
        ).rejects.toMatchObject({
          code: '42501',
        });
      } finally {
        await adminClient.end();
      }

      // --- 4. app_report ---
      const reportClient = new Client({ connectionString: db.reportUrl });
      await reportClient.connect();
      try {
        // Forbidden: SELECT customers directly
        await expect(reportClient.query(`SELECT * FROM customers`)).rejects.toMatchObject({
          code: '42501',
        });

        // Allowed: SELECT v_lead_overview (must NOT expose phone/email PII columns)
        const leads = await reportClient.query(`SELECT * FROM v_lead_overview LIMIT 5`);
        expect(leads.rows.length).toBeGreaterThan(0);
        const colNames = leads.fields.map((f) => f.name);
        expect(colNames).not.toContain('phone_enc');
        expect(colNames).not.toContain('phone_hash');
        expect(colNames).not.toContain('email_enc');
        expect(colNames).not.toContain('email_hash');

        // Allowed: v_unanswered_questions & v_units_available
        const unanswered = await reportClient.query(`SELECT * FROM v_unanswered_questions LIMIT 5`);
        expect(unanswered.rows.length).toBeGreaterThan(0);
        const avail = await reportClient.query(`SELECT * FROM v_units_available LIMIT 5`);
        expect(avail.rows.length).toBeGreaterThan(0);
      } finally {
        await reportClient.end();
      }
    });
  },
);
