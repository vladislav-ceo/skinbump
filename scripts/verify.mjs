import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout } from 'node:timers/promises';
import pg from 'pg';
import { connectionConfig } from './connection.mjs';
import { previewCoinUpgrade, previewUpgrade } from '../src/lib/model.ts';

assert(!process.env.DATABASE_URL, 'Verification only uses the private project cluster.');
const config = connectionConfig();
const name = `verify_${randomBytes(9).toString('hex')}`;
const dbAdmin = new pg.Client({ ...config, database: 'postgres' });
const databaseUrl = `postgresql://upgrader@localhost:${config.port}/${name}?host=${encodeURIComponent(config.host)}`;
const secret = randomBytes(24).toString('hex');
const port = process.env.VERIFY_PORT || '3194';
const origin = `http://127.0.0.1:${port}`;
const adminPort = process.env.VERIFY_ADMIN_PORT || '3193';
const adminOrigin = `http://127.0.0.1:${adminPort}`;
const env = { ...process.env, DATABASE_URL: databaseUrl, APP_BRAND: 'skinup', APP_ORIGIN: origin,
  DEMO_ENABLED: '1', DEMO_ADMIN_KEY: secret, STEAM_LOGIN_ENABLED: '1', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', NEXT_TELEMETRY_DISABLED: '1' };
const servers = [];
let receiver, db, created = false;

async function command(args, commandEnv = env) {
  const child = spawn(process.execPath, args, { env: commandEnv, stdio: 'inherit' });
  const [exit] = await once(child, 'exit');
  assert.equal(exit, 0, args.join(' '));
}

const sessions = { player: '', admin: '' };
async function api(route, input, role = 'player', expected = 200) {
  const service = role === 'admin' ? adminOrigin : origin;
  const url = new URL(`/api/${route}`, service);
  if (role === 'admin') url.searchParams.set('scope', 'admin');
  const headers = { origin: service, cookie: sessions[role], 'content-type': 'application/json' };
  const response = await fetch(url, { headers, ...(input ? { method: 'POST', body: JSON.stringify(input) } : {}) });
  const body = await response.json();
  assert.equal(response.status, expected, `${role} ${route}: ${JSON.stringify(body)}`);
  const cookies = response.headers.getSetCookie();
  if (cookies.length) {
    const cookieJar = new Map(sessions[role].split('; ').filter(Boolean).map(cookie => cookie.split('=')));
    for (const cookie of cookies) {
      const [name, value] = cookie.split(';')[0].split('=');
      if (value) cookieJar.set(name, value); else cookieJar.delete(name);
    }
    sessions[role] = [...cookieJar].map(([name, value]) => `${name}=${value}`).join('; ');
  }
  return body;
}
const action = (data, role = 'player', status = 200, key = randomUUID()) => api('action', { ...data, key }, role, status);
const review = (depositId, decision = 'approve', status = 200, key = randomUUID()) => action({ type: 'review_deposit', depositId, decision }, 'admin', status, key);

try {
  await dbAdmin.connect();
  await dbAdmin.query(`CREATE DATABASE "${name}"`);
  created = true;
  await command(['scripts/migrate.mjs']);
  await command(['scripts/migrate.mjs']);
  db = new pg.Client(databaseUrl);
  await db.connect();

  for (const [surface, address] of [['offer', origin], ['admin', adminOrigin]]) {
    const server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', new URL(address).port], {
      env: { ...env, APP_SURFACE: surface, APP_ORIGIN: address, OFFER_ORIGIN: origin }, stdio: 'inherit',
    });
    servers.push(server);
    let ready = false;
    for (let attempt = 0; attempt < 80; attempt++) {
      if (server.exitCode !== null) break;
      if (await fetch(`${address}/api/state${surface === 'admin' ? '?scope=admin' : ''}`).then(response => response.ok).catch(() => false)) { ready = true; break; }
      await setTimeout(250);
    }
    assert(ready, `${surface} did not start`);
  }
  for (const path of ['/', '/inventory', '/deposit', '/withdraw', '/history', '/profile']) {
    assert.equal((await fetch(`${origin}${path}`)).status, 200, path);
  }
  for (const path of ['/', '/admin', '/admin/users', '/admin/payments', '/admin/games', '/admin/analytics', '/admin/notifications', '/admin/docs', '/admin/docs/api']) {
    assert.equal((await fetch(`${adminOrigin}${path}`)).status, 200, path);
  }
  for (const [address, path] of [[origin, '/admin'], [origin, '/admin/docs'], [origin, '/admin/docs/api'],
    [origin, '/api/state?scope=admin'], [adminOrigin, '/deposit'], [adminOrigin, '/api/state']]) {
    assert.equal((await fetch(`${address}${path}`)).status, 404, path);
  }
  const external = await fetch(`${origin}/api/auth/steam/start?returnTo=%2Finventory`, { redirect: 'manual' });
  const steam = new URL(external.headers.get('location'));
  assert.equal(steam.origin, 'https://steamcommunity.com');
  const callback = new URL(steam.searchParams.get('openid.return_to'));
  assert.equal(callback.origin, origin);
  const rememberedAttempt = external.headers.getSetCookie()[0].split(';')[0];
  callback.searchParams.set('openid.mode', 'cancel');
  const cancelled = await fetch(callback, { redirect: 'manual', headers: { cookie: rememberedAttempt } });
  assert.equal(cancelled.headers.get('location'), `${origin}/inventory?auth_notice=cancelled`);
  const repeated = await fetch(callback, { redirect: 'manual', headers: { cookie: rememberedAttempt } });
  assert.equal(repeated.headers.get('location'), `${origin}/?auth_notice=failed`);
  const google = await fetch(`${origin}/api/auth/google/start`, { redirect: 'manual' });
  assert.equal(google.headers.get('location'), `${origin}/?auth_notice=unavailable`);
  assert.equal((await fetch(`${origin}/about`)).status, 404);
  for (const path of ['/art/rust-catalog.png', '/art/skinbump-workshop.jpg', '/brand/skinbump-logo.png', '/brand/skinbump-coin.png', '/brand/favicon-64.png']) {
    const artwork = await fetch(`${origin}${path}`);
    assert.equal(artwork.status, 200, path);
    assert.equal(artwork.headers.get('content-type'), path.endsWith('.jpg') ? 'image/jpeg' : 'image/png');
    await artwork.body.cancel();
  }

  await api('admin', null, 'player', 404);
  await api('admin', null, 'admin', 403);
  await api('admin/notifications', null, 'admin', 403);
  await api('notifications', null, 'player', 401);
  await api('withdrawal?amount=1', null, 'player', 401);
  const csrf = await fetch(`${origin}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://unrelated.example' },
    body: JSON.stringify({ role: 'player' }) });
  assert.equal(csrf.status, 403);
  const fetchMetadata = { 'x-upgrader-request': '1' };
  for (const [site, status] of [['cross-site', 403], ['same-origin', 200]]) {
    const response = await fetch(`${origin}/api/logout`, { method: 'POST', headers: { ...fetchMetadata, 'sec-fetch-site': site } });
    assert.equal(response.status, status);
  }
  const attribution = { utm_source: 'demo-source', utm_campaign: 'demo-campaign', click_id: 'sandbox-click-1',
    subid: 'sandbox-keitaro-1', sub1: 'campaign-placement', sub_publisher: 'demo-publisher' };
  const { sub1, ...otherAttribution } = attribution;
  await api('login', { role: 'player', attribution: { ...otherAttribution, sub_id_1: sub1 } });
  const initial = await api('state');
  const loginInbox = await api('notifications');
  assert.equal(loginInbox.unread, 1);
  assert.equal(loginInbox.entries[0].title, 'Вход в аккаунт');
  assert.equal((await api('notifications', { id: loginInbox.entries[0].id })).unread, 0);
  assert.equal(initial.brand.label, 'SkinBump');
  assert.deepEqual(initial.recentRounds, []);
  assert.equal(initial.player.inventory.length, 3);
  assert.equal(initial.catalog.length, 36);
  assert.equal(new Set(initial.catalog.map(item => item.art_index)).size, 36);
  assert(initial.player.inventory.every(item => Number.isInteger(item.art_index)));
  await api('login', { role: 'admin', code: secret }, 'admin');
  assert.equal((await api('state')).me.id, initial.me.id);
  const cheapest = initial.catalog[0];
  const expensive = initial.catalog.at(-1);
  assert.equal(previewCoinUpgrade(cheapest, 30).chance, 750);
  assert.equal(previewCoinUpgrade(cheapest, 90).chance, 2250);
  assert.equal(previewCoinUpgrade(expensive, Math.ceil(expensive.price / 2)).chance, 600);
  assert(previewCoinUpgrade(expensive, 90).chance < previewCoinUpgrade(cheapest, 90).chance);
  assert.equal(previewCoinUpgrade(cheapest, cheapest.price), null);
  const unaffordable = { type: 'upgrade_coins', target: cheapest.id, stake: 30, quote: previewCoinUpgrade(cheapest, 30).token };
  await action(unaffordable, 'player', 409);
  assert.equal((await api('state')).player.rounds.length, 0);

  const deposit = { type: 'deposit', country: 'AM', amount: 500, method: 'mir' };
  const failedDeposit = await action({ ...deposit, method: 'crypto' });
  await review(failedDeposit.depositId, 'reject');
  const pendingDeposit = await action({ ...deposit, method: 'sbp' });
  await action({ ...deposit, outcome: 'succeeded' }, 'player', 400);
  await action({ ...deposit, cardNumber: 'sample' }, 'player', 400);
  await action({ ...deposit, method: 'invalid' }, 'player', 400);
  const depositKey = randomUUID();
  const credits = await Promise.all([action(deposit, 'player', 200, depositKey), action(deposit, 'player', 200, depositKey)]);
  assert.deepEqual(credits[0], credits[1]);
  assert.equal(credits[0].state, 'pending');
  const beforeReview = await api('state');
  const pendingInbox = await api('notifications');
  assert(pendingInbox.unreadEntries.some(entry => entry.tone === 'pending' && entry.href === '/deposit'));
  assert(!pendingInbox.entries.some(entry => entry.title === 'Баланс пополнен'));
  assert.equal(beforeReview.player.balance, 0);
  assert.equal(beforeReview.player.deposits.find(payment => payment.id === credits[0].depositId).state, 'pending');
  await action({ type: 'review_deposit', depositId: credits[0].depositId, decision: 'approve' }, 'player', 403);
  assert.deepEqual(await api(`admin/ftd/${credits[0].depositId}`, null, 'admin'), { eventId: null, deliveries: [] });
  const reviewKey = randomUUID();
  const approvals = await Promise.all([review(credits[0].depositId, 'approve', 200, reviewKey), review(credits[0].depositId, 'approve', 200, reviewKey)]);
  assert.deepEqual(approvals[0], approvals[1]);
  assert.equal(approvals[0].first, true);
  await review(credits[0].depositId, 'approve', 409);
  await review(credits[0].depositId, 'reject', 409);
  const afterReview = await api('notifications', { through: pendingInbox.asOf });
  assert.equal(afterReview.unread, 1);
  assert.equal(afterReview.unreadEntries[0].title, 'Баланс пополнен');
  assert.equal(afterReview.entries.filter(entry => entry.title === 'Баланс пополнен').length, 1);
  await action({ ...deposit, amount: 51 }, 'player', 409, depositKey);
  await action({ ...deposit, method: 'sbp' }, 'player', 409, depositKey);
  const next = await action({ type: 'deposit', country: 'PL', amount: 10, method: 'sbp' });
  assert.equal((await review(next.depositId)).first, false);
  const paid = await api('state');
  assert.equal(paid.player.balance, 1500);
  const methodsById = Object.fromEntries(paid.player.deposits.map(payment => [payment.id, payment.method]));
  assert.equal(methodsById[credits[0].depositId], 'mir');
  assert.equal(methodsById[failedDeposit.depositId], 'crypto');
  assert.equal(methodsById[pendingDeposit.depositId], 'sbp');
  assert.equal(methodsById[next.depositId], 'sbp');
  assert.equal(paid.player.ledger.filter(row => row.kind === 'deposit' && row.reference_id === credits[0].depositId).length, 1);
  await api('logout', {});
  assert.equal((await api('state')).me, null);
  await api('login', { role: 'player' });
  const resumed = await api('state');
  assert.equal(resumed.me.id, initial.me.id);
  assert.equal(resumed.player.balance, 1500);

  const [source, sold] = initial.player.inventory;
  const sale = { type: 'sell', inventoryId: sold.inventoryId, price: sold.price };
  await action({ ...sale, price: 1 }, 'player', 409);
  await action(sale);
  await action(sale, 'player', 409);
  const target = initial.catalog.find(item => item.id === 'rust-supply-box');
  const displayed = previewUpgrade(source, target);
  const quote = displayed.token;
  const upgrade = { type: 'upgrade', inventoryId: source.inventoryId, target: target.id, quote };
  await action({ ...upgrade, quote: 'stale' }, 'player', 409);
  const result = await action(upgrade);
  assert.equal(result.round.won, result.round.roll_bp < result.round.chance_bp);
  assert.equal(result.round.chance_bp, displayed.chance);
  assert.equal(result.round.stake_kind, 'item');
  assert.equal(Boolean(result.awardId), result.round.won);
  await action(upgrade, 'player', 409);
  const guest = await (await fetch(`${origin}/api/state`)).json();
  assert.equal(guest.me, null);
  assert.equal(guest.player, null);
  assert.deepEqual(guest.recentRounds, [{ item: target, chance: displayed.chance, won: result.round.won }]);

  const admin = await api(`admin?q=${initial.me.id}`, null, 'admin');
  assert.equal(admin.counts.ftd, 1);
  assert.equal(admin.counts.volume, 1500);
  assert.equal(admin.counts.games, 1);
  assert.equal(admin.trend.length, 30);
  assert.equal(admin.users[0].source, attribution.utm_source);
  assert.equal(admin.deposits.length, 4);
  assert.equal(admin.deposits.find(payment => payment.id === credits[0].depositId).method, 'mir');
  assert.equal(admin.rounds[0].id, result.round.id);
  assert.deepEqual(admin.sources, [{ source: attribution.utm_source, registrations: 1, ftd: 1 }]);
  for (const [dimension, value, registrations] of [['utm_campaign', attribution.utm_campaign, 1],
    ['sub1', attribution.sub1, 1], ['sub_publisher', attribution.sub_publisher, 1], ['country', 'AM', 0]]) {
    const report = await api(`admin?dimension=${dimension}`, null, 'admin');
    assert.deepEqual(report.sources, [{ source: value, registrations, ftd: 1 }]);
    assert.deepEqual([...report.subFields].sort(), ['sub1', 'sub_publisher']);
  }
  await api(`admin/players/${initial.me.id}`, null, 'player', 404);
  const card = await api(`admin/players/${initial.me.id}`, null, 'admin');
  assert.deepEqual(card.account.attribution, attribution);
  assert.equal(card.rounds[0].id, result.round.id);
  assert.equal(card.deposits.length, 4);
  assert.equal(card.inventory.length, result.round.won ? 2 : 1);
  const pending = await api(`admin/ftd/${credits[0].depositId}`, null, 'admin');
  assert(pending.eventId && pending.deliveries.length === 3);
  assert(pending.deliveries.every(row => row.status === 'pending' && row.last_attempt_at === null));
  assert.deepEqual(await api(`admin/ftd/${next.depositId}`, null, 'admin'), { eventId: null, deliveries: [] });
  const moderation = { type: 'moderate', userId: initial.me.id, banned: true, reason: 'Verification ban' };
  await action(moderation, 'player', 403);
  await action(moderation, 'admin');
  await action(deposit, 'player', 403);
  await action({ ...moderation, banned: false }, 'admin');
  await action({ type: 'bonus', userId: initial.me.id, coins: 50, reason: 'Verification bonus' }, 'admin');
  const refund = { type: 'refund', depositId: credits[0].depositId, reason: 'Verification refund' };
  await action(refund, 'admin');
  await action(refund, 'admin', 409);
  await action({ type: 'prices', rows: [{ id: target.id, price: 375, tier: target.tier }], reason: 'Verification import' }, 'admin');
  await action({ type: 'prices', rows: [{ id: target.id, price: 990, tier: 5 }, { id: 'missing-item', price: 13, tier: 1 }], reason: 'Verification import rollback' }, 'admin', 404);
  await action({ type: 'item', id: 'verification-item', label: 'Verification item', kind: 'tool',
    tier: 5, price: 6000, active: true, reason: 'Verification catalog entry' }, 'admin');
  const state = await api('state');
  assert.equal(state.player.balance, 1000 + sold.price + 50);
  assert.equal(state.player.bonusBalance, 50);
  assert.equal(state.player.ledger.reduce((sum, row) => sum + row.amount, 0), state.player.balance);
  assert.equal(state.player.inventory.length, result.round.won ? 2 : 1);
  assert.equal(state.catalog.find(item => item.id === target.id).price, 375);
  assert.equal(state.catalog.find(item => item.id === 'verification-item').price, 6000);
  await assert.rejects(db.query('INSERT INTO wallets (brand_id, user_id) VALUES ($1, $2)', ['forge-test', initial.me.id]), { code: '23503' });
  const otherBrand = await db.query(`SELECT count(*)::int AS count FROM items WHERE brand_id = 'forge-test' AND art_index IS NOT NULL`);
  assert.equal(otherBrand.rows[0].count, 0);

  for (const item of state.player.inventory) await action({ type: 'sell', inventoryId: item.inventoryId, price: item.price });
  const beforeCoins = await api('state');
  assert.equal(beforeCoins.player.inventory.length, 0);
  const coinTarget = beforeCoins.catalog.find(item => item.id === target.id);
  const chosenStake = 127;
  const estimate = previewCoinUpgrade(coinTarget, chosenStake);
  const stake = { type: 'upgrade_coins', target: coinTarget.id, stake: chosenStake, quote: estimate.token };
  await action({ ...stake, quote: 'stale' }, 'player', 409);
  await action({ ...stake, stake: chosenStake + 1 }, 'player', 409);
  await action({ ...stake, stake: coinTarget.price }, 'player', 409);
  const stakeKey = randomUUID();
  const coinRounds = await Promise.all([action(stake, 'player', 200, stakeKey), action(stake, 'player', 200, stakeKey)]);
  assert.deepEqual(coinRounds[0], coinRounds[1]);
  const coinRound = coinRounds[0].round;
  assert.equal(coinRound.stake_kind, 'coins');
  assert.equal(coinRound.source_price, chosenStake);
  assert.equal(coinRound.chance_bp, estimate.chance);
  assert.equal(coinRound.source_id, null);
  const afterCoins = await api('state');
  assert.equal(afterCoins.player.balance, beforeCoins.player.balance - chosenStake);
  assert.equal(afterCoins.player.rounds.length, 2);
  assert.equal(afterCoins.player.inventory.length, coinRound.won ? 1 : 0);
  assert.equal(afterCoins.player.inventory[0]?.inventoryId ?? null, coinRounds[0].awardId);
  assert.equal(afterCoins.player.ledger.filter(row => row.kind === 'upgrade_stake').length, 1);
  const debit = afterCoins.player.ledger.find(row => row.kind === 'upgrade_stake');
  assert.equal(debit.reference_id, coinRound.id);
  assert.equal(debit.bonus_delta, -50);
  assert.equal((await api(`rounds/${debit.reference_id}`)).chance_bp, estimate.chance);
  assert.equal((await api(`admin/rounds/${debit.reference_id}`, null, 'admin')).source_price, chosenStake);
  await api(`admin/rounds/${debit.reference_id}`, null, 'player', 404);
  assert.equal(afterCoins.player.ledger.reduce((sum, row) => sum + row.amount, 0), afterCoins.player.balance);

  const deliveries = [];
  const trackerRequests = [];
  const signing = 'verification-webhook-signing-secret';
  receiver = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/keitaro') {
      trackerRequests.push(Object.fromEntries(url.searchParams));
      res.writeHead(200).end('OK');
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const parsed = JSON.parse(body.toString());
    const signature = createHmac('sha256', signing).update(body).digest('hex');
    const valid = req.headers['x-event-signature'] === `sha256=${signature}` && req.headers['idempotency-key'] === parsed.id;
    if (valid) deliveries.push({ channel: req.url, event: parsed });
    res.writeHead(valid ? 204 : 401).end();
  });
  receiver.listen(0, '127.0.0.1');
  await once(receiver, 'listening');
  const listener = `http://127.0.0.1:${receiver.address().port}`;
  const workerEnv = { ...env, SEND_SANDBOX_EVENTS: '1', ADS_WEBHOOK_URL: `${listener}/ads`, ANALYTICS_WEBHOOK_URL: `${listener}/analytics`,
    ADS_WEBHOOK_SECRET: signing, ANALYTICS_WEBHOOK_SECRET: signing, KEITARO_SANDBOX_POSTBACK_URL: `${listener}/keitaro` };
  await command(['scripts/worker.mjs', '--once'], workerEnv);
  await command(['scripts/worker.mjs', '--once'], workerEnv);
  const first = deliveries.filter(row => row.event.name === 'first_deposit');
  assert.deepEqual(first.map(row => row.channel).sort(), ['/ads', '/analytics']);
  assert.equal(new Set(first.map(row => row.event.id)).size, 1);
  assert.equal(first[0].event.properties.attribution.click_id, attribution.click_id);
  assert(first.every(row => row.event.properties.payment_method === 'mir'));
  assert(first.every(row => row.event.sandbox === true));
  assert.equal(deliveries.filter(row => row.channel === '/ads').length, 2);
  assert.equal((await db.query(`SELECT count(*)::int AS total FROM event_deliveries WHERE status <> 'sent'`)).rows[0].total, 0);
  const delivered = await api(`admin/ftd/${credits[0].depositId}`, null, 'admin');
  assert.equal(delivered.eventId, pending.eventId);
  assert.deepEqual(trackerRequests, [{ subid: attribution.subid, status: 'deposit', tid: pending.eventId, payout: '0', return: 'OK', sub_id_1: sub1 }]);
  assert(delivered.deliveries.every(row => row.status === 'sent' && row.attempts === 1 && row.last_attempt_at && row.sent_at));
  assert.equal((await api('admin', null, 'admin')).counts.ftd, 1);
  const originalSession = sessions.player;
  sessions.player = '';
  await api('login', { role: 'player' });
  assert(!(await api('notifications')).entries.some(entry => entry.title === 'Баланс пополнен'));
  await api('notifications', { id: afterReview.unreadEntries[0].id });
  await api(`rounds/${debit.reference_id}`, null, 'player', 404);

  const wagerPlayer = await api('state');
  const userId = wagerPlayer.me.id;
  const funded = await action(deposit);
  await review(funded.depositId);
  const bonus = { type: 'bonus', userId, coins: 100, multiplier: 250, reason: 'Wager verification' };
  await action(bonus, 'player', 403);
  const firstWager = await action(bonus, 'admin');
  const secondWager = await action({ ...bonus, coins: 40, multiplier: 200 }, 'admin');
  const status = await api('withdrawal?amount=600');
  assert.equal(status.bonusBalance, 140);
  assert.equal(status.regularBalance, 500);
  assert.equal(status.wagerRemaining, 330);
  assert.equal(status.available, 0);
  assert.deepEqual(status.issues, ['wager_incomplete', 'bonus_not_withdrawable']);

  const restriction = { type: 'restrict_withdrawal', userId, blocked: true, reason: 'Withdrawal verification' };
  await action(restriction, 'player', 403);
  await action(restriction, 'admin');
  assert((await api('restrictions')).withdrawal_blocked_at);
  const restrictedPlayer = await api(`admin/players/${userId}`, null, 'admin');
  assert.equal(restrictedPlayer.restrictions.withdrawal.reason, restriction.reason);
  assert(restrictedPlayer.restrictions.withdrawal.actor);
  assert((await api('withdrawal?amount=50')).issues.includes('withdrawal_blocked'));
  const coinBet = amount => ({ type: 'upgrade_coins', target: cheapest.id, stake: amount,
    quote: previewCoinUpgrade(cheapest, amount).token });
  const replayKey = randomUUID();
  const wagerRound = await action(coinBet(100), 'player', 200, replayKey);
  assert.deepEqual(await action(coinBet(100), 'player', 200, replayKey), wagerRound);
  const wagersFor = async () => (await api(`admin/players/${userId}`, null, 'admin')).wagers;
  const prior = await wagersFor();
  assert.equal(prior.find(wager => wager.id === firstWager.wagerId).played_coins, 100);
  assert.equal(prior.find(wager => wager.id === secondWager.wagerId).played_coins, 0);
  assert.equal((await api('withdrawal')).bonusBalance, 40);

  const edit = { type: 'edit_wager', userId, wagerId: firstWager.wagerId, multiplier: 125, reason: 'Edit wager verification' };
  await action(edit, 'player', 403);
  await action({ ...edit, userId: initial.me.id }, 'admin', 404);
  await action(edit, 'admin');
  const edited = (await wagersFor()).find(wager => wager.id === firstWager.wagerId);
  assert.equal(edited.required_coins, 125);
  assert.equal(edited.played_coins, 100);
  await action({ ...restriction, blocked: false }, 'admin');
  await action(coinBet(50));
  const afterSplit = await wagersFor();
  assert.equal(afterSplit.find(wager => wager.id === firstWager.wagerId).played_coins, 125);
  assert.equal(afterSplit.find(wager => wager.id === secondWager.wagerId).played_coins, 25);
  assert.equal((await api('withdrawal')).wagerRemaining, 55);
  assert.deepEqual((await api('state')).player.wagerProgress, { required: 205, played: 150 });

  await action({ ...moderation, userId, banned: true }, 'admin');
  const bannedPlayer = await api(`admin/players/${userId}`, null, 'admin');
  assert.equal(bannedPlayer.restrictions.ban.reason, moderation.reason);
  assert(bannedPlayer.restrictions.ban.actor);
  assert.equal(bannedPlayer.restrictions.withdrawal, null);
  const rejected = await action(coinBet(50), 'player', 403);
  assert.match(rejected.error, /аккаунт заблокирован.+поддержку/i);
  const itemStake = wagerPlayer.player.inventory[0];
  const itemTarget = (await api('state')).catalog.find(item => item.id === target.id);
  const itemBet = { type: 'upgrade', inventoryId: itemStake.inventoryId, target: itemTarget.id, quote: previewUpgrade(itemStake, itemTarget).token };
  await action(itemBet, 'player', 403);
  assert((await api('restrictions')).banned_at);
  assert((await api('withdrawal?amount=50')).issues.includes('account_blocked'));
  assert.equal((await api('withdrawal')).wagerRemaining, 55);
  await action({ ...moderation, userId, banned: false }, 'admin');
  await action(itemBet);
  assert.equal((await api('withdrawal')).wagerRemaining, 0);
  const noWagerBonus = { ...bonus, coins: 12, multiplier: 0 };
  await action(noWagerBonus, 'admin');
  const bonusCheck = await api('withdrawal?amount=500');
  assert.equal(bonusCheck.available, 490);
  assert.equal(bonusCheck.eligible, false);
  assert.deepEqual(bonusCheck.issues, ['bonus_not_withdrawable']);
  assert.equal((await api('withdrawal?amount=490')).eligible, true);
  await action({ ...refund, depositId: funded.depositId }, 'admin', 409);
  assert.equal((await api('withdrawal')).balance, 502);
  const audit = (await api('admin', null, 'admin')).audit.map(entry => entry.action);
  for (const kind of ['wager_edit', 'withdrawal_block', 'withdrawal_unblock']) assert(audit.includes(kind));

  const announcement = { type: 'notification_broadcast', title: 'Тестовая рассылка', detail: 'Сообщение всем игрокам.\nВторая строка.' };
  const historyBefore = await api('admin/notifications', null, 'admin');
  assert.deepEqual(historyBefore, { players: 2, entries: [] });
  await db.query(`INSERT INTO users (brand_id, name, role) VALUES ('forge-test', 'Другой бренд', 'player')`);
  await action(announcement, 'player', 403);
  await action({ ...announcement, detail: '  ' }, 'admin', 400);
  const broadcastKey = randomUUID();
  const attempts = await Promise.all([action(announcement, 'admin', 200, broadcastKey), action(announcement, 'admin', 200, broadcastKey)]);
  assert.deepEqual(attempts, [{ recipients: 2 }, { recipients: 2 }]);
  await action({ ...announcement, title: 'Изменённый текст' }, 'admin', 409, broadcastKey);
  const historyAfter = await api('admin/notifications', null, 'admin');
  assert.equal(historyAfter.entries.length, 1);
  assert.deepEqual(historyAfter.entries.map(({ title, detail, recipients }) => ({ title, detail, recipients })),
    [{ title: announcement.title, detail: announcement.detail, recipients: 2 }]);
  assert(historyAfter.entries[0].actor && historyAfter.entries[0].created_at);
  const checkBroadcast = async () => {
    const entries = (await api('notifications')).unreadEntries.filter(entry => entry.title === announcement.title);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].detail, announcement.detail);
    assert.equal(entries[0].category, 'system');
    return entries[0].id;
  };
  const secondPlayerNotice = await checkBroadcast();
  await api('notifications', { id: secondPlayerNotice });
  sessions.player = originalSession;
  assert.notEqual(await checkBroadcast(), secondPlayerNotice);
  const deliveredPlayers = await db.query(`SELECT u.id FROM player_notifications n
    JOIN users u ON (u.brand_id, u.id) = (n.brand_id, n.user_id) WHERE n.title = $1`, [announcement.title]);
  assert.deepEqual(deliveredPlayers.rows.map(row => row.id).sort(), [initial.me.id, userId].sort());
  console.log('Verified odds, round access, stake ledger, FTD, wager and account restrictions, and all-player notifications.');
} finally {
  if (receiver) await new Promise(resolve => receiver.close(resolve));
  await Promise.all(servers.filter(server => server.exitCode === null && server.signalCode === null).map(async server => {
    server.kill('SIGTERM'); await once(server, 'exit');
  }));
  if (db) await db.end();
  if (created) await dbAdmin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
  await dbAdmin.end();
}
