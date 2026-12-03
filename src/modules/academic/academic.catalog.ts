import type { Pool, PoolClient } from 'pg';
import type { SisAdapter } from '../../integrations/sis/sis.adapter.js';
import { transaction } from '../community/community.shared.js';

type CatalogSource = Pick<SisAdapter, 'catalog'>;
type Department = { id: number; code: string; name: string; faculty: string };
type Course = { code: string; name: string; departmentIds: number[] };

function malformed(): never {
  throw new Error(
    'The institutional catalog returned invalid records. The previous snapshot was preserved.',
  );
}

function field(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    malformed();
  return value;
}

function identifier(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > 2147483647
  )
    malformed();
  return value;
}

function row(value: unknown) {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    malformed();
  return value as Record<string, unknown>;
}

async function pages(source: CatalogSource, kind: 'courses' | 'departments') {
  const items: Record<string, unknown>[] = [];
  const cursors = new Set<string>();
  let cursor: string | null = null;
  while (cursors.size < 500) {
    const page = await source.catalog(kind, cursor);
    if (!Array.isArray(page.items) || page.items.length > 80) malformed();
    items.push(...page.items.map(row));
    if (page.next === null) return items;
    cursor = field(page.next, 20);
    if (cursors.has(cursor) || page.items.length === 0) malformed();
    cursors.add(cursor);
  }
  return malformed();
}

export async function readCatalog(source: CatalogSource) {
  const [departmentRows, courseRows] = await Promise.all([
    pages(source, 'departments'),
    pages(source, 'courses'),
  ]);
  const departments: Department[] = departmentRows.map((v) => ({
    id: identifier(v.id),
    code: field(v.code, 20),
    name: field(v.name, 150),
    faculty: field(v.faculty, 20),
  }));
  const courses: Course[] = courseRows.map((v) => {
    if (!Array.isArray(v.departmentIds)) malformed();
    return {
      code: field(v.code, 20),
      name: field(v.name, 200),
      departmentIds: v.departmentIds.map(identifier),
    };
  });
  if (!departments.length) malformed();
  return { departments, courses };
}

export async function writeCatalog(
  db: PoolClient,
  { departments, courses }: Awaited<ReturnType<typeof readCatalog>>,
) {
  await db.query(
    "SELECT pg_advisory_xact_lock(hashtext('balamandian academic catalog'))",
  );
  await db.query(
    'UPDATE public.academic_department SET active=false WHERE active',
  );
  await db.query('UPDATE public.academic_course SET active=false WHERE active');
  await db.query(
    `INSERT INTO public.academic_department(id,code,name,faculty)
      SELECT id,code,name,faculty FROM jsonb_to_recordset($1::jsonb) AS r(id int,code text,name text,faculty text)
      ON CONFLICT(id) DO UPDATE SET code=excluded.code,name=excluded.name,faculty=excluded.faculty,active=true`,
    [JSON.stringify(departments)],
  );
  await db.query(
    `INSERT INTO public.academic_course(code,name)
      SELECT code,name FROM jsonb_to_recordset($1::jsonb) AS r(code text,name text)
      ON CONFLICT(code) DO UPDATE SET name=excluded.name,active=true`,
    [JSON.stringify(courses)],
  );
  await db.query(`DELETE FROM public.academic_course_department cd USING public.academic_course c
      WHERE c.code=cd.course_code AND c.active`);
  const relationships = courses.flatMap((c) =>
    [...new Set(c.departmentIds)].map((id) => ({ code: c.code, id })),
  );
  await db.query(
    `INSERT INTO public.academic_course_department(course_code,department_id)
      SELECT code,id FROM jsonb_to_recordset($1::jsonb) AS r(code text,id int)`,
    [JSON.stringify(relationships)],
  );
  return { departments: departments.length, courses: courses.length };
}

export async function syncCatalog(pool: Pool, source: CatalogSource) {
  const catalog = await readCatalog(source);
  return transaction(pool, (db) => writeCatalog(db, catalog));
}
