import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import pg from 'pg';

if (!process.env.CONTROL_DATABASE_URL) throw new Error('CONTROL_DATABASE_URL is required.');
const folder = new URL('../db/', import.meta.url);
const client = new pg.Client({ connectionString: process.env.CONTROL_DATABASE_URL });
await client.connect();
try {
  await client.query('BEGIN');
  await client.query('SELECT pg_advisory_xact_lock(953924120)');
  await client.query('CREATE TABLE IF NOT EXISTS control_migrations (name text PRIMARY KEY, checksum text NOT NULL)');
  for (const name of (await readdir(folder)).filter(entry => /^\d+_.+\.sql$/.test(entry)).sort()) {
    const sql = await readFile(new URL(name, folder), 'utf8');
    const checksum = createHash('sha256').update(sql).digest('hex');
    const { rows: [existing] } = await client.query('SELECT checksum FROM control_migrations WHERE name = $1', [name]);
    if (existing && existing.checksum !== checksum) throw new Error(`Applied Control Center migration changed: ${name}`);
    if (existing) continue;
    await client.query(sql);
    await client.query('INSERT INTO control_migrations (name, checksum) VALUES ($1, $2)', [name, checksum]);
    console.log(`Control Center applied ${name}`);
  }
  await client.query('COMMIT');
} catch (error) {
  await client.query('ROLLBACK');
  throw error;
} finally { await client.end(); }
