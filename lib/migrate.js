import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { pool } from './db.js';

// Runs every migrations/NNN_*.sql not yet applied, in order, each in its own transaction.
// The advisory lock stops two app instances migrating at the same time.
export async function migrate(dir = path.resolve('migrations')) {
  const client = await pool().connect();
  try {
    await client.query('select pg_advisory_lock(7310421)');
    await client.query(`create table if not exists schema_migrations (
      version text primary key, applied_at timestamptz not null default now())`);
    const { rows } = await client.query('select version from schema_migrations');
    const done = new Set(rows.map((r) => r.version));
    const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
    const applied = [];
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = await readFile(path.join(dir, file), 'utf8');
      await client.query('begin');
      try {
        await client.query(sql);
        await client.query('insert into schema_migrations (version) values ($1)', [file]);
        await client.query('commit');
        applied.push(file);
      } catch (err) {
        await client.query('rollback');
        throw new Error(`Migration ${file} failed: ${err.message}`);
      }
    }
    return applied;
  } finally {
    await client.query('select pg_advisory_unlock(7310421)').catch(() => {});
    client.release();
  }
}
