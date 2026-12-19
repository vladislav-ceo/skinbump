import { z } from 'zod';
import { RequestFailure } from './db';

const connector = z.strictObject({
  origin: z.url().transform(value => new URL(value)).refine(url =>
    !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash
    && (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))),
  token: z.string().min(32),
});

function connectors() {
  return z.record(z.string(), connector).parse(JSON.parse(process.env.CONTROL_PRODUCT_CONNECTORS || '{}'));
}

export function connectorEnabled(project: string) {
  return Object.hasOwn(connectors(), project);
}

export async function contactProduct(project: string, path: string, options?: RequestInit) {
  const all = connectors();
  const config = Object.hasOwn(all, project) ? all[project] : null;
  if (!config) throw new RequestFailure('Операции этого проекта ещё не подключены.', 404);
  try {
    return await fetch(new URL(path, config.origin), { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8000),
      ...options, headers: { ...options?.headers, Authorization: `Bearer ${config.token}` } });
  } catch {
    throw new RequestFailure('Сервер проекта временно недоступен.', 502);
  }
}
