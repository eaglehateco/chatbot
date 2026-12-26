import { Pool, type PoolClient } from 'pg';
import {
  SHEET_NAMES,
  type ImportOptions,
  type ImportReport,
  type MissingDbRecord,
  type PriceChange,
  type ProjectStatus,
  type SheetName,
  type SheetStats,
  type StatusChange,
  type ValidUnit,
  type WorkbookData,
} from './types';
import { validateWorkbook, type ExistingDbContext } from './validator';

const UNIT_INSERT_BATCH_SIZE = 500;

function emptyStats(): Record<SheetName, SheetStats> {
  return {
    projects: { created: 0, updated: 0, unchanged: 0, skipped: 0, pruned: 0 },
    buildings: { created: 0, updated: 0, unchanged: 0, skipped: 0, pruned: 0 },
    units: { created: 0, updated: 0, unchanged: 0, skipped: 0, pruned: 0 },
    amenities: { created: 0, updated: 0, unchanged: 0, skipped: 0, pruned: 0 },
    sales_policies: { created: 0, updated: 0, unchanged: 0, skipped: 0, pruned: 0 },
    faqs: { created: 0, updated: 0, unchanged: 0, skipped: 0, pruned: 0 },
  };
}

function toNumOrNull(val: string | number | null | undefined): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = typeof val === 'number' ? val : Number(val);
  return Number.isFinite(n) ? n : null;
}

function sameStr(a: string | null | undefined, b: string | null | undefined): boolean {
  return (a ?? null) === (b ?? null);
}

function sameNum(a: number | null, b: number | null): boolean {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  return Math.abs(a - b) < 1e-6;
}

function sameHighlights(a: unknown, b: string[]): boolean {
  const arrA = Array.isArray(a) ? a.map((x) => String(x)) : [];
  if (arrA.length !== b.length) return false;
  for (let i = 0; i < arrA.length; i += 1) {
    if (arrA[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Returns `next` with every field whose column is absent from the file replaced by the DB value,
 * so a file without e.g. a `price` column can never erase prices.
 */
function keepAbsentColumns<T extends object>(
  next: T,
  current: { [K in keyof T]?: T[K] },
  columns: ReadonlySet<string>,
): T {
  const merged = { ...next };
  for (const key of Object.keys(current) as (keyof T & string)[]) {
    if (!columns.has(key)) merged[key] = current[key] as T[typeof key];
  }
  return merged;
}

async function loadExistingContext(client: PoolClient): Promise<{
  ctx: ExistingDbContext;
  projectIdByCode: Map<string, string>;
}> {
  const prjRes = await client.query<{ id: string; code: string }>('SELECT id, code FROM projects');
  const projectCodes = new Set<string>();
  const projectIdByCode = new Map<string, string>();
  const codeByProjectId = new Map<string, string>();

  for (const row of prjRes.rows) {
    projectCodes.add(row.code);
    projectIdByCode.set(row.code, row.id);
    codeByProjectId.set(row.id, row.code);
  }

  const bldRes = await client.query<{ project_id: string; name: string }>(
    'SELECT project_id, name FROM buildings',
  );
  const buildingsByProject = new Map<string, Set<string>>();
  for (const row of bldRes.rows) {
    const pCode = codeByProjectId.get(row.project_id);
    if (!pCode) continue;
    let set = buildingsByProject.get(pCode);
    if (!set) {
      set = new Set<string>();
      buildingsByProject.set(pCode, set);
    }
    set.add(row.name);
  }

  return {
    ctx: { projectCodes, buildingsByProject },
    projectIdByCode,
  };
}

/**
 * Validates and imports workbook data into PostgreSQL in a single atomic transaction.
 * Connects via the caller-provided Pool (expected to use `app_admin` / `DATABASE_URL_ADMIN`).
 */
export async function importWorkbook(
  pool: Pool,
  workbook: WorkbookData,
  options: ImportOptions,
): Promise<ImportReport> {
  const startedAt = Date.now();
  const dryRun = options.dryRun === true;
  const prune = options.prune === true;
  const projectFilter = options.projectCode?.trim() || null;
  const stats = emptyStats();
  const priceChanges: PriceChange[] = [];
  const statusChanges: StatusChange[] = [];
  const missingDbUnits: MissingDbRecord[] = [];
  const missingDbAmenities: MissingDbRecord[] = [];

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { ctx, projectIdByCode } = await loadExistingContext(client);
    const validation = validateWorkbook(workbook, ctx, {
      projectFilter: projectFilter ?? undefined,
      today: options.today,
    });

    if (!validation.valid) {
      await client.query('ROLLBACK');
      return {
        source: options.sourceLabel,
        dryRun,
        prune,
        projectFilter,
        success: false,
        exitCode: 1,
        errors: validation.errors,
        warnings: validation.warnings,
        stats,
        priceChanges,
        statusChanges,
        missingDbUnits,
        missingDbAmenities,
        durationMs: Date.now() - startedAt,
      };
    }

    const { data, warnings } = validation;
    const { presentColumns } = data;
    const touchedProjectCodes = new Set<string>();
    const changedProjectIds = new Set<string>();

    // Mark skipped sheets (sheets not present in the workbook)
    for (const sheet of SHEET_NAMES) {
      if (!data.presentSheets.has(sheet)) {
        stats[sheet].skipped = 1;
      }
    }

    // ------------------------------------------------------------------
    // 1. Upsert projects (only UPDATE when fields actually changed)
    // ------------------------------------------------------------------
    if (data.projects.length > 0) {
      const codes = data.projects.map((p) => p.code);
      const existingPrj = await client.query<{
        id: string;
        code: string;
        name: string;
        developer: string | null;
        project_type: string | null;
        address: string | null;
        district: string | null;
        city: string | null;
        total_area_m2: string | null;
        total_units: number | null;
        handover_date: string | null;
        legal_status: string | null;
        description: string | null;
        highlights: unknown;
        status: string;
      }>(
        `SELECT id, code, name, developer, project_type, address, district, city,
                total_area_m2, total_units, handover_date::text AS handover_date,
                legal_status, description, highlights, status
         FROM projects WHERE code = ANY($1::text[])`,
        [codes],
      );
      const existingMap = new Map(existingPrj.rows.map((r) => [r.code, r]));

      for (const fileRow of data.projects) {
        touchedProjectCodes.add(fileRow.code);
        const cur = existingMap.get(fileRow.code);
        const p = cur
          ? keepAbsentColumns(
              fileRow,
              {
                developer: cur.developer,
                project_type: cur.project_type,
                address: cur.address,
                district: cur.district,
                city: cur.city,
                total_area_m2: toNumOrNull(cur.total_area_m2),
                total_units: cur.total_units,
                handover_date: cur.handover_date,
                legal_status: cur.legal_status,
                description: cur.description,
                highlights: Array.isArray(cur.highlights) ? cur.highlights.map(String) : [],
                status: cur.status as ProjectStatus,
              },
              presentColumns.projects,
            )
          : fileRow;
        if (!cur) {
          const ins = await client.query<{ id: string }>(
            `INSERT INTO projects (
               code, name, developer, project_type, address, district, city,
               total_area_m2, total_units, handover_date, legal_status,
               description, highlights, status, is_active
             )
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::date,$11,$12,$13::jsonb,$14,true)
             RETURNING id`,
            [
              p.code,
              p.name,
              p.developer,
              p.project_type,
              p.address,
              p.district,
              p.city,
              p.total_area_m2,
              p.total_units,
              p.handover_date,
              p.legal_status,
              p.description,
              JSON.stringify(p.highlights),
              p.status,
            ],
          );
          const newId = ins.rows[0]?.id as string;
          projectIdByCode.set(p.code, newId);
          stats.projects.created += 1;
          changedProjectIds.add(newId);
        } else {
          projectIdByCode.set(p.code, cur.id);
          const changed =
            !sameStr(cur.name, p.name) ||
            !sameStr(cur.developer, p.developer) ||
            !sameStr(cur.project_type, p.project_type) ||
            !sameStr(cur.address, p.address) ||
            !sameStr(cur.district, p.district) ||
            !sameStr(cur.city, p.city) ||
            !sameNum(toNumOrNull(cur.total_area_m2), p.total_area_m2) ||
            !sameNum(cur.total_units, p.total_units) ||
            !sameStr(cur.handover_date, p.handover_date) ||
            !sameStr(cur.legal_status, p.legal_status) ||
            !sameStr(cur.description, p.description) ||
            !sameHighlights(cur.highlights, p.highlights) ||
            !sameStr(cur.status, p.status);

          if (changed) {
            await client.query(
              `UPDATE projects
               SET name=$2, developer=$3, project_type=$4, address=$5, district=$6, city=$7,
                   total_area_m2=$8, total_units=$9, handover_date=$10::date, legal_status=$11,
                   description=$12, highlights=$13::jsonb, status=$14
               WHERE id=$1::uuid`,
              [
                cur.id,
                p.name,
                p.developer,
                p.project_type,
                p.address,
                p.district,
                p.city,
                p.total_area_m2,
                p.total_units,
                p.handover_date,
                p.legal_status,
                p.description,
                JSON.stringify(p.highlights),
                p.status,
              ],
            );
            stats.projects.updated += 1;
            changedProjectIds.add(cur.id);
          } else {
            stats.projects.unchanged += 1;
          }
        }
      }
    }

    // Collect all touched projects across remaining sheets
    for (const b of data.buildings) touchedProjectCodes.add(b.project_code);
    for (const u of data.units) touchedProjectCodes.add(u.project_code);
    for (const a of data.amenities) touchedProjectCodes.add(a.project_code);
    for (const p of data.sales_policies) touchedProjectCodes.add(p.project_code);
    for (const f of data.faqs) touchedProjectCodes.add(f.project_code);

    // --prune only applies to projects that have rows in the sheet: a sheet with nothing but its
    // header is far more likely an unfinished file than a request to hide everything.
    const getPrunableProjectIds = (
      sheet: 'sales_policies' | 'faqs',
      existingRows: readonly { project_id: string; is_active: boolean }[],
    ): Set<string> => {
      const withRows = new Set(data[sheet].map((row) => projectIdByCode.get(row.project_code)));
      const prunable = new Set<string>();
      for (const id of touchedProjectIds) {
        if (withRows.has(id)) {
          prunable.add(id);
        } else if (existingRows.some((row) => row.project_id === id && row.is_active)) {
          warnings.push({
            sheet,
            row: 1,
            column: 'project_code',
            value: codeByProjectId.get(id) ?? id,
            message:
              'Sheet không có dòng nào của dự án này nên --prune bỏ qua, không ẩn dữ liệu cũ',
          });
        }
      }
      return prunable;
    };

    const touchedProjectIds: string[] = [];
    const codeByProjectId = new Map<string, string>();
    for (const pCode of touchedProjectCodes) {
      const pid = projectIdByCode.get(pCode);
      if (pid) {
        touchedProjectIds.push(pid);
        codeByProjectId.set(pid, pCode);
      }
    }

    // ------------------------------------------------------------------
    // 2. Upsert buildings
    // ------------------------------------------------------------------
    const buildingIdByKey = new Map<string, string>();
    if (touchedProjectIds.length > 0) {
      const existingBld = await client.query<{
        id: string;
        project_id: string;
        name: string;
        total_floors: number | null;
        description: string | null;
      }>(
        'SELECT id, project_id, name, total_floors, description FROM buildings WHERE project_id = ANY($1::uuid[])',
        [touchedProjectIds],
      );
      const bldMap = new Map<string, (typeof existingBld.rows)[number]>();
      for (const row of existingBld.rows) {
        const key = `${row.project_id}::${row.name}`;
        bldMap.set(key, row);
        buildingIdByKey.set(key, row.id);
      }

      for (const fileRow of data.buildings) {
        const projectId = projectIdByCode.get(fileRow.project_code) as string;
        const key = `${projectId}::${fileRow.name}`;
        const cur = bldMap.get(key);
        const b = cur
          ? keepAbsentColumns(
              fileRow,
              { total_floors: cur.total_floors, description: cur.description },
              presentColumns.buildings,
            )
          : fileRow;
        if (!cur) {
          const ins = await client.query<{ id: string }>(
            `INSERT INTO buildings (project_id, name, total_floors, description)
             VALUES ($1::uuid, $2, $3, $4) RETURNING id`,
            [projectId, b.name, b.total_floors, b.description],
          );
          const newId = ins.rows[0]?.id as string;
          buildingIdByKey.set(key, newId);
          stats.buildings.created += 1;
          changedProjectIds.add(projectId);
        } else {
          const changed =
            !sameNum(cur.total_floors, b.total_floors) || !sameStr(cur.description, b.description);
          if (changed) {
            await client.query(
              'UPDATE buildings SET total_floors=$2, description=$3 WHERE id=$1::uuid',
              [cur.id, b.total_floors, b.description],
            );
            stats.buildings.updated += 1;
            changedProjectIds.add(projectId);
          } else {
            stats.buildings.unchanged += 1;
          }
        }
      }
    }

    // ------------------------------------------------------------------
    // 3. Upsert units (batched UNNEST inserts for 5,000+ units performance)
    // ------------------------------------------------------------------
    if (data.presentSheets.has('units') && touchedProjectIds.length > 0) {
      const existingUnits = await client.query<{
        id: string;
        project_id: string;
        building_id: string | null;
        code: string;
        floor: number | null;
        unit_type: string | null;
        bedrooms: number | null;
        bathrooms: number | null;
        area_gross_m2: string | null;
        area_net_m2: string | null;
        direction: string | null;
        balcony_direction: string | null;
        view: string | null;
        price: string | null;
        price_per_m2: string | null;
        price_note: string | null;
        status: string;
        floorplan_url: string | null;
      }>(
        `SELECT id, project_id, building_id, code, floor, unit_type, bedrooms, bathrooms,
                area_gross_m2, area_net_m2, direction, balcony_direction, view,
                price, price_per_m2, price_note, status, floorplan_url
         FROM units WHERE project_id = ANY($1::uuid[])`,
        [touchedProjectIds],
      );

      const existingMap = new Map<string, (typeof existingUnits.rows)[number]>();
      for (const row of existingUnits.rows) {
        existingMap.set(`${row.project_id}::${row.code}`, row);
      }

      const fileUnitKeys = new Set<string>();
      const toInsert: { projectId: string; buildingId: string | null; unit: ValidUnit }[] = [];

      for (const fileRow of data.units) {
        const projectId = projectIdByCode.get(fileRow.project_code) as string;
        const fileBuildingId = fileRow.building_name
          ? (buildingIdByKey.get(`${projectId}::${fileRow.building_name}`) ?? null)
          : null;
        const key = `${projectId}::${fileRow.code}`;
        fileUnitKeys.add(key);

        const cur = existingMap.get(key);
        if (!cur) {
          toInsert.push({ projectId, buildingId: fileBuildingId, unit: fileRow });
          continue;
        }

        const curPrice = toNumOrNull(cur.price);
        const curPricePerM2 = toNumOrNull(cur.price_per_m2);
        const curGross = toNumOrNull(cur.area_gross_m2);
        const curNet = toNumOrNull(cur.area_net_m2);
        const buildingId = presentColumns.units.has('building_name')
          ? fileBuildingId
          : cur.building_id;
        const u = keepAbsentColumns(
          fileRow,
          {
            floor: cur.floor,
            unit_type: cur.unit_type,
            bedrooms: cur.bedrooms,
            bathrooms: cur.bathrooms,
            area_gross_m2: curGross,
            area_net_m2: curNet,
            direction: cur.direction,
            balcony_direction: cur.balcony_direction,
            view: cur.view,
            price: curPrice,
            price_per_m2: curPricePerM2,
            price_note: cur.price_note,
            floorplan_url: cur.floorplan_url,
          },
          presentColumns.units,
        );

        const changed =
          !sameStr(cur.building_id, buildingId) ||
          !sameNum(cur.floor, u.floor) ||
          !sameStr(cur.unit_type, u.unit_type) ||
          !sameNum(cur.bedrooms, u.bedrooms) ||
          !sameNum(cur.bathrooms, u.bathrooms) ||
          !sameNum(curGross, u.area_gross_m2) ||
          !sameNum(curNet, u.area_net_m2) ||
          !sameStr(cur.direction, u.direction) ||
          !sameStr(cur.balcony_direction, u.balcony_direction) ||
          !sameStr(cur.view, u.view) ||
          !sameNum(curPrice, u.price) ||
          !sameNum(curPricePerM2, u.price_per_m2) ||
          !sameStr(cur.price_note, u.price_note) ||
          !sameStr(cur.status, u.status) ||
          !sameStr(cur.floorplan_url, u.floorplan_url);

        if (changed) {
          if (!sameNum(curPrice, u.price)) {
            priceChanges.push({
              projectCode: u.project_code,
              unitCode: u.code,
              oldPrice: curPrice,
              newPrice: u.price,
            });
          }
          if (!sameStr(cur.status, u.status)) {
            statusChanges.push({
              projectCode: u.project_code,
              unitCode: u.code,
              oldStatus: cur.status,
              newStatus: u.status,
            });
          }

          await client.query(
            `UPDATE units
             SET building_id=$2::uuid, floor=$3, unit_type=$4, bedrooms=$5, bathrooms=$6,
                 area_gross_m2=$7, area_net_m2=$8, direction=$9, balcony_direction=$10, view=$11,
                 price=$12, price_per_m2=$13, price_note=$14, status=$15, floorplan_url=$16
             WHERE id=$1::uuid`,
            [
              cur.id,
              buildingId,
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
              u.floorplan_url,
            ],
          );
          stats.units.updated += 1;
          changedProjectIds.add(projectId);
        } else {
          stats.units.unchanged += 1;
        }
      }

      // Batch-insert new units via UNNEST
      for (let offset = 0; offset < toInsert.length; offset += UNIT_INSERT_BATCH_SIZE) {
        const batch = toInsert.slice(offset, offset + UNIT_INSERT_BATCH_SIZE);
        await client.query(
          `INSERT INTO units (
             project_id, building_id, code, floor, unit_type, bedrooms, bathrooms,
             area_gross_m2, area_net_m2, direction, balcony_direction, view,
             price, price_per_m2, price_note, status, floorplan_url
           )
           SELECT * FROM UNNEST(
             $1::uuid[], $2::uuid[], $3::text[], $4::int[], $5::text[],
             $6::smallint[], $7::smallint[], $8::numeric[], $9::numeric[],
             $10::text[], $11::text[], $12::text[], $13::numeric[],
             $14::numeric[], $15::text[], $16::text[], $17::text[]
           )`,
          [
            batch.map((x) => x.projectId),
            batch.map((x) => x.buildingId),
            batch.map((x) => x.unit.code),
            batch.map((x) => x.unit.floor),
            batch.map((x) => x.unit.unit_type),
            batch.map((x) => x.unit.bedrooms),
            batch.map((x) => x.unit.bathrooms),
            batch.map((x) => x.unit.area_gross_m2),
            batch.map((x) => x.unit.area_net_m2),
            batch.map((x) => x.unit.direction),
            batch.map((x) => x.unit.balcony_direction),
            batch.map((x) => x.unit.view),
            batch.map((x) => x.unit.price),
            batch.map((x) => x.unit.price_per_m2),
            batch.map((x) => x.unit.price_note),
            batch.map((x) => x.unit.status),
            batch.map((x) => x.unit.floorplan_url),
          ],
        );
        stats.units.created += batch.length;
        for (const item of batch) {
          changedProjectIds.add(item.projectId);
        }
      }

      // NEVER auto-delete or change status of DB units missing from file — only report them
      for (const row of existingUnits.rows) {
        const key = `${row.project_id}::${row.code}`;
        if (!fileUnitKeys.has(key)) {
          missingDbUnits.push({
            projectCode: codeByProjectId.get(row.project_id) ?? row.project_id,
            identifier: row.code,
            note: `Trạng thái hiện tại trong DB: ${row.status} (không tự xóa/đổi)`,
          });
        }
      }
    }

    // ------------------------------------------------------------------
    // 4. Upsert amenities (per decision 1A: no is_active column -> list missing on --prune)
    // ------------------------------------------------------------------
    if (data.presentSheets.has('amenities') && touchedProjectIds.length > 0) {
      const existingAmen = await client.query<{
        id: string;
        project_id: string;
        category: string | null;
        name: string;
        description: string | null;
        is_internal: boolean;
        distance_km: string | null;
        travel_min: number | null;
      }>(
        `SELECT id, project_id, category, name, description, is_internal, distance_km, travel_min
         FROM amenities WHERE project_id = ANY($1::uuid[]) ORDER BY created_at, id`,
        [touchedProjectIds],
      );
      const amenMap = new Map(existingAmen.rows.map((r) => [`${r.project_id}::${r.name}`, r]));
      const fileAmenKeys = new Set<string>();

      for (const fileRow of data.amenities) {
        const projectId = projectIdByCode.get(fileRow.project_code) as string;
        const key = `${projectId}::${fileRow.name}`;
        fileAmenKeys.add(key);

        const cur = amenMap.get(key);
        const a = cur
          ? keepAbsentColumns(
              fileRow,
              {
                category: cur.category,
                description: cur.description,
                is_internal: cur.is_internal,
                distance_km: toNumOrNull(cur.distance_km),
                travel_min: cur.travel_min,
              },
              presentColumns.amenities,
            )
          : fileRow;
        if (!cur) {
          await client.query(
            `INSERT INTO amenities (project_id, category, name, description, is_internal, distance_km, travel_min)
             VALUES ($1::uuid, $2, $3, $4, $5, $6, $7)`,
            [
              projectId,
              a.category,
              a.name,
              a.description,
              a.is_internal,
              a.distance_km,
              a.travel_min,
            ],
          );
          stats.amenities.created += 1;
          changedProjectIds.add(projectId);
        } else {
          const changed =
            !sameStr(cur.category, a.category) ||
            !sameStr(cur.description, a.description) ||
            cur.is_internal !== a.is_internal ||
            !sameNum(toNumOrNull(cur.distance_km), a.distance_km) ||
            !sameNum(cur.travel_min, a.travel_min);

          if (changed) {
            await client.query(
              `UPDATE amenities
               SET category=$2, description=$3, is_internal=$4, distance_km=$5, travel_min=$6
               WHERE id=$1::uuid`,
              [cur.id, a.category, a.description, a.is_internal, a.distance_km, a.travel_min],
            );
            stats.amenities.updated += 1;
            changedProjectIds.add(projectId);
          } else {
            stats.amenities.unchanged += 1;
          }
        }
      }

      if (prune) {
        for (const row of existingAmen.rows) {
          const key = `${row.project_id}::${row.name}`;
          if (!fileAmenKeys.has(key)) {
            missingDbAmenities.push({
              projectCode: codeByProjectId.get(row.project_id) ?? row.project_id,
              identifier: row.name,
              note: 'Bảng amenities chưa có cột is_active trong schema gốc (không tự xóa, chỉ liệt kê)',
            });
          }
        }
      }
    }

    // ------------------------------------------------------------------
    // 5. Upsert sales_policies + --prune (is_active = false)
    // ------------------------------------------------------------------
    if (data.presentSheets.has('sales_policies') && touchedProjectIds.length > 0) {
      const existingPol = await client.query<{
        id: string;
        project_id: string;
        policy_type: string;
        title: string;
        content: string;
        valid_from: string | null;
        valid_to: string | null;
        is_active: boolean;
      }>(
        `SELECT id, project_id, policy_type, title, content,
                valid_from::text AS valid_from, valid_to::text AS valid_to, is_active
         FROM sales_policies WHERE project_id = ANY($1::uuid[]) ORDER BY created_at, id`,
        [touchedProjectIds],
      );
      const polMap = new Map(
        existingPol.rows.map((r) => [`${r.project_id}::${r.policy_type}::${r.title}`, r]),
      );
      const filePolKeys = new Set<string>();

      for (const fileRow of data.sales_policies) {
        const projectId = projectIdByCode.get(fileRow.project_code) as string;
        const key = `${projectId}::${fileRow.policy_type}::${fileRow.title}`;
        filePolKeys.add(key);

        const cur = polMap.get(key);
        const p = cur
          ? keepAbsentColumns(
              fileRow,
              { valid_from: cur.valid_from, valid_to: cur.valid_to },
              presentColumns.sales_policies,
            )
          : fileRow;
        if (!cur) {
          await client.query(
            `INSERT INTO sales_policies (project_id, policy_type, title, content, valid_from, valid_to, is_active)
             VALUES ($1::uuid, $2, $3, $4, $5::date, $6::date, true)`,
            [projectId, p.policy_type, p.title, p.content, p.valid_from, p.valid_to],
          );
          stats.sales_policies.created += 1;
          changedProjectIds.add(projectId);
        } else {
          const changed =
            !sameStr(cur.content, p.content) ||
            !sameStr(cur.valid_from, p.valid_from) ||
            !sameStr(cur.valid_to, p.valid_to) ||
            !cur.is_active;

          if (changed) {
            await client.query(
              `UPDATE sales_policies
               SET content=$2, valid_from=$3::date, valid_to=$4::date, is_active=true
               WHERE id=$1::uuid`,
              [cur.id, p.content, p.valid_from, p.valid_to],
            );
            stats.sales_policies.updated += 1;
            changedProjectIds.add(projectId);
          } else {
            stats.sales_policies.unchanged += 1;
          }
        }
      }

      if (prune) {
        const prunable = getPrunableProjectIds('sales_policies', existingPol.rows);
        for (const row of existingPol.rows) {
          const key = `${row.project_id}::${row.policy_type}::${row.title}`;
          if (row.is_active && prunable.has(row.project_id) && !filePolKeys.has(key)) {
            await client.query('UPDATE sales_policies SET is_active = false WHERE id = $1::uuid', [
              row.id,
            ]);
            stats.sales_policies.pruned += 1;
            changedProjectIds.add(row.project_id);
          }
        }
      }
    }

    // ------------------------------------------------------------------
    // 6. Upsert faqs + --prune (is_active = false)
    // ------------------------------------------------------------------
    if (data.presentSheets.has('faqs') && touchedProjectIds.length > 0) {
      const existingFaq = await client.query<{
        id: string;
        project_id: string;
        question: string;
        answer: string;
        is_active: boolean;
      }>(
        `SELECT id, project_id, question, answer, is_active
         FROM faqs WHERE project_id = ANY($1::uuid[]) ORDER BY created_at, id`,
        [touchedProjectIds],
      );
      const faqMap = new Map(existingFaq.rows.map((r) => [`${r.project_id}::${r.question}`, r]));
      const fileFaqKeys = new Set<string>();

      for (const f of data.faqs) {
        const projectId = projectIdByCode.get(f.project_code) as string;
        const key = `${projectId}::${f.question}`;
        fileFaqKeys.add(key);

        const cur = faqMap.get(key);
        if (!cur) {
          await client.query(
            `INSERT INTO faqs (project_id, question, answer, is_active)
             VALUES ($1::uuid, $2, $3, true)`,
            [projectId, f.question, f.answer],
          );
          stats.faqs.created += 1;
          changedProjectIds.add(projectId);
        } else {
          const changed = !sameStr(cur.answer, f.answer) || !cur.is_active;
          if (changed) {
            await client.query('UPDATE faqs SET answer=$2, is_active=true WHERE id=$1::uuid', [
              cur.id,
              f.answer,
            ]);
            stats.faqs.updated += 1;
            changedProjectIds.add(projectId);
          } else {
            stats.faqs.unchanged += 1;
          }
        }
      }

      if (prune) {
        const prunable = getPrunableProjectIds('faqs', existingFaq.rows);
        for (const row of existingFaq.rows) {
          const key = `${row.project_id}::${row.question}`;
          if (row.is_active && prunable.has(row.project_id) && !fileFaqKeys.has(key)) {
            await client.query('UPDATE faqs SET is_active = false WHERE id = $1::uuid', [row.id]);
            stats.faqs.pruned += 1;
            changedProjectIds.add(row.project_id);
          }
        }
      }
    }

    // ------------------------------------------------------------------
    // 7. Project-level coalescing outbox event (only when actual changes occurred)
    // ------------------------------------------------------------------
    for (const projectId of changedProjectIds) {
      await client.query(
        `INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, payload)
         VALUES ('chunk.rebuild', 'projects', $1::uuid, jsonb_build_object('project_id', $1::uuid, 'op', 'IMPORT'))`,
        [projectId],
      );
    }

    if (dryRun) {
      await client.query('ROLLBACK');
    } else {
      await client.query('COMMIT');
    }

    return {
      source: options.sourceLabel,
      dryRun,
      prune,
      projectFilter,
      success: true,
      exitCode: 0,
      errors: [],
      warnings,
      stats,
      priceChanges,
      statusChanges,
      missingDbUnits,
      missingDbAmenities,
      durationMs: Date.now() - startedAt,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
