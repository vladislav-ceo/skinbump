import { z } from 'zod';
import { environments, type Access } from './access';
import { RequestFailure, transaction } from './db';
import { deriveConversion } from './conversions';

export const projectId = z.string().regex(/^[a-z0-9][a-z0-9-]{1,47}$/);
const identifier = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const financialEvents = ['payment.created', 'payment.completed', 'payment.failed', 'payment.refunded', 'deposit.first', 'deposit.repeat'];
const countedPayments = ['payment.completed', 'payment.refunded', 'deposit.first', 'deposit.repeat'];
const attributes = z.record(z.string().regex(/^(utm_(source|medium|campaign|content|term)|external_click_id|subid|gclid|fbclid|ttclid|sub[1-9]\d?|sub_[a-z][a-z0-9_]{0,27})$/),
  z.string().trim().min(1).max(256));
const click = z.string().trim().min(1).max(256);

export const eventInput = z.strictObject({
  event_id: identifier,
  event_type: z.string().regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/).max(80),
  schema_version: z.literal(1),
  project_id: projectId,
  environment: z.enum(environments),
  occurred_at: z.iso.datetime({ offset: true }),
  user_id: identifier.optional(),
  transaction_id: identifier.optional(),
  click_id: click.optional(),
  touch_id: click.optional(),
  first_touch: z.strictObject({ click_id: click, attribution: attributes }).optional(),
  amount_minor: z.number().int().nonnegative().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  attribution: attributes.optional(),
  data: z.strictObject({
    country: z.string().regex(/^[A-Z]{2}$/).optional(),
    method: z.string().regex(/^[a-z0-9_-]{1,40}$/).optional(),
    method_id: projectId.optional(),
    coins: z.number().int().nonnegative().optional(),
    round_id: identifier.optional(),
    wager_id: identifier.optional(),
    multiplier_hundredths: z.number().int().min(0).max(10_000).optional(),
    enabled: z.boolean().optional(),
    landed_at: z.iso.datetime({ offset: true }).optional(),
    landing_path: z.string().regex(/^\/(?:[a-z0-9_%-]+(?:\/[a-z0-9_%-]+)*\/?)?$/i).max(160).optional(),
    won: z.boolean().optional(),
    source_price: z.number().int().nonnegative().optional(),
    stake_kind: z.enum(['item', 'coins']).optional(),
  }).optional(),
}).superRefine((event, context) => {
  if (financialEvents.includes(event.event_type) && (!event.transaction_id || !event.user_id)) {
    context.addIssue({ code: 'custom', path: ['transaction_id'], message: 'Платёж требует transaction_id и user_id.' });
  }
  const money = event.amount_minor !== undefined && event.currency !== undefined;
  if ((countedPayments.includes(event.event_type) && !money) || ((event.amount_minor === undefined) !== (event.currency === undefined))) {
    context.addIssue({ code: 'custom', path: ['amount_minor'], message: 'Передайте сумму в минорных единицах и валюту.' });
  }
  if (['traffic.clicked', 'traffic.linked'].includes(event.event_type)) {
    if (!event.click_id || !event.data?.landed_at || !event.data?.landing_path || (event.event_type === 'traffic.linked' && !event.user_id)) {
      context.addIssue({ code: 'custom', path: ['click_id'], message: 'Для касания укажите click_id, время и путь. Для привязки также нужен user_id.' });
    }
  }
});

export async function acceptEvent(access: Access, input: z.infer<typeof eventInput>) {
  if (input.project_id !== access.project_id || input.environment !== access.environment) {
    throw new RequestFailure('Ключ относится к другому проекту или среде.', 403);
  }
  const values = [input.project_id, input.environment, input.event_id, input.event_type, input.occurred_at, input.user_id ?? null,
    input.transaction_id ?? null, input.click_id ?? null, input.amount_minor ?? null, input.currency ?? null, input.attribution ?? {}, input.data ?? {},
    input.first_touch ?? null, input.touch_id ?? null];
  const traffic = input.event_type === 'traffic.clicked' || input.event_type === 'traffic.linked';
  return transaction(async client => {
    const added = await client.query(`INSERT INTO project_events
      (project_id, environment, event_id, event_type, occurred_at, user_id, transaction_id, click_id, amount_minor, currency, attribution, data, first_touch, touch_id)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) ON CONFLICT DO NOTHING`, values);
    if (added.rowCount) {
      if (traffic) {
        const tracked = await client.query(`INSERT INTO project_clicks (project_id, environment, click_id, user_id, landed_at, landing_path, attribution, visitor_click_id)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (project_id, environment, click_id) DO UPDATE
          SET user_id = COALESCE(project_clicks.user_id, EXCLUDED.user_id),
            visitor_click_id = CASE WHEN EXCLUDED.user_id IS NULL THEN EXCLUDED.visitor_click_id
              ELSE COALESCE(project_clicks.visitor_click_id, EXCLUDED.visitor_click_id) END
          WHERE (project_clicks.landed_at, project_clicks.landing_path, project_clicks.attribution)
            IS NOT DISTINCT FROM (EXCLUDED.landed_at, EXCLUDED.landing_path, EXCLUDED.attribution)
            AND (project_clicks.user_id IS NULL OR EXCLUDED.user_id IS NULL OR project_clicks.user_id = EXCLUDED.user_id)`,
        [input.project_id, input.environment, input.touch_id ?? input.click_id, input.user_id ?? null, input.data?.landed_at,
          input.data?.landing_path, input.attribution ?? {}, input.click_id]);
        if (!tracked.rowCount) throw new RequestFailure('Click ID конфликтует с касанием проекта.', 409);
      }
      const identity = traffic ? (input.touch_id ? input.click_id : null) : input.first_touch?.click_id ?? input.click_id;
      if (input.user_id && identity) await client.query(`INSERT INTO project_click_identities (project_id, environment, user_id, click_id)
        VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`, [input.project_id, input.environment, input.user_id, identity]);
      await deriveConversion(client, input.project_id, input.environment, input.event_id);
      return { event_id: input.event_id, duplicate: false };
    }

    const { rows } = await client.query<{ event_id: string; same_payload: boolean; same_payment: boolean }>(`
      SELECT event_id,
        (event_type, occurred_at, user_id, transaction_id, click_id, amount_minor, currency, attribution, data, first_touch, touch_id)
          IS NOT DISTINCT FROM ($4::text, $5::timestamptz, $6::text, $7::text, $8::text, $9::bigint, $10::text, $11::jsonb, $12::jsonb, $13::jsonb, $14::text) AS same_payload,
        (event_type, user_id, transaction_id, amount_minor, currency)
          IS NOT DISTINCT FROM ($4::text, $6::text, $7::text, $9::bigint, $10::text) AS same_payment
      FROM project_events WHERE project_id = $1 AND environment = $2 AND (event_id = $3
        OR ($15::boolean AND event_type = $4 AND transaction_id = $7)
        OR ($4 = 'deposit.first' AND event_type = $4 AND user_id = $6))
      ORDER BY (event_id = $3) DESC LIMIT 2`, [...values, financialEvents.includes(input.event_type)]);
    const match = rows[0];
    if (match && (match.event_id === input.event_id ? match.same_payload : match.same_payment)) {
      return { event_id: match.event_id, duplicate: true };
    }
    throw new RequestFailure('Событие конфликтует с уже записанным фактом.', 409);
  });
}
