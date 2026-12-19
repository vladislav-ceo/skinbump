import { createHmac } from 'node:crypto';

function configuredUrl(variable) {
  const raw = process.env[variable];
  if (!raw) return null;
  const url = new URL(raw);
  const loopback = ['localhost', '127.0.0.1'].includes(url.hostname);
  if (url.username || url.password || !(url.protocol === 'https:' || (url.protocol === 'http:' && loopback))) {
    throw new Error(`${variable} must use HTTPS or local HTTP, without embedded credentials.`);
  }
  return url;
}

function signedWebhook(name) {
  const slug = name.toUpperCase();
  const url = configuredUrl(`${slug}_WEBHOOK_URL`);
  if (!url) return null;
  const secret = process.env[`${slug}_WEBHOOK_SECRET`];
  if (!secret || secret.length < 16) throw new Error(`${slug}_WEBHOOK_SECRET must contain at least 16 characters.`);
  return { name, async send(row) {
    const { tracking, ...properties } = row.payload;
    const body = JSON.stringify({ id: row.id, brand: row.brand_id, name: row.name,
      occurredAt: row.created_at, sandbox: true, properties });
    const signature = createHmac('sha256', secret).update(body).digest('hex');
    const response = await fetch(url, { method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': row.id, 'X-Event-Signature': `sha256=${signature}` } });
    await response.body?.cancel();
    return response.ok ? null : `HTTP ${response.status}`;
  } };
}

function keitaro() {
  const endpoint = configuredUrl('KEITARO_SANDBOX_POSTBACK_URL');
  if (!endpoint) return null;
  return { name: 'keitaro', async send(row) {
    const fields = row.payload.attribution;
    if (row.name !== 'first_deposit' || !fields?.subid) return 'Отсутствует идентификатор клика Keitaro';
    const url = new URL(endpoint);
    url.searchParams.set('subid', fields.subid);
    url.searchParams.set('status', 'deposit');
    url.searchParams.set('tid', row.id);
    url.searchParams.set('payout', '0');
    url.searchParams.set('return', 'OK');
    for (let n = 1; n <= 30; n++) {
      if (fields[`sub${n}`]) url.searchParams.set(`sub_id_${n}`, fields[`sub${n}`]);
    }
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(5000) });
    if (!response.ok) {
      await response.body?.cancel();
      return `HTTP ${response.status}`;
    }
    return (await response.text()).trim() === 'OK' ? null : 'Keitaro не подтвердил постбэк';
  } };
}

const controlEventTypes = {
  traffic_click: 'traffic.clicked',
  traffic_linked: 'traffic.linked',
  register: 'user.registered',
  logged_in: 'user.logged_in',
  deposit_pending: 'payment.created',
  deposit_succeeded: 'payment.completed',
  deposit_failed: 'payment.failed',
  deposit_refunded: 'payment.refunded',
  first_deposit: 'deposit.first',
  repeat_deposit: 'deposit.repeat',
  bonus_credited: 'bonus.credited',
  wager_edited: 'bonus.wager_updated',
  account_moderated: 'account.restriction_changed',
  withdrawal_restricted: 'account.withdrawal_changed',
  upgrade_complete: 'game.completed',
  inventory_sell: 'inventory.sold',
};

function conversionAttribution(fields = {}) {
  const attribution = Object.fromEntries(Object.entries(fields).filter(([field]) =>
    /^(utm_(source|medium|campaign|content|term)|subid|gclid|fbclid|ttclid|sub[1-9]\d?|sub_[a-z][a-z0-9_]{0,27})$/.test(field)));
  if (fields.click_id) attribution.external_click_id = fields.click_id;
  return attribution;
}

function controlCenter() {
  const url = configuredUrl('CONTROL_CENTER_EVENTS_URL');
  if (!url) return null;
  const key = process.env.CONTROL_CENTER_INGEST_KEY;
  const projectId = process.env.CONTROL_CENTER_PROJECT_ID;
  const environment = process.env.CONTROL_CENTER_ENVIRONMENT || 'sandbox';
  if (!/^cc_[A-Za-z0-9_-]{43}$/.test(key ?? '') || !/^[a-z0-9][a-z0-9-]{1,47}$/.test(projectId ?? '')
      || !['sandbox', 'production'].includes(environment)) {
    throw new Error('Configure the Control Center project, environment and ingestion key.');
  }
  return { name: 'control_center', brand: process.env.APP_BRAND || 'skinup', async send(row) {
    const payload = row.payload;
    const type = controlEventTypes[row.name];
    if (!type) return `Неподдерживаемое событие: ${row.name}`;
    const tracked = payload.tracking;
    const fields = tracked?.attribution && Object.keys(tracked.attribution).length ? tracked.attribution : payload.attribution;
    const attribution = conversionAttribution(fields);
    const body = { event_id: row.id, event_type: type, schema_version: 1, project_id: projectId, environment, occurred_at: row.created_at,
      user_id: row.user_id ?? undefined, transaction_id: payload.deposit_id, amount_minor: payload.amount_minor, currency: payload.currency, attribution,
      click_id: payload.click_id ?? tracked?.click_id,
      touch_id: payload.touch_id,
      first_touch: tracked?.first_click_id && { click_id: payload.click_id ?? tracked.first_click_id, attribution: conversionAttribution(tracked.first_attribution) },
      data: { country: payload.country, method: payload.payment_method, method_id: payload.payment_method_id,
        landed_at: payload.landed_at, landing_path: payload.landing_path,
        coins: payload.coins, round_id: payload.round_id, wager_id: payload.wager_id, multiplier_hundredths: payload.multiplier_hundredths,
        enabled: payload.enabled, won: payload.won, source_price: payload.source_price, stake_kind: payload.stake_kind } };
    const response = await fetch(url, { method: 'POST', body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` } });
    await response.body?.cancel();
    return response.ok ? null : `HTTP ${response.status}`;
  } };
}

export function loadDestinations() {
  const sandbox = process.env.SEND_SANDBOX_EVENTS === '1' ? [signedWebhook('ads'), signedWebhook('analytics'), keitaro()] : [];
  return [...sandbox, controlCenter()].filter(Boolean);
}
