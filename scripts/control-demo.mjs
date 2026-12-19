import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import pg from 'pg';
import { connectionConfig } from './connection.mjs';

if (process.env.DATABASE_URL || process.env.CONTROL_DATABASE_URL) throw new Error('The demo launcher uses only the private project PostgreSQL cluster.');
const root = process.cwd();
const center = resolve(root, 'control-center');
const next = resolve(root, 'node_modules/next/dist/bin/next');
const databaseName = 'control_center';
const origin = 'http://localhost:3102';
const offer = 'http://127.0.0.1:3100';
const connection = connectionConfig();
const databaseUrl = `postgresql://upgrader@localhost:${connection.port}/${databaseName}?host=${encodeURIComponent(connection.host)}`;
const state = resolve('.runtime/control-center');

function run(command, args, options = {}) {
  const { status, error } = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (error) throw error;
  if (status !== 0) throw new Error(`Failed: ${command} ${args.join(' ')}`);
}

async function localSecret(name, prefix = '') {
  const path = resolve(state, name);
  try { await writeFile(path, prefix + randomBytes(32).toString('base64url') + '\n', { flag: 'wx', mode: 0o600 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  return (await readFile(path, 'utf8')).trim();
}

run('sh', ['scripts/postgres.sh', 'up']);
await mkdir(state, { recursive: true, mode: 0o700 });
const adminCode = await localSecret('demo-admin-code');
const ingestKey = process.env.CONTROL_CENTER_INGEST_KEY || await localSecret('skinbump-ingest-key', 'cc_');
const configKey = await localSecret('skinbump-config-key', 'cc_');
const operationsToken = await localSecret('skinbump-operations-token');
const env = { ...process.env, CONTROL_ORIGIN: origin, CONTROL_DATABASE_URL: databaseUrl, CONTROL_ADMIN_CODE: adminCode,
  CONTROL_PRODUCT_CONNECTORS: JSON.stringify({ ...JSON.parse(process.env.CONTROL_PRODUCT_CONNECTORS || '{}'), skinbump: { origin: offer, token: operationsToken } }) };
const registry = new pg.Client({ ...connection, database: 'postgres' });
await registry.connect();
try {
  if (!(await registry.query('SELECT 1 FROM pg_database WHERE datname = $1', [databaseName])).rowCount) {
    await registry.query('CREATE DATABASE control_center');
  }
} finally { await registry.end(); }
run(process.execPath, ['scripts/migrate.mjs']);
run(process.execPath, ['scripts/migrate.mjs'], { cwd: center, env });

const client = new pg.Client({ connectionString: databaseUrl });
await client.connect();
try {
  for (const [scope, name, secret] of [['ingest', 'SkinBump Sandbox', ingestKey], ['config', 'Оплата SkinBump', configKey]]) {
    await client.query(`INSERT INTO project_credentials (project_id, environment, scope, name, digest)
      VALUES ('skinbump', 'sandbox', $1, $2, $3) ON CONFLICT (digest) DO NOTHING`,
    [scope, name, createHash('sha256').update(secret).digest('hex')]);
  }
} finally { await client.end(); }

if (!process.argv.includes('--built')) {
  run(process.execPath, [next, 'build', '--webpack'], { cwd: root });
  run(process.execPath, [next, 'build', '--webpack'], { cwd: center, env });
}
const children = [];
let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
}
function start(args, options) {
  const child = spawn(process.execPath, args, { ...options, stdio: 'inherit' });
  children.push(child);
  child.on('exit', code => stop(code ?? 1));
  child.on('error', error => { console.error(error.message); stop(1); });
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop(0));

start([next, 'start', '--hostname', '127.0.0.1', '--port', '3102'], { cwd: center, env });
start([next, 'start', '--hostname', '127.0.0.1', '--port', '3100'], { cwd: root, env: {
  ...process.env, APP_BRAND: 'skinup', APP_ORIGIN: offer, APP_SURFACE: 'offer', OFFER_ORIGIN: offer, DEMO_ENABLED: '1',
  STEAM_LOGIN_ENABLED: process.env.STEAM_LOGIN_ENABLED ?? '1', CONTROL_OPERATIONS_TOKEN: operationsToken,
  CONTROL_CONFIG_URL: `${origin}/api/v1/payment-methods`, CONTROL_CONFIG_KEY: configKey,
  CONTROL_CENTER_PROJECT_ID: 'skinbump', CONTROL_CENTER_ENVIRONMENT: 'sandbox',
} });
async function waitReady(address) {
  for (let attempt = 0; attempt < 60 && !stopping; attempt++) {
    const response = await fetch(address, { signal: AbortSignal.timeout(1000) }).catch(() => null);
    await response?.body?.cancel();
    if (response?.ok) return true;
    await setTimeout(250);
  }
  return false;
}
const ready = await Promise.all([waitReady(origin), waitReady(offer + '/api/state')]);
if (!ready.every(Boolean)) {
  if (!stopping) { console.error('The local Control Center and SkinBump could not start.'); stop(1); }
} else if (!stopping) {
  console.log(`Control Center: ${origin}`);
  console.log(`SkinBump: ${offer}`);
  console.log(`Demo admin code file: ${resolve(state, 'demo-admin-code')}`);
  start(['scripts/worker.mjs'], { cwd: root, env: { ...process.env, SEND_SANDBOX_EVENTS: '0', APP_BRAND: 'skinup',
    CONTROL_CENTER_EVENTS_URL: `${origin}/api/v1/events`, CONTROL_CENTER_PROJECT_ID: 'skinbump', CONTROL_CENTER_ENVIRONMENT: 'sandbox', CONTROL_CENTER_INGEST_KEY: ingestKey } });
  if (Object.keys(JSON.parse(process.env.CONTROL_POSTBACK_TARGETS || '{}')).length) start(['scripts/worker.mjs'], { cwd: center, env });
}
