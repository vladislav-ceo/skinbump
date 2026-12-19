import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { cookies } from 'next/headers';
import type { NextRequest } from 'next/server';
import { database, RequestFailure } from './db';

export const sessionCookie = 'project_control_session';
export const sessionLifetime = 8 * 60 * 60;
export const environments = ['sandbox', 'production'] as const;
export type Environment = typeof environments[number];
export const scopes = ['ingest', 'report', 'config', 'finance'] as const;
export type Scope = typeof scopes[number];
export type ProjectRole = 'viewer' | 'operator';
export type Staff = { id: string | null; name: string };
export const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const token = () => randomBytes(32).toString('base64url');

export function controlOrigin(request: NextRequest) {
  return process.env.CONTROL_ORIGIN || request.nextUrl.origin;
}

export function requireOrigin(request: NextRequest) {
  if (request.headers.get('origin') !== controlOrigin(request)) throw new RequestFailure('Откройте форму на адресе панели.', 403);
}

export async function currentStaff(): Promise<Staff | null> {
  const value = (await cookies()).get(sessionCookie)?.value;
  if (!value || !/^[a-zA-Z0-9_-]{43}$/.test(value)) return null;
  const { rows: [staff] } = await database().query<Staff>(`SELECT s.staff_id AS id, COALESCE(u.name, 'Владелец') AS name
    FROM control_sessions s LEFT JOIN control_staff u ON u.id = s.staff_id
    WHERE s.digest = $1 AND s.expires_at > now() AND (s.staff_id IS NULL OR u.revoked_at IS NULL)`, [digest(value)]);
  return staff ?? null;
}

export async function openSession(code: string) {
  const expected = process.env.CONTROL_ADMIN_CODE;
  const hash = digest(code);
  const owner = expected && expected.length >= 20 && timingSafeEqual(Buffer.from(digest(expected), 'hex'), Buffer.from(hash, 'hex'));
  let staffId: string | null = null;
  if (!owner) {
    const { rows: [staff] } = await database().query<{ id: string }>('SELECT id FROM control_staff WHERE digest = $1 AND revoked_at IS NULL', [hash]);
    if (!staff) throw new RequestFailure('Неверный код доступа.', 401);
    staffId = staff.id;
  }
  const value = token();
  await database().query('INSERT INTO control_sessions (digest, expires_at, staff_id) VALUES ($1, now() + make_interval(secs => $2), $3)',
    [digest(value), sessionLifetime, staffId]);
  return value;
}

export async function projectRole(staff: Staff, project: string): Promise<ProjectRole | null> {
  if (staff.id === null) return 'operator';
  const { rows: [access] } = await database().query<{ role: ProjectRole }>(
    'SELECT role FROM staff_project_access WHERE staff_id = $1 AND project_id = $2', [staff.id, project]);
  return access?.role ?? null;
}

export async function accessibleProjects(staff: Staff, write = false) {
  if (staff.id === null) return null;
  const { rows } = await database().query<{ project_id: string }>(`SELECT project_id FROM staff_project_access
    WHERE staff_id = $1 AND (NOT $2::boolean OR role = 'operator')`, [staff.id, write]);
  return rows.map(row => row.project_id);
}

export function requireOwner(staff: Staff) {
  if (staff.id !== null) throw new RequestFailure('Требуется доступ владельца панели.', 403);
}
export type Access = { id: string; project_id: string; environment: Environment };

export async function requireKey(request: NextRequest, scope: Scope): Promise<Access> {
  const value = /^Bearer (cc_[a-zA-Z0-9_-]{43})$/.exec(request.headers.get('authorization') ?? '')?.[1];
  if (!value) throw new RequestFailure('Требуется ключ доступа.', 401);
  const { rows: [key] } = await database().query<Access & { scope: Scope }>(`
    SELECT id, project_id, environment, scope FROM project_credentials WHERE digest = $1 AND revoked_at IS NULL`, [digest(value)]);
  if (!key) throw new RequestFailure('Ключ доступа недействителен.', 401);
  if (key.scope !== scope) throw new RequestFailure('Ключ не разрешает эту операцию.', 403);
  await database().query(`UPDATE project_credentials SET last_used_at = now()
    WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < now() - interval '5 minutes')`, [key.id]);
  return key;
}

export const issueSecret = () => `cc_${token()}`;
