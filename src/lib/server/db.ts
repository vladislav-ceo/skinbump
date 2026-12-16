import pg, { type PoolClient } from 'pg';
import { connectionConfig } from '../../../scripts/connection.mjs';

const globalDb = globalThis as typeof globalThis & { upgraderPool?: pg.Pool };
export const db = globalDb.upgraderPool ?? new pg.Pool({ ...connectionConfig(), max: 12, connectionTimeoutMillis: 4000 });
globalDb.upgraderPool = db;
export const brand = () => process.env.APP_BRAND || 'skinup';

export class Rejected extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

export async function transaction<T>(work: (client: PoolClient) => Promise<T>) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const value = await work(client);
    await client.query('COMMIT');
    return value;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
