import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import pg from 'pg';
import { connectionConfig } from './connection.mjs';

assert(!process.env.DATABASE_URL && !process.env.CONTROL_DATABASE_URL, 'Verification uses only private test databases.');
const config = connectionConfig();
const id = randomBytes(7).toString('hex');
const productName = `verify_product_${id}`;
const centerName = `verify_center_${id}`;
const url = database => `postgresql://upgrader@localhost:${config.port}/${database}?host=${encodeURIComponent(config.host)}`;
const root = process.cwd();
const controlFolder = resolve('control-center');
const next = resolve('node_modules/next/dist/bin/next');
const center = 'http://127.0.0.1:3210';
const offer = 'http://127.0.0.1:3211';
const admin = 'http://127.0.0.1:3212';
const adminCode = randomBytes(24).toString('hex');
const centerCode = randomBytes(24).toString('hex');
const operationsToken = randomBytes(32).toString('base64url');
const key = () => 'cc_' + randomBytes(32).toString('base64url');
const ingestKey = key(), reportKey = key(), otherKey = key(), otherReports = key(), productionKey = key(), configKey = key();
const productEnv = { ...process.env, DATABASE_URL: url(productName), APP_BRAND: 'skinup', DEMO_ENABLED: '1', DEMO_ADMIN_KEY: adminCode,
  CONTROL_OPERATIONS_TOKEN: operationsToken, NEXT_TELEMETRY_DISABLED: '1' };
const centerEnv = { ...process.env, CONTROL_DATABASE_URL: url(centerName), CONTROL_ORIGIN: center, CONTROL_ADMIN_CODE: centerCode,
  CONTROL_PRODUCT_CONNECTORS: JSON.stringify({ skinbump: { origin: offer, token: operationsToken } }), NEXT_TELEMETRY_DISABLED: '1' };
const registry = new pg.Client({ ...config, database: 'postgres' });
const created = [];
const servers = [];
let product, data, receiver;

async function run(args, env, cwd = root) {
  const child = spawn(process.execPath, args, { env, cwd, stdio: 'inherit' });
  assert.equal((await once(child, 'exit'))[0], 0, args.join(' '));
}

async function start(origin, cwd, env, probe) {
  const child = spawn(process.execPath, [next, 'start', '--hostname', '127.0.0.1', '--port', new URL(origin).port], { cwd, env, stdio: 'inherit' });
  servers.push(child);
  for (let i = 0; i < 80; i++) {
    if (await fetch(origin + probe).then(result => result.ok).catch(() => false)) return child;
    if (child.exitCode !== null) break;
    await setTimeout(125);
  }
  throw new Error(`Service did not start: ${origin}`);
}

async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM');
  await once(child, 'exit');
}

async function request(address, route, { body, token, cookie, expect = 200 } = {}) {
  const response = await fetch(address + route, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', Origin: address, ...(token && { Authorization: `Bearer ${token}` }), ...(cookie && { Cookie: cookie }) },
    ...(body && { body: JSON.stringify(body) }),
  });
  const content = await response.json();
  assert.equal(response.status, expect, `${route} ${JSON.stringify(content)}`);
  const cookies = response.headers.getSetCookie().map(value => value.split(';')[0]);
  return { content, cookie: cookies[0], cookies };
}

try {
  await registry.connect();
  for (const name of [productName, centerName]) {
    await registry.query(`CREATE DATABASE "${name}"`);
    created.push(name);
  }
  await run(['scripts/migrate.mjs'], productEnv);
  await run(['scripts/migrate.mjs'], centerEnv, controlFolder);
  await run(['scripts/migrate.mjs'], centerEnv, controlFolder);
  product = new pg.Client(url(productName));
  data = new pg.Client(url(centerName));
  await Promise.all([product.connect(), data.connect()]);
  for (const [project, credential, scope, environment] of [
    ['skinbump', ingestKey, 'ingest', 'sandbox'], ['skinbump', reportKey, 'report', 'sandbox'],
    ['sandbox-lab', otherKey, 'ingest', 'sandbox'], ['sandbox-lab', otherReports, 'report', 'sandbox'],
    ['sandbox-lab', productionKey, 'ingest', 'production'],
    ['skinbump', configKey, 'config', 'sandbox'],
  ]) {
    await data.query(`INSERT INTO project_credentials (project_id, environment, name, scope, digest)
      VALUES ($1, $2, 'Verification', $3, $4)`, [project, environment, scope, createHash('sha256').update(credential).digest('hex')]);
  }
  const offerService = await start(offer, root, { ...productEnv, APP_ORIGIN: offer, APP_SURFACE: 'offer' }, '/api/state');
  await start(admin, root, { ...productEnv, APP_ORIGIN: admin, APP_SURFACE: 'admin', OFFER_ORIGIN: offer }, '/api/state?scope=admin');

  const player = (await request(offer, '/api/login', { body: { role: 'player', attribution: { utm_source: 'test-source', click_id: 'external-test' } } })).cookie;
  const operator = (await request(admin, '/api/login?scope=admin', { body: { role: 'admin', code: adminCode } })).cookie;
  const { content: payment } = await request(offer, '/api/action', { cookie: player,
    body: { type: 'deposit', country: 'AM', method: 'mir', amount: 500, key: crypto.randomUUID() } });
  await request(admin, '/api/action?scope=admin', { cookie: operator,
    body: { type: 'review_deposit', depositId: payment.depositId, decision: 'approve', key: crypto.randomUUID() } });

  const workerEnv = { ...productEnv, SEND_SANDBOX_EVENTS: '0', CONTROL_CENTER_EVENTS_URL: `${center}/api/v1/events`, CONTROL_CENTER_PROJECT_ID: 'skinbump',
    CONTROL_CENTER_ENVIRONMENT: 'sandbox', CONTROL_CENTER_INGEST_KEY: ingestKey };
  await run(['scripts/worker.mjs', '--once'], workerEnv);
  const queue = () => product.query(`SELECT status, count(*)::int AS total FROM event_deliveries
    WHERE destination = 'control_center' GROUP BY status ORDER BY status`).then(result => result.rows);
  assert.deepEqual(await queue(), [{ status: 'retry', total: 4 }]);
  const deliveryRequests = [];
  let acceptS2S = false;
  const signingSecret = randomBytes(24).toString('hex');
  receiver = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    deliveryRequests.push({ url, body, key: request.headers['idempotency-key'], signature: request.headers['x-event-signature'] });
    response.writeHead(url.pathname === '/s2s' && !acceptS2S ? 400 : 200).end('OK');
  });
  receiver.listen(0, '127.0.0.1');
  await once(receiver, 'listening');
  const receiverUrl = `http://127.0.0.1:${receiver.address().port}`;
  centerEnv.CONTROL_POSTBACK_ALLOW_LOCAL = '1';
  centerEnv.CONTROL_POSTBACK_TARGETS = JSON.stringify({
    internal: { type: 'webhook', url: receiverUrl + '/webhook', secret: signingSecret },
    tracker: { type: 's2s', url: receiverUrl + '/s2s', statuses: { ftd: 'deposit' } },
  });
  const service = await start(center, controlFolder, centerEnv, '/');
  await product.query("UPDATE event_deliveries SET available_at = now() WHERE destination = 'control_center'");
  await run(['scripts/worker.mjs', '--once'], workerEnv);
  assert.deepEqual(await queue(), [{ status: 'sent', total: 4 }]);

  const { content: report } = await request(center, '/api/v1/reports', { token: reportKey });
  const { rows: [sourcePayment] } = await product.query('SELECT amount_minor::text, currency, coins FROM deposits WHERE id = $1', [payment.depositId]);
  assert.deepEqual(report.totals, { payments: '1', first_deposits: '1', registrations: '1', refunds: '0', rounds: '0' });
  assert.deepEqual(report.money, [{ deposits_minor: sourcePayment.amount_minor, refunds_minor: '0', net_minor: sourcePayment.amount_minor, currency: sourcePayment.currency }]);
  assert.equal(report.sources[0].key, 'test-source');
  assert.equal((await request(offer, '/api/state', { cookie: player })).content.player.balance, sourcePayment.coins);
  await request(admin, '/api/action?scope=admin', { cookie: operator,
    body: { type: 'refund', depositId: payment.depositId, reason: 'Verifying archive format', key: crypto.randomUUID() } });
  await product.query(`UPDATE analytics_events SET payload = payload - 'amount_minor' - 'currency' - 'country'
    WHERE name = 'deposit_refunded' AND payload->>'deposit_id' = $1`, [payment.depositId]);
  await run(['scripts/worker.mjs', '--once'], workerEnv);
  assert.deepEqual(await queue(), [{ status: 'sent', total: 5 }]);
  const afterRefund = (await request(center, '/api/v1/reports', { token: reportKey })).content;
  assert.equal(afterRefund.totals.first_deposits, '1');
  assert.deepEqual(afterRefund.money, [{ deposits_minor: sourcePayment.amount_minor, refunds_minor: sourcePayment.amount_minor,
    net_minor: '0', currency: sourcePayment.currency }]);
  await request(center, '/api/v1/reports?project=sandbox-lab', { token: reportKey, expect: 403 });
  await request(center, '/api/v1/reports?environment=production', { token: reportKey, expect: 403 });
  await request(center, '/api/v1/reports', { token: ingestKey, expect: 403 });
  await request(center, '/api/v1/reports', { expect: 401 });

  const event = { event_id: 'lab-payment', project_id: 'sandbox-lab', environment: 'sandbox', event_type: 'payment.completed', schema_version: 1,
    occurred_at: new Date().toISOString(), transaction_id: 'lab-transaction', user_id: 'lab-player', amount_minor: 1200, currency: 'USD' };
  await request(center, '/api/v1/events', { body: event, token: ingestKey, expect: 403 });
  await request(center, '/api/v1/events', { body: event, token: reportKey, expect: 403 });
  await request(center, '/api/v1/events', { body: event, token: productionKey, expect: 403 });
  await request(center, '/api/v1/events', { body: event, token: otherKey, expect: 201 });
  assert((await request(center, '/api/v1/events', { body: event, token: otherKey })).content.duplicate);
  assert((await request(center, '/api/v1/events', { body: { ...event, event_id: 'lab-retry' }, token: otherKey })).content.duplicate);
  await request(center, '/api/v1/events', { body: { ...event, amount_minor: 1201 }, token: otherKey, expect: 409 });
  const ftd = { ...event, event_id: 'lab-ftd', event_type: 'deposit.first' };
  await request(center, '/api/v1/events', { body: ftd, token: otherKey, expect: 201 });
  assert((await request(center, '/api/v1/events', { body: { ...ftd, event_id: 'lab-ftd-retry' }, token: otherKey })).content.duplicate);
  await request(center, '/api/v1/events', { body: { ...ftd, event_id: 'lab-ftd-conflict', transaction_id: 'second-payment' }, token: otherKey, expect: 409 });
  await request(center, '/api/v1/events', { body: { ...event, environment: 'production' }, token: productionKey, expect: 201 });
  assert.equal((await request(center, '/api/v1/reports', { token: otherReports })).content.totals.payments, '1');
  assert.equal((await request(center, '/api/v1/reports', { token: reportKey })).content.totals.payments, '1');

  const session = (await request(center, '/api/session', { body: { code: centerCode } })).cookie;
  const native = await fetch(center + '/api/session', { method: 'POST', redirect: 'manual', headers: { Origin: center },
    body: new URLSearchParams({ code: centerCode, return_to: '/statistics' }) });
  assert.equal(native.status, 303);
  assert.equal(native.headers.get('location'), center + '/statistics');
  assert(native.headers.getSetCookie()[0]?.startsWith('project_control_session='));
  const page = await fetch(center + '/statistics', { headers: { Cookie: session } });
  assert.equal(page.status, 200);
  const html = await page.text();
  assert(html.includes('Sandbox Lab') && html.includes('SkinBump') && html.includes('Итого'));
  await request(center, '/api/staff/projects', { cookie: session, body: { id: 'future-project', name: 'Future project', game: 'Test',
    offer_url: null, operations_url: null }, expect: 201 });
  const credential = (await request(center, '/api/staff/keys', { cookie: session, body: { project_id: 'future-project', scope: 'report',
    environment: 'sandbox', name: 'Future reports' }, expect: 201 })).content;
  assert.equal((await request(center, '/api/v1/projects', { token: credential.secret })).content.project.id, 'future-project');
  await request(center, '/api/staff/keys/revoke', { cookie: session, body: { id: credential.id } });
  await request(center, '/api/v1/projects', { token: credential.secret, expect: 401 });

  const operations = '/api/staff/projects/skinbump/ops';
  await request(offer, '/api/control/v1/admin', { expect: 401 });
  await request(center, operations, { expect: 401 });
  assert.equal((await fetch(offer + '/admin/users')).status, 404);
  const workspace = await fetch(center + '/projects/skinbump/workspace/users', { headers: { Cookie: session } });
  assert.equal(workspace.status, 200);
  assert((await workspace.text()).includes('Операции проекта'));

  const viewer = (await request(center, '/api/staff/accounts', { cookie: session, expect: 201,
    body: { name: 'Viewer', project_id: 'skinbump', role: 'viewer' } })).content;
  const viewSession = (await request(center, '/api/session', { body: { code: viewer.secret } })).cookie;
  const operatorAccount = (await request(center, '/api/staff/accounts', { cookie: session, expect: 201,
    body: { name: 'Operator', project_id: 'skinbump', role: 'operator' } })).content;
  const opsSession = (await request(center, '/api/session', { body: { code: operatorAccount.secret } })).cookie;
  assert.equal((await request(center, operations, { cookie: viewSession })).content.users.length, 1);
  await request(center, '/api/staff/projects/sandbox-lab/ops', { cookie: viewSession, expect: 403 });
  await request(center, '/api/staff/payment-methods', { cookie: opsSession, body: { id: 'unauthorized', name: 'Blocked', kind: 'mir' }, expect: 403 });

  await request(center, '/api/staff/payment-methods', { cookie: session, expect: 201,
    body: { id: 'testing-sbp', name: 'Тестовый способ проекта', kind: 'sbp' } });
  const publish = (method_id, enabled) => request(center, '/api/staff/payment-assignments', { cookie: session,
    body: { project_id: 'skinbump', environment: 'sandbox', method_id, enabled, priority: 0 } });
  await publish('testing-sbp', true);
  await publish('mir', false);
  await request(center, '/api/v1/payment-methods?project=sandbox-lab', { token: configKey, expect: 403 });
  await request(center, '/api/v1/payment-methods', { token: ingestKey, expect: 403 });
  await stop(offerService);
  await start(offer, root, { ...productEnv, APP_ORIGIN: offer, APP_SURFACE: 'offer',
    CONTROL_CONFIG_URL: center + '/api/v1/payment-methods', CONTROL_CONFIG_KEY: configKey,
    CONTROL_CENTER_PROJECT_ID: 'skinbump', CONTROL_CENTER_ENVIRONMENT: 'sandbox' }, '/api/state');
  const options = (await request(offer, '/api/payment-methods')).content;
  assert(options.managed && options.methods.some(method => method.id === 'testing-sbp') && !options.methods.some(method => method.id === 'mir'));
  await request(offer, '/api/action', { cookie: player, expect: 409,
    body: { type: 'deposit', country: 'AM', method: 'mir', amount: 100, key: crypto.randomUUID() } });
  await request(offer, '/api/action', { cookie: player, expect: 409,
    body: { type: 'deposit', country: 'AM', method: 'mir', methodId: 'testing-sbp', amount: 100, key: crypto.randomUUID() } });
  const managed = (await request(offer, '/api/action', { cookie: player,
    body: { type: 'deposit', country: 'AM', method: 'sbp', methodId: 'testing-sbp', amount: 100, key: crypto.randomUUID() } })).content;
  const approval = { type: 'review_deposit', depositId: managed.depositId, decision: 'approve', key: crypto.randomUUID() };
  await request(center, operations, { cookie: viewSession, body: approval, expect: 403 });
  await request(center, operations, { cookie: opsSession, body: approval });
  await request(center, operations, { cookie: opsSession, body: approval });
  const account = (await request(offer, '/api/state', { cookie: player })).content;
  assert.equal(account.player.deposits[0].method_name, 'Тестовый способ проекта');
  const bonus = (await request(center, operations, { cookie: opsSession, body: { type: 'bonus', userId: account.me.id,
    coins: 10, reason: 'Integrated bonus', multiplier: 200, key: crypto.randomUUID() } })).content;
  await request(center, operations, { cookie: opsSession, body: { type: 'edit_wager', userId: account.me.id, wagerId: bonus.wagerId,
    multiplier: 100, reason: 'Integrated wager', key: crypto.randomUUID() } });
  await request(center, operations, { cookie: opsSession, body: { type: 'notification_broadcast', title: 'Проверка рассылки', detail: 'Единая панель', key: crypto.randomUUID() } });
  assert((await request(offer, '/api/notifications', { cookie: player })).content.entries.some(entry => entry.title === 'Проверка рассылки'));
  await request(center, operations + '/players/' + account.me.id, { cookie: opsSession });
  const log = await data.query("SELECT count(*)::int AS total FROM control_audit WHERE action_key=$1 AND actor_id=$2", [approval.key, operatorAccount.id]);
  assert.equal(log.rows[0].total, 1);
  await run(['scripts/worker.mjs', '--once'], workerEnv);
  assert((await data.query("SELECT event_type FROM project_events WHERE project_id='skinbump' AND event_type='deposit.repeat'")).rowCount);
  assert((await data.query("SELECT event_type FROM project_events WHERE project_id='skinbump' AND event_type='bonus.credited'")).rowCount);

  const settings = { project_id: 'skinbump', environment: 'sandbox', code: 'ftd' };
  const rule = await request(center, '/api/staff/conversion-rules', { cookie: session,
    body: { ...settings, attribution_model: 'first_touch', enabled: true } });
  assert.equal(rule.content.version, 2);
  await request(center, '/api/staff/postbacks', { cookie: session, expect: 400,
    body: { ...settings, environment: 'production', target: 'internal', name: 'Wrong environment', source: '', include_amount: false } });
  for (const [target, include_amount] of [['internal', true], ['tracker', false]]) {
    await request(center, '/api/staff/postbacks', { cookie: session, expect: 201,
      body: { ...settings, target, name: `FTD ${target}`, source: 'p1-first', include_amount } });
  }
  const touch = (source, external, cookie, navigationId = crypto.randomUUID()) => request(offer, '/api/traffic', { cookie,
    body: { navigationId, path: '/deposit', attribution: { utm_source: source, utm_campaign: 'december', subid: external } } });
  const firstNavigation = crypto.randomUUID();
  const firstTouch = await touch('p1-first', 'partner-1', undefined, firstNavigation);
  assert.equal(firstTouch.content.clickId, firstTouch.content.touchId);
  assert.deepEqual((await touch('p1-first', 'partner-1', firstTouch.cookie, firstNavigation)).content, firstTouch.content);
  const secondTouch = await touch('p1-second', 'partner-2', firstTouch.cookie);
  assert.equal(secondTouch.content.clickId, firstTouch.content.clickId);
  assert.notEqual(secondTouch.content.touchId, firstTouch.content.touchId);
  const followedLogin = await request(offer, '/api/login', { cookie: firstTouch.cookie,
    body: { role: 'player', attribution: { utm_source: 'p1-first', subid: 'partner-1' } } });
  const followed = followedLogin.cookie;
  const pending = (await request(offer, '/api/action', { cookie: followed,
    body: { type: 'deposit', country: 'PL', method: 'sbp', amount: 75, key: crypto.randomUUID() } })).content;
  const laterTouch = await touch('p1-later', 'partner-3', [followed, firstTouch.cookie].join('; '));
  assert.equal(laterTouch.content.clickId, firstTouch.content.clickId);
  assert.notEqual(laterTouch.content.touchId, secondTouch.content.touchId);
  await request(center, operations, { cookie: opsSession, body: { type: 'review_deposit', depositId: pending.depositId,
    decision: 'approve', key: crypto.randomUUID() } });
  for (let batch = 0; batch < 5; batch++) {
    await run(['scripts/worker.mjs', '--once'], workerEnv);
    if ((await queue()).every(row => row.status === 'sent')) break;
  }
  assert((await queue()).every(row => row.status === 'sent'));
  const { content: conversionLog } = await request(center, '/api/v1/conversions?code=ftd&source=p1-first', { token: reportKey });
  assert.equal(conversionLog.entries.length, 1);
  const [attributed] = conversionLog.entries;
  assert.equal(attributed.click_id, firstTouch.content.clickId);
  assert.equal(attributed.external_click_id, 'partner-1');
  assert.equal(attributed.rule_version, 2);
  const { rows: [paymentEvent] } = await data.query("SELECT click_id, attribution FROM project_events WHERE transaction_id=$1 AND event_type='deposit.first'",
    [pending.depositId]);
  assert.equal(paymentEvent.click_id, firstTouch.content.clickId);
  assert.equal(paymentEvent.attribution.utm_source, 'p1-second');
  const { rows: touches } = await data.query("SELECT click_id, user_id FROM project_clicks WHERE project_id='skinbump' ORDER BY landed_at, click_id");
  assert.equal(touches.length, 3);
  assert(touches.every(row => row.user_id && row.user_id === touches[0].user_id));
  assert.equal((await request(center, '/api/v1/conversions?code=ftd&source=p1-first', { token: otherReports })).content.entries.length, 0);
  const stableId = firstTouch.content.clickId;
  const { content: playerConversions } = await request(center, `/api/v1/conversions?click_id=${stableId}`, { token: reportKey });
  assert.deepEqual(playerConversions.entries.map(entry => entry.code).sort(), ['ftd', 'reg']);
  assert(playerConversions.entries.every(entry => entry.click_id === stableId && entry.id !== entry.event_id && entry.id !== entry.transaction_id));
  assert.equal((await request(center, `/api/v1/conversions?click_id=${stableId}`, { token: otherReports })).content.entries.length, 0);
  const eventReport = await fetch(center + `/events?project=skinbump&event=deposit.first&click_id=${stableId}`, { headers: { Cookie: session } });
  assert.equal(eventReport.status, 200);
  const eventHtml = await eventReport.text();
  assert.match(eventHtml, /Операция \(Conversion ID\)/);
  assert(eventHtml.includes(attributed.id));
  assert(!eventHtml.includes(pending.depositId));

  await run(['scripts/worker.mjs', '--once'], centerEnv, controlFolder);
  const [hook] = deliveryRequests.filter(entry => entry.url.pathname === '/webhook');
  const [out] = deliveryRequests.filter(entry => entry.url.pathname === '/s2s');
  assert.equal(deliveryRequests.length, 2);
  assert.equal(hook.signature, 'sha256=' + createHmac('sha256', signingSecret).update(hook.body).digest('hex'));
  const body = JSON.parse(hook.body);
  assert.equal(body.external_click_id, 'partner-1');
  assert.equal(body.amount_minor, attributed.amount_minor);
  assert.equal(body.user_id, undefined);
  assert.equal(out.url.searchParams.get('subid'), 'partner-1');
  assert.equal(out.url.searchParams.get('tid'), attributed.id);

  const freshBrowser = await touch('new-browser', 'partner-4', undefined);
  assert.notEqual(freshBrowser.content.clickId, stableId);
  const rememberedPlayer = followedLogin.cookies.find(value => value.startsWith('skinbump_demo_player='));
  assert(rememberedPlayer);
  const returning = await request(offer, '/api/login', { cookie: [freshBrowser.cookie, rememberedPlayer].join('; '),
    body: { role: 'player' } });
  const returningTouch = await touch('new-browser', 'partner-4', [freshBrowser.cookie, returning.cookie].join('; '));
  assert.equal(returningTouch.content.clickId, stableId);
  const { rows: [newBrowserPlayer] } = await product.query(`SELECT u.click_id, a.payload->>'click_id' AS logged_in_click_id
    FROM users u JOIN analytics_events a ON (a.brand_id, a.user_id) = (u.brand_id, u.id)
    WHERE u.id = $1 AND a.name = 'logged_in' ORDER BY a.created_at DESC LIMIT 1`, [touches[0].user_id]);
  assert.deepEqual(newBrowserPlayer, { click_id: stableId, logged_in_click_id: stableId });
  assert(!out.url.searchParams.has('amount_minor'));
  assert.equal((await data.query("SELECT status FROM postback_deliveries WHERE id=$1", [hook.key])).rows[0].status, 'sent');
  assert.equal((await data.query("SELECT status FROM postback_deliveries WHERE id=$1", [out.key])).rows[0].status, 'failed');
  acceptS2S = true;
  await request(center, '/api/staff/postbacks/retry', { cookie: session, body: { id: out.key } });
  await run(['scripts/worker.mjs', '--once'], centerEnv, controlFolder);
  assert.equal(deliveryRequests.length, 3);
  assert.equal(deliveryRequests.at(-1).key, out.key);
  assert.deepEqual((await data.query("SELECT http_status FROM postback_attempts WHERE delivery_id=$1 ORDER BY sequence", [out.key])).rows,
    [{ http_status: 400 }, { http_status: 200 }]);

  const financeKey = (await request(center, '/api/staff/keys', { cookie: session, expect: 201,
    body: { project_id: 'skinbump', environment: 'sandbox', scope: 'finance', name: 'Finance verification' } })).content.secret;
  await request(center, '/api/v1/finance/spend', { token: reportKey, expect: 403 });
  await request(center, '/api/v1/finance/deposits?project=sandbox-lab', { token: financeKey, expect: 403 });
  await request(center, '/api/v1/finance/deposits?environment=production', { token: financeKey, expect: 403 });
  const today = new Date().toISOString().slice(0, 10);
  const financeScope = { project_id: 'skinbump', environment: 'sandbox' };
  const expense = { reference: 'daily-spend-1', spent_on: today, category: 'traffic', source: 'p1-first', campaign: 'december',
    currency: 'USD', amount_minor: '1500', note: 'Запись проверки' };
  const expensePath = '/api/staff/finance/expenses';
  await request(center, expensePath, { cookie: viewSession, expect: 403, body: { ...financeScope, entries: [expense] } });
  await request(center, expensePath, { cookie: opsSession, expect: 403, body: { ...financeScope, project_id: 'sandbox-lab', entries: [expense] } });
  const duplicateImports = await Promise.all([session, opsSession].map(cookie => request(center, expensePath,
    { cookie, expect: 201, body: { ...financeScope, entries: [expense] } })));
  assert.deepEqual(duplicateImports.map(result => result.content.created).sort(), [0, 1]);
  await request(center, expensePath, { cookie: opsSession, expect: 409, body: { ...financeScope, entries: [
    { ...expense, reference: 'rollback-test' }, { ...expense, amount_minor: '1501' },
  ] } });
  const { content: expenses } = await request(center, '/api/v1/finance/spend?currency=USD', { token: financeKey });
  assert.equal(expenses.entries.length, 1);
  assert.equal(expenses.totals[0].net_minor, '1500');
  const importPath = '/api/staff/finance/import';
  const header = 'reference;spent_on;category;source;campaign;currency;amount_minor;note';
  const csv = `${header}\nverification-fee;${today};payment_fee;"test;lane";;AMD;100;Комиссия`;
  await request(center, importPath, { cookie: opsSession, expect: 400, body: { ...financeScope, csv: csv.replace(';100;', ';1.00;') } });
  await request(center, importPath, { cookie: opsSession, expect: 201, body: { ...financeScope, csv } });
  const { content: fees } = await request(center, '/api/v1/finance/spend?currency=AMD', { token: financeKey });
  assert.equal(fees.entries[0].source, 'test;lane');
  assert.equal(fees.totals[0].fees_minor, '100');
  const reverse = { ...financeScope, id: expenses.entries[0].id, spent_on: today, reason: 'Перепутан источник' };
  await request(center, '/api/staff/finance/reverse', { cookie: opsSession, body: reverse });
  assert((await request(center, '/api/staff/finance/reverse', { cookie: opsSession, body: reverse })).content.duplicate);
  const { content: corrected } = await request(center, '/api/v1/finance/spend?currency=USD', { token: financeKey });
  assert.equal(corrected.totals[0].net_minor, '0');
  assert.deepEqual(corrected.entries.map(row => row.amount_minor).sort(), ['-1500', '1500']);
  const exportResponse = await fetch(center + '/api/v1/finance/spend?format=csv', { headers: { Authorization: `Bearer ${financeKey}` } });
  assert.match(exportResponse.headers.get('content-type'), /^text\/csv/);
  assert.match(await exportResponse.text(), /"skinbump","AMD","0","100","0","100"/);

  const reconcilePath = `/api/staff/finance/reconcile?project=skinbump&from=${today}&to=${today}`;
  const { content: checked } = await request(center, reconcilePath, { cookie: viewSession });
  assert.deepEqual(checked.summary, { match: 4, missing_center: 0, missing_product: 0, missing_ledger: 0, mismatch: 0 });
  assert.equal(checked.byCurrency.length, 2);
  const { content: depositsFinance } = await request(center, '/api/v1/finance/deposits?currency=AMD', { token: financeKey });
  assert.equal(depositsFinance.entries.length, 3);
  const { rows: [realMovement] } = await data.query(`UPDATE project_events SET amount_minor = amount_minor + 1
    WHERE project_id='skinbump' AND event_type='payment.completed' AND transaction_id=$1 RETURNING transaction_id`, [managed.depositId]);
  await data.query(`UPDATE project_events SET amount_minor = amount_minor - 1
    WHERE project_id='skinbump' AND event_type='payment.completed' AND transaction_id=$1`, [payment.depositId]);
  const rogue = { ...event, project_id: 'skinbump', event_id: 'unmatched-reconciliation', transaction_id: 'unmatched-payment', occurred_at: new Date().toISOString() };
  await request(center, '/api/v1/events', { token: ingestKey, body: rogue, expect: 201 });
  const unsent = (await request(offer, '/api/action', { cookie: followed,
    body: { type: 'deposit', country: 'PL', method: 'sbp', amount: 10, key: crypto.randomUUID() } })).content;
  await request(center, operations, { cookie: opsSession, body: { type: 'review_deposit', depositId: unsent.depositId,
    decision: 'approve', key: crypto.randomUUID() } });
  const { content: differences } = await request(center, reconcilePath, { cookie: session });
  assert.equal(differences.summary.mismatch, 2);
  assert.equal(differences.summary.missing_product, 1);
  assert.equal(differences.summary.missing_center, 1);
  assert(differences.differences.some(row => row.product?.payment_id === realMovement.transaction_id && row.fields.includes('amount_minor')));
  assert(differences.differences.some(row => row.status === 'missing_center' && row.product.payment_id === unsent.depositId && row.product.delivery === 'pending'));
  const amd = differences.byCurrency.find(row => row.currency === 'AMD');
  assert.equal(amd.product_deposited, amd.center_deposited);
  const diffExport = await fetch(center + reconcilePath + '&format=csv', { headers: { Cookie: session } });
  assert.match(await diffExport.text(), /missing_product/);

  const labFinance = (await request(center, '/api/staff/keys', { cookie: session, expect: 201,
    body: { project_id: 'sandbox-lab', environment: 'sandbox', scope: 'finance', name: 'Cohort verification' } })).content.secret;
  const daysAgo = days => new Date(Date.now() - days * 86_400_000).toISOString();
  const cohortEvent = (id, type, payment_id, age, money, currency = 'USD', user = 'mature-player') => request(center, '/api/v1/events', {
    token: otherKey, expect: 201, body: { ...event, event_id: id, event_type: type, transaction_id: payment_id, user_id: user,
      occurred_at: daysAgo(age), amount_minor: money, currency, attribution: { utm_source: 'cohort-test' } },
  });
  const initialCohortTime = daysAgo(32);
  const firstCohortFact = { ...event, transaction_id: 'cohort-first', user_id: 'mature-player', occurred_at: initialCohortTime,
    amount_minor: 1000, attribution: { utm_source: 'cohort-test' } };
  await request(center, '/api/v1/events', { token: otherKey, expect: 201, body: { ...firstCohortFact, event_id: 'cohort-payment' } });
  await request(center, '/api/v1/events', { token: otherKey, expect: 201, body: { ...firstCohortFact, event_id: 'cohort-ftd', event_type: 'deposit.first' } });
  await cohortEvent('cohort-eur-repeat', 'payment.completed', 'cohort-eur', 29, 500, 'EUR');
  await cohortEvent('cohort-usd-refund', 'payment.refunded', 'cohort-first', 28, 900);
  await cohortEvent('cohort-usd-repeat', 'payment.completed', 'cohort-usd', 22, 2000);
  await cohortEvent('cohort-not-complete', 'deposit.first', 'fresh-first', 2, 700, 'USD', 'fresh-player');
  const { content: cohorts } = await request(center, `/api/v1/finance/cohorts?source=cohort-test&from=${daysAgo(40).slice(0, 10)}&to=${today}`,
    { token: labFinance });
  assert.equal(cohorts.entries.length, 2);
  assert.equal(cohorts.entries[0].observed_7, '0');
  assert.equal(cohorts.entries[0].net_7_minor, null);
  const [, mature] = cohorts.entries;
  assert.equal(mature.currency, 'USD');
  assert.equal(mature.observed_7, '1');
  assert.equal(mature.observed_30, '1');
  assert.equal(mature.repeats_7, '1');
  assert.equal(mature.repeats_30, '1');
  assert.equal(mature.net_7_minor, '100');
  assert.equal(mature.net_30_minor, '2100');

  const partnerRoute = '/api/staff/partners';
  const offerRoute = '/api/staff/offers';
  const assignmentRoute = '/api/staff/partner-offers';
  const partnership = { name: 'Example Partnership', status: 'active', projects: ['skinbump', 'sandbox-lab'] };
  const { id: partnerId } = (await request(center, partnerRoute, { cookie: session, expect: 201, body: partnership })).content;
  const { id: otherPartnerId } = (await request(center, partnerRoute, { cookie: session, expect: 201,
    body: { name: 'Lab Partnership', status: 'active', projects: ['sandbox-lab'] } })).content;
  await request(center, partnerRoute, { cookie: viewSession, expect: 403, body: partnership });

  const terms = { model: 'CPA', currency: 'EUR', rates: { ftd: '1250', rd: '400' }, countries: ['am', 'KZ', 'AM'], note: 'May test' };
  const offerDraft = { project_id: 'skinbump', environment: 'sandbox', name: 'SkinBump Referral', status: 'active', terms };
  await request(center, offerRoute, { cookie: opsSession, expect: 403, body: offerDraft });
  await request(center, offerRoute, { cookie: session, expect: 400, body: { ...offerDraft, terms: { ...terms, rates: {} } } });
  await request(center, offerRoute, { cookie: session, expect: 400, body: { ...offerDraft, terms: { ...terms, model: 'CPL' } } });
  const { id: offerId } = (await request(center, offerRoute, { cookie: session, expect: 201, body: offerDraft })).content;
  await request(center, offerRoute, { cookie: session, expect: 201, body: { ...offerDraft, name: 'Production Referral', environment: 'production' } });
  await request(center, offerRoute, { cookie: session, expect: 201, body: { ...offerDraft, name: 'Private Lab Referral', project_id: 'sandbox-lab' } });
  const assignment = { offer_id: offerId, partner_id: partnerId, enabled: true, terms: null };
  await request(center, assignmentRoute, { cookie: session, expect: 409, body: { ...assignment, partner_id: otherPartnerId } });
  await request(center, assignmentRoute, { cookie: session, expect: 201, body: assignment });
  await request(center, assignmentRoute, { cookie: opsSession, expect: 403, body: assignment });
  await request(center, assignmentRoute, { cookie: session, expect: 409, body: assignment });
  const special = { model: 'RevShare', rate_bps: 1234, countries: ['AM'], note: 'Private rate' };
  await request(center, assignmentRoute, { cookie: session, body: { ...assignment, version: 1, terms: special } });
  await request(center, assignmentRoute, { cookie: session, expect: 409, body: { ...assignment, version: 1 } });
  const currentOffer = { ...offerDraft, record: { id: offerId, version: 1 }, terms: { ...terms, rates: { reg: '650' } } };
  await request(center, offerRoute, { cookie: session, body: currentOffer });
  await request(center, offerRoute, { cookie: session, expect: 409, body: currentOffer });
  const { rows: [savedTerms] } = await data.query(`SELECT o.terms AS baseline, po.terms AS individual
    FROM offers o JOIN partner_offers po ON po.offer_id = o.id WHERE o.id = $1 AND po.partner_id = $2`, [offerId, partnerId]);
  assert.deepEqual(savedTerms.baseline.countries, ['AM', 'KZ']);
  assert.deepEqual(savedTerms.baseline.rates, { reg: '650' });
  assert.deepEqual(savedTerms.individual, special);

  async function catalogPage(path, cookie) {
    const response = await fetch(center + path, { headers: { Cookie: cookie } });
    assert.equal(response.status, 200);
    return response.text();
  }
  const scopedOffers = await catalogPage(`/offers?offer=${offerId}`, viewSession);
  assert.match(scopedOffers, /SkinBump Referral/);
  assert.match(scopedOffers, /Example Partnership/);
  assert.doesNotMatch(scopedOffers, /Private Lab Referral|Production Referral|Назначить партнёра/);
  const scopedPartners = await catalogPage('/partners', viewSession);
  assert.match(scopedPartners, /Example Partnership/);
  assert.doesNotMatch(scopedPartners, /Lab Partnership|Sandbox Lab/);
  assert.match(await catalogPage('/offers?environment=production', viewSession), /Production Referral/);

  await request(center, partnerRoute, { cookie: session, body: { ...partnership, projects: ['sandbox-lab'], record: { id: partnerId, version: 1 } } });
  assert.doesNotMatch(await catalogPage('/partners', viewSession), /Example Partnership/);
  await request(center, assignmentRoute, { cookie: session, expect: 409, body: { ...assignment, version: 3 } });
  await request(center, partnerRoute, { cookie: session, body: { ...partnership, record: { id: partnerId, version: 2 } } });
  const { rows: [pausedAssignment] } = await data.query('SELECT enabled, terms FROM partner_offers WHERE offer_id = $1 AND partner_id = $2', [offerId, partnerId]);
  assert.deepEqual(pausedAssignment, { enabled: false, terms: special });
  const audit = await data.query(`SELECT 1 FROM control_audit WHERE project_id = 'skinbump'
    AND action = 'offer.partner_saved' AND details->>'offer_id' = $1`, [offerId]);
  assert.equal(audit.rowCount, 2);

  await request(center, '/api/staff/accounts/revoke', { cookie: session, body: { id: viewer.id } });
  await request(center, operations, { cookie: viewSession, expect: 401 });
  await stop(service);
  assert((await request(offer, '/api/payment-methods')).content.methods.some(method => method.id === 'testing-sbp'));
  console.log('Verified project operations, attribution, postbacks, finance, cohorts, and project-scoped partners and offers.');
} finally {
  await Promise.all(servers.map(stop));
  if (receiver) await new Promise(resolve => receiver.close(resolve));
  await Promise.all([product?.end(), data?.end()]);
  for (const name of created) await registry.query(`DROP DATABASE "${name}" WITH (FORCE)`);
  await registry.end();
}
