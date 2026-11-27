import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import type { PoolClient } from 'pg';
type Applied = { version: number; name: string; checksum: string };
const schema = 'tools_legacy_checkpoint';
const directory = new URL('../../../database/legacy-tools/', import.meta.url);
const normalize = (text: string) =>
  text.replaceAll(schema + '.', '').replaceAll('public.', '');
async function layout(client: PoolClient, namespace: string, table: string) {
  const columns = (
    await client.query<{
      name: string;
      type: string;
      nullable: boolean;
      default: string | null;
    }>(
      `SELECT a.attname AS name,format_type(a.atttypid,a.atttypmod) AS type,a.attnotnull AS nullable,pg_get_expr(d.adbin,d.adrelid) AS "default" FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum WHERE n.nspname=$1 AND c.relname=$2 AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum`,
      [namespace, table],
    )
  ).rows;
  const constraints = (
    await client.query<{ name: string; definition: string }>(
      `SELECT con.conname AS name,pg_get_constraintdef(con.oid) AS definition FROM pg_constraint con JOIN pg_class c ON c.oid=con.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relname=$2 ORDER BY con.conname`,
      [namespace, table],
    )
  ).rows;
  const indexes = (
    await client.query<{ indexname: string; indexdef: string }>(
      'SELECT indexname,indexdef FROM pg_indexes WHERE schemaname=$1 AND tablename=$2 ORDER BY indexname',
      [namespace, table],
    )
  ).rows;
  return {
    columns,
    signature: JSON.stringify(
      { columns, constraints, indexes },
      (_k, value: unknown) =>
        typeof value === 'string' ? normalize(value) : value,
    ),
  };
}
/** Move authentic, checksum-verified history/data aside. Never relabel an applied row. */
export async function prepareLegacyTools(
  client: PoolClient,
  history: Applied[],
  canonical: Applied[],
): Promise<string[] | null> {
  if (history[3]?.name !== '0004_tasks.sql') return null;
  const files = (await readdir(directory))
    .filter((x) => /^\d{4}_.+\.sql$/.test(x))
    .sort();
  const expected = [...canonical.slice(0, 3)],
    tables: string[] = [];
  for (const name of files) {
    const sql = await readFile(new URL(name, directory), 'utf8');
    expected.push({
      version: Number(name.slice(0, 4)),
      name,
      checksum: createHash('sha256').update(sql).digest('hex'),
    });
    for (const m of sql.matchAll(/CREATE TABLE public\.([a-z_]+)/g))
      tables.push(m[1]!);
  }
  if (
    history.length !== 9 ||
    expected.length !== 9 ||
    history.some(
      (row, i) =>
        row.version !== expected[i]?.version ||
        row.name !== expected[i]?.name ||
        row.checksum !== expected[i]?.checksum,
    )
  )
    throw Error(
      'Unrecognized legacy Tools history; no changes made. Restore the exact checkpoint files before transitioning.',
    );
  await client.query(
    'LOCK TABLE public.schema_migrations,public.app_user,public.user_profile,' +
      tables.map((t) => 'public.' + t).join(',') +
      ' IN ACCESS EXCLUSIVE MODE',
  );
  await client.query('CREATE SCHEMA ' + schema);
  await client.query(
    'COMMENT ON SCHEMA ' +
      schema +
      " IS 'Verified pre-integration Tools checkpoint. Original ledger and data are preserved; application uses public.'",
  );
  for (const table of tables)
    await client.query('ALTER TABLE public.' + table + ' SET SCHEMA ' + schema);
  await client.query(
    'ALTER TABLE public.schema_migrations SET SCHEMA ' + schema,
  );
  await client.query(
    `CREATE TABLE public.schema_migrations(version integer PRIMARY KEY CHECK(version>0),name text NOT NULL UNIQUE,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
  );
  // These exact common rows describe SQL that really executed; preserve their original provenance.
  await client.query(
    'INSERT INTO public.schema_migrations SELECT * FROM ' +
      schema +
      '.schema_migrations WHERE version<=3',
  );
  await client.query(
    `ALTER TABLE public.user_profile RENAME COLUMN academic_results TO tools_checkpoint_academic_results;ALTER TABLE public.user_profile RENAME COLUMN academic_results_synced_at TO tools_checkpoint_academic_results_synced_at;ALTER TABLE public.user_profile RENAME CONSTRAINT academic_results_object TO tools_checkpoint_academic_results_object`,
  );
  await client.query(
    "SELECT set_config('balamandian.restore_tools_checkpoint','on',true)",
  );
  return tables;
}
export async function restoreLegacyTools(client: PoolClient, tables: string[]) {
  for (const table of tables) {
    const before = await layout(client, schema, table),
      after = await layout(client, 'public', table);
    if (before.signature !== after.signature)
      throw Error(
        'Legacy Tools schema differs for ' +
          table +
          '; the transition was rolled back.',
      );
    const columns = before.columns.map((c) => '"' + c.name + '"').join(',');
    await client.query(
      'INSERT INTO public.' +
        table +
        '(' +
        columns +
        ') SELECT ' +
        columns +
        ' FROM ' +
        schema +
        '.' +
        table,
    );
    const changed = (
      await client.query<{ changed: boolean }>(
        `SELECT EXISTS((SELECT to_jsonb(old) FROM ${schema}.${table} old EXCEPT SELECT to_jsonb(current) FROM public.${table} current) UNION ALL (SELECT to_jsonb(current) FROM public.${table} current EXCEPT SELECT to_jsonb(old) FROM ${schema}.${table} old)) AS changed`,
      )
    ).rows[0]!.changed;
    if (changed)
      throw Error(
        'Tools data verification failed for ' +
          table +
          '; the transition was rolled back.',
      );
  }
  await client.query(
    `UPDATE public.user_profile SET academic_results=tools_checkpoint_academic_results,academic_results_synced_at=tools_checkpoint_academic_results_synced_at WHERE academic_results IS DISTINCT FROM tools_checkpoint_academic_results OR academic_results_synced_at IS DISTINCT FROM tools_checkpoint_academic_results_synced_at`,
  );
}
