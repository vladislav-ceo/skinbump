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
    const body = JSON.stringify({ id: row.id, brand: row.brand_id, name: row.name,
      occurredAt: row.created_at, sandbox: true, properties: row.payload });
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

export function loadDestinations() {
  if (process.env.SEND_SANDBOX_EVENTS !== '1') return [];
  return [signedWebhook('ads'), signedWebhook('analytics'), keitaro()].filter(Boolean);
}
