import pg from 'pg';
import { readFileSync } from 'node:fs';

// Ids and counts are bigint in Postgres; they stay far below 2^53, so plain numbers are safe.
pg.types.setTypeParser(20, (v) => Number(v));

// One pool per process, shared by the custom server and the Next.js route handlers
// (they are bundled separately, so the pool lives on globalThis).
// TLS to the database checks the server's certificate by default ("require"). "no-verify" encrypts without checking,
// only for providers whose certificate Node cannot verify; PGSSLROOTCERT may point to the provider's CA file.
export function sslOption(mode) {
  if (mode === 'require') {
    const ca = process.env.PGSSLROOTCERT;
    return ca ? { rejectUnauthorized: true, ca: readFileSync(ca, 'utf8') } : { rejectUnauthorized: true };
  }
  if (mode === 'no-verify') return { rejectUnauthorized: false };
  return undefined;
}

export function pool() {
  if (!globalThis.__chatPool) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error('DATABASE_URL is not set');
    globalThis.__chatPool = new pg.Pool({
      connectionString: url,
      max: Number(process.env.PG_POOL_MAX || 10),
      ssl: sslOption(process.env.PGSSL),
    });
  }
  return globalThis.__chatPool;
}

export const q = (text, params) => pool().query(text, params);

export async function tx(fn) {
  const client = await pool().connect();
  try {
    await client.query('begin');
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
