import { resolve } from 'node:path';

export function connectionConfig() {
  if (process.env.DATABASE_URL) return { connectionString: process.env.DATABASE_URL };
  return {
    host: resolve('.runtime/postgres/socket'), port: 55432,
    user: 'upgrader', database: 'upgrader',
  };
}
