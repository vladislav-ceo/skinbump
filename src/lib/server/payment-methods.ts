import type { PoolClient } from 'pg';
import { z } from 'zod';
import { depositMethodLabels, depositMethods, type PaymentMethodOption } from '../model';
import { brand, db } from './db';

const methodSchema = z.object({ id: z.string().regex(/^[a-z0-9][a-z0-9-]{1,47}$/), kind: z.enum(depositMethods), name: z.string().min(2).max(100) });
const configSchema = z.object({ project_id: z.string(), environment: z.enum(['sandbox', 'production']), methods: z.array(methodSchema).max(100) });

export async function paymentMethods(client: Pick<PoolClient, 'query'> = db): Promise<{ managed: boolean; methods: PaymentMethodOption[] }> {
  const base = process.env.CONTROL_CONFIG_URL;
  if (!base) return { managed: false, methods: depositMethods.map(kind => ({ id: kind, kind, name: depositMethodLabels[kind] })) };
  const project = process.env.CONTROL_CENTER_PROJECT_ID;
  const environment = process.env.CONTROL_CENTER_ENVIRONMENT || 'sandbox';
  const token = process.env.CONTROL_CONFIG_KEY;
  if (!project || !token) return { managed: true, methods: [] };
  const address = new URL(base);
  if (address.username || address.password || !(address.protocol === 'https:'
    || (address.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(address.hostname)))) return { managed: true, methods: [] };
  const scope = [brand(), project, environment];
  const { rows: [cached] } = await client.query<{ methods: PaymentMethodOption[]; checked_at: Date }>(`
    SELECT methods, checked_at FROM payment_method_snapshots WHERE brand_id = $1 AND project_id = $2 AND environment = $3`, scope);
  const now = new Date();
  const age = cached ? now.getTime() - cached.checked_at.getTime() : Infinity;
  if (age < 5000) return { managed: true, methods: cached.methods };
  let config;
  try {
    const response = await fetch(address, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(2500), headers: { Authorization: `Bearer ${token}` } });
    if (response.status >= 400 && response.status < 500 && response.status !== 429) return { managed: true, methods: [] };
    if (!response.ok) throw new Error('Configuration unavailable');
    config = configSchema.parse(await response.json());
  } catch {
    return { managed: true, methods: age < 600_000 ? cached.methods : [] };
  }
  if (config.project_id !== project || config.environment !== environment) return { managed: true, methods: [] };
  const { rows: [saved] } = await client.query<{ methods: PaymentMethodOption[] }>(`INSERT INTO payment_method_snapshots
    (brand_id, project_id, environment, methods, checked_at) VALUES ($1, $2, $3, $4, $5)
    ON CONFLICT (brand_id, project_id, environment) DO UPDATE SET methods = CASE
      WHEN payment_method_snapshots.checked_at <= EXCLUDED.checked_at THEN EXCLUDED.methods ELSE payment_method_snapshots.methods END,
      checked_at = GREATEST(payment_method_snapshots.checked_at, EXCLUDED.checked_at) RETURNING methods`,
  [...scope, JSON.stringify(config.methods), now]);
  return { managed: true, methods: saved.methods };
}
