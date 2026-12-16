import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit' });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if (!process.env.DATABASE_URL) run('sh', ['scripts/postgres.sh', 'up']);
run(process.execPath, ['scripts/migrate.mjs']);
const secret = process.env.DEMO_ADMIN_KEY || randomBytes(18).toString('base64url');
if (secret.length < 16) throw new Error('DEMO_ADMIN_KEY must contain at least 16 characters.');
console.log(`Demo admin code: ${secret}`);
const mode = process.argv.includes('--built') ? 'start' : 'dev';
const server = spawn(process.execPath, ['node_modules/next/dist/bin/next', mode, '--hostname', '127.0.0.1', '--port', '3100'], {
  stdio: 'inherit', env: { ...process.env, APP_ORIGIN: process.env.APP_ORIGIN || 'http://127.0.0.1:3100', DEMO_ENABLED: '1', DEMO_ADMIN_KEY: secret },
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.kill(signal));
server.on('exit', code => { process.exitCode = code ?? 0; });
