// npm run db:migrate: applies migrations/*.sql to DATABASE_URL (the server also does this when it starts).
import { existsSync } from 'node:fs';
import { migrate } from '../lib/migrate.js';
import { pool } from '../lib/db.js';

if (existsSync('.env')) process.loadEnvFile('.env');
const applied = await migrate();
console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'Database is up to date.');
await pool().end();
