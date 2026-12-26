import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';
import { loadEnvLocal } from '../scripts/bootstrap';
import {
  LLM_OUTPUT_JSON_SCHEMA,
  SEED_AMENITIES,
  SEED_BUILDINGS,
  SEED_FAQS,
  SEED_POLICIES,
  SEED_PROJECT,
  SEED_STAFF,
  SEED_UNITS_FINAL,
} from './data';

export interface SeedSummary {
  promptId: string;
  siteId: string;
  projectId: string;
  buildingsCount: number;
  unitsCount: number;
  amenitiesCount: number;
  policiesCount: number;
  faqsCount: number;
  staffCount: number;
  shiftsCount: number;
}

export async function runSeed(pool: Pool): Promise<SeedSummary> {
  const promptFilePath = path.resolve(__dirname, 'prompts', 'sale_default.v1.txt');
  const systemPrompt = fs.readFileSync(promptFilePath, 'utf8').trim();

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 1. ai_prompts (sale_default v1, active)
    const promptRes = await client.query<{ id: string }>(
      `INSERT INTO ai_prompts (name, version, system_prompt, persona, output_schema, is_active, created_by)
       VALUES ($1, 1, $2, $3::jsonb, $4::jsonb, true, 'seed')
       ON CONFLICT (name, version) DO UPDATE SET
         system_prompt = EXCLUDED.system_prompt,
         persona = EXCLUDED.persona,
         output_schema = EXCLUDED.output_schema,
         is_active = EXCLUDED.is_active
       RETURNING id`,
      [
        'sale_default',
        systemPrompt,
        JSON.stringify({
          assistant_name: 'Minh Anh',
          brand_name: 'Sunrise Riverside Sales',
          tone: 'friendly_professional',
        }),
        JSON.stringify(LLM_OUTPUT_JSON_SCHEMA),
      ],
    );
    const promptId = promptRes.rows[0]?.id as string;

    // 2. projects (Sunrise Riverside - fake sample project)
    const projectRes = await client.query<{ id: string }>(
      `INSERT INTO projects (
         code, name, developer, project_type, address, district, city,
         lat, lng, total_area_m2, total_units, handover_date,
         legal_status, description, highlights, status, is_active
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::jsonb, $16, true)
       ON CONFLICT (code) DO UPDATE SET
         name = EXCLUDED.name,
         developer = EXCLUDED.developer,
         project_type = EXCLUDED.project_type,
         address = EXCLUDED.address,
         district = EXCLUDED.district,
         city = EXCLUDED.city,
         lat = EXCLUDED.lat,
         lng = EXCLUDED.lng,
         total_area_m2 = EXCLUDED.total_area_m2,
         total_units = EXCLUDED.total_units,
         handover_date = EXCLUDED.handover_date,
         legal_status = EXCLUDED.legal_status,
         description = EXCLUDED.description,
         highlights = EXCLUDED.highlights,
         status = EXCLUDED.status,
         is_active = true
       RETURNING id`,
      [
        SEED_PROJECT.code,
        SEED_PROJECT.name,
        SEED_PROJECT.developer,
        SEED_PROJECT.project_type,
        SEED_PROJECT.address,
        SEED_PROJECT.district,
        SEED_PROJECT.city,
        SEED_PROJECT.lat,
        SEED_PROJECT.lng,
        SEED_PROJECT.total_area_m2,
        SEED_PROJECT.total_units,
        SEED_PROJECT.handover_date,
        SEED_PROJECT.legal_status,
        SEED_PROJECT.description,
        JSON.stringify(SEED_PROJECT.highlights),
        SEED_PROJECT.status,
      ],
    );
    const projectId = projectRes.rows[0]?.id as string;

    // 3. sites (sk_test_local, model placeholder __SET_ME__)
    const siteRes = await client.query<{ id: string }>(
      `INSERT INTO sites (
         name, site_key, allowed_origins, project_ids,
         llm_config, prompt_id, handoff_config, rate_limit_config, widget_config, is_active
       )
       VALUES ($1, $2, $3::text[], ARRAY[$4::uuid], $5::jsonb, $6::uuid, $7::jsonb, $8::jsonb, $9::jsonb, true)
       ON CONFLICT (site_key) DO UPDATE SET
         name = EXCLUDED.name,
         allowed_origins = EXCLUDED.allowed_origins,
         project_ids = EXCLUDED.project_ids,
         llm_config = EXCLUDED.llm_config,
         prompt_id = EXCLUDED.prompt_id,
         handoff_config = EXCLUDED.handoff_config,
         rate_limit_config = EXCLUDED.rate_limit_config,
         widget_config = EXCLUDED.widget_config,
         is_active = true
       RETURNING id`,
      [
        'Sunrise Riverside Dev Site',
        'sk_test_local',
        ['http://localhost:5173', 'http://localhost:3000'],
        projectId,
        JSON.stringify({
          primary: { provider: 'gemini', model: '__SET_ME__' },
          fallback: null,
          temperature: 0.2,
          max_output_tokens: 700,
        }),
        promptId,
        JSON.stringify({
          escalate_after_min: 5,
          escalate_after_min_off_hours: 15,
        }),
        JSON.stringify({
          leads_per_10min_ip: 5,
          messages_per_min_session: 10,
          messages_per_hour_session: 200,
        }),
        JSON.stringify({
          primary_color: '#0F766E',
          greeting:
            'Chào anh/chị! Mình là trợ lý AI tư vấn dự án Sunrise Riverside. Anh/chị đang tìm căn hộ như thế nào ạ?',
          position: 'bottom-right',
        }),
      ],
    );
    const siteId = siteRes.rows[0]?.id as string;

    // 4. buildings (3 buildings)
    const buildingIds = new Map<string, string>();
    for (const b of SEED_BUILDINGS) {
      const res = await client.query<{ id: string }>(
        `INSERT INTO buildings (project_id, name, total_floors, description)
         VALUES ($1::uuid, $2, $3, $4)
         ON CONFLICT (project_id, name) DO UPDATE SET
           total_floors = EXCLUDED.total_floors,
           description = EXCLUDED.description
         RETURNING id`,
        [projectId, b.name, b.total_floors, b.description],
      );
      buildingIds.set(b.name, res.rows[0]?.id as string);
    }

    // 5. units (40 units)
    for (const u of SEED_UNITS_FINAL) {
      const buildingId = buildingIds.get(u.building);
      await client.query(
        `INSERT INTO units (
           project_id, building_id, code, floor, unit_type, bedrooms, bathrooms,
           area_gross_m2, area_net_m2, direction, balcony_direction, view,
           price, price_per_m2, price_note, status
         )
         VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
         ON CONFLICT (project_id, code) DO UPDATE SET
           building_id = EXCLUDED.building_id,
           floor = EXCLUDED.floor,
           unit_type = EXCLUDED.unit_type,
           bedrooms = EXCLUDED.bedrooms,
           bathrooms = EXCLUDED.bathrooms,
           area_gross_m2 = EXCLUDED.area_gross_m2,
           area_net_m2 = EXCLUDED.area_net_m2,
           direction = EXCLUDED.direction,
           balcony_direction = EXCLUDED.balcony_direction,
           view = EXCLUDED.view,
           price = EXCLUDED.price,
           price_per_m2 = EXCLUDED.price_per_m2,
           price_note = EXCLUDED.price_note,
           status = EXCLUDED.status`,
        [
          projectId,
          buildingId,
          u.code,
          u.floor,
          u.unit_type,
          u.bedrooms,
          u.bathrooms,
          u.area_gross_m2,
          u.area_net_m2,
          u.direction,
          u.balcony_direction,
          u.view,
          u.price,
          u.price_per_m2,
          u.price_note,
          u.status,
        ],
      );
    }

    // 6. amenities (15 items, idempotent by project_id + name)
    for (const a of SEED_AMENITIES) {
      const existing = await client.query<{ id: string }>(
        'SELECT id FROM amenities WHERE project_id = $1::uuid AND name = $2 LIMIT 1',
        [projectId, a.name],
      );
      if (existing.rows.length > 0) {
        await client.query(
          `UPDATE amenities
           SET category = $2, description = $3, is_internal = $4,
               distance_km = $5, travel_min = $6, sort_order = $7
           WHERE id = $1::uuid`,
          [
            existing.rows[0]?.id,
            a.category,
            a.description,
            a.is_internal,
            a.distance_km,
            a.travel_min,
            a.sort_order,
          ],
        );
      } else {
        await client.query(
          `INSERT INTO amenities (project_id, category, name, description, is_internal, distance_km, travel_min, sort_order)
           VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8)`,
          [
            projectId,
            a.category,
            a.name,
            a.description,
            a.is_internal,
            a.distance_km,
            a.travel_min,
            a.sort_order,
          ],
        );
      }
    }

    // 7. sales_policies (5 items including 1 expired, idempotent by project_id + title)
    for (const p of SEED_POLICIES) {
      const existing = await client.query<{ id: string }>(
        'SELECT id FROM sales_policies WHERE project_id = $1::uuid AND title = $2 LIMIT 1',
        [projectId, p.title],
      );
      if (existing.rows.length > 0) {
        await client.query(
          `UPDATE sales_policies
           SET policy_type = $2, content = $3, valid_from = $4, valid_to = $5, is_active = $6
           WHERE id = $1::uuid`,
          [existing.rows[0]?.id, p.policy_type, p.content, p.valid_from, p.valid_to, p.is_active],
        );
      } else {
        await client.query(
          `INSERT INTO sales_policies (project_id, policy_type, title, content, valid_from, valid_to, is_active)
           VALUES ($1::uuid, $2, $3, $4, $5, $6, $7)`,
          [projectId, p.policy_type, p.title, p.content, p.valid_from, p.valid_to, p.is_active],
        );
      }
    }

    // 8. faqs (20 items, idempotent by project_id + question)
    for (let i = 0; i < SEED_FAQS.length; i += 1) {
      const f = SEED_FAQS[i];
      if (!f) continue;
      const existing = await client.query<{ id: string }>(
        'SELECT id FROM faqs WHERE project_id = $1::uuid AND question = $2 LIMIT 1',
        [projectId, f.question],
      );
      if (existing.rows.length > 0) {
        await client.query(
          'UPDATE faqs SET answer = $2, sort_order = $3, is_active = true WHERE id = $1::uuid',
          [existing.rows[0]?.id, f.answer, i + 1],
        );
      } else {
        await client.query(
          `INSERT INTO faqs (project_id, question, answer, sort_order, is_active)
           VALUES ($1::uuid, $2, $3, $4, true)`,
          [projectId, f.question, f.answer, i + 1],
        );
      }
    }

    // 9. staff_members (3 items, idempotent by backup_email) + relative staff_shifts covering now()
    const staffIds: string[] = [];
    for (const s of SEED_STAFF) {
      const linkCodeHash = s.raw_link_code
        ? crypto.createHash('sha256').update(s.raw_link_code).digest()
        : null;

      const existing = await client.query<{ id: string }>(
        'SELECT id FROM staff_members WHERE backup_email = $1 LIMIT 1',
        [s.backup_email],
      );

      let staffId: string;
      if (existing.rows.length > 0) {
        staffId = existing.rows[0]?.id as string;
        await client.query(
          `UPDATE staff_members
           SET full_name = $2,
               role = $3,
               messenger_psid = $4,
               link_code_hash = $5::bytea,
               link_code_expires_at = CASE WHEN $5::bytea IS NOT NULL THEN now() + interval '24 hours' ELSE NULL END,
               last_messenger_interaction_at = CASE WHEN $6::boolean THEN now() ELSE NULL END,
               messenger_window_expires_at = CASE WHEN $6::boolean THEN now() + interval '24 hours' ELSE NULL END,
               is_active = true
           WHERE id = $1::uuid`,
          [staffId, s.full_name, s.role, s.messenger_psid, linkCodeHash, s.linked],
        );
      } else {
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO staff_members (
             full_name, role, messenger_psid, link_code_hash, link_code_expires_at,
             last_messenger_interaction_at, messenger_window_expires_at, backup_email, is_active
           )
           VALUES (
             $1, $2, $3, $4::bytea,
             CASE WHEN $4::bytea IS NOT NULL THEN now() + interval '24 hours' ELSE NULL END,
             CASE WHEN $5::boolean THEN now() ELSE NULL END,
             CASE WHEN $5::boolean THEN now() + interval '24 hours' ELSE NULL END,
             $6, true
           )
           RETURNING id`,
          [s.full_name, s.role, s.messenger_psid, linkCodeHash, s.linked, s.backup_email],
        );
        staffId = inserted.rows[0]?.id as string;
      }
      staffIds.push(staffId);
    }

    // Refresh shifts for the 3 seed staff members relative to now() (idempotent, never expired)
    await client.query('DELETE FROM staff_shifts WHERE staff_id = ANY($1::uuid[])', [staffIds]);
    for (const staffId of staffIds) {
      await client.query(
        `INSERT INTO staff_shifts (staff_id, project_id, starts_at, ends_at)
         VALUES ($1::uuid, $2::uuid, now() - interval '2 hours', now() + interval '6 hours')`,
        [staffId, projectId],
      );
    }

    await client.query('COMMIT');

    return {
      promptId,
      siteId,
      projectId,
      buildingsCount: SEED_BUILDINGS.length,
      unitsCount: SEED_UNITS_FINAL.length,
      amenitiesCount: SEED_AMENITIES.length,
      policiesCount: SEED_POLICIES.length,
      faqsCount: SEED_FAQS.length,
      staffCount: SEED_STAFF.length,
      shiftsCount: staffIds.length,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function main(): Promise<void> {
  loadEnvLocal();
  const databaseUrl = process.env['DATABASE_URL_ADMIN'];
  if (!databaseUrl || databaseUrl.trim().length === 0) {
    process.stderr.write(
      '[ERROR] Thiếu biến DATABASE_URL_ADMIN trong .env.local. Hãy chạy `pnpm infra:bootstrap && pnpm db:migrate` trước.\n',
    );
    process.exit(1);
  }

  const pool = new Pool({ connectionString: databaseUrl });
  try {
    const summary = await runSeed(pool);
    process.stdout.write(
      `Seed completed (idempotent): project=${summary.projectId}, buildings=${summary.buildingsCount}, units=${summary.unitsCount}, amenities=${summary.amenitiesCount}, policies=${summary.policiesCount}, faqs=${summary.faqsCount}, staff=${summary.staffCount}, shifts=${summary.shiftsCount}\n`,
    );
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  void main().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : 'Seed failed';
    process.stderr.write(`[ERROR] ${message}\n`);
    process.exit(1);
  });
}
