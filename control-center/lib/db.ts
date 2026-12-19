import pg, { type PoolClient } from 'pg';

let pool: pg.Pool | undefined;

export function database() {
  if (!process.env.CONTROL_DATABASE_URL) throw new Error('CONTROL_DATABASE_URL is required');
  return pool ??= new pg.Pool({ connectionString: process.env.CONTROL_DATABASE_URL, max: 8, connectionTimeoutMillis: 4000 });
}

export class RequestFailure extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

export async function transaction<T>(run: (client: PoolClient) => Promise<T>) {
  const client = await database().connect();
  try {
    await client.query('BEGIN');
    const result = await run(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
