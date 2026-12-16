import { NextRequest, NextResponse } from 'next/server';
import { z, ZodError } from 'zod';
import { actionSchema, perform } from '@/lib/server/actions';
import { readWithdrawal } from '@/lib/server/balance';
import { Rejected } from '@/lib/server/db';
import { readAdmin, readAdminPlayer, readFtdDelivery, readRound, readState } from '@/lib/server/read';
import { activeUser, cookieName, demoEnabled, loginSchema, sessionSeconds, signIn, signOut } from '@/lib/server/session';
import { analyticsDimension } from '@/lib/tracking';

export const runtime = 'nodejs';
type Context = { params: Promise<{ path: string[] }> };
const json = (data: unknown, status = 200) => NextResponse.json(data, {
  status, headers: { 'Cache-Control': 'private, no-store' },
});

function handleError(error: unknown) {
  if (error instanceof Rejected) return json({ error: error.message }, error.status);
  if (error instanceof ZodError || error instanceof SyntaxError) return json({ error: 'Проверь формат и значения полей.' }, 400);
  console.error(error);
  return json({ error: 'Сервис временно недоступен.' }, 500);
}

function checkOrigin(request: NextRequest) {
  const origin = process.env.APP_ORIGIN || request.nextUrl.origin;
  const reported = request.headers.get('origin');
  if (reported === origin) return;
  // A same-origin client may omit Origin. The custom header forces a preflight on cross-origin fetches.
  if (!reported && request.headers.get('sec-fetch-site') === 'same-origin' && request.headers.get('x-upgrader-request') === '1') return;
  throw new Rejected('Запрос с другого сайта отклонён.', 403);
}

const scopeOf = (request: NextRequest) => request.nextUrl.searchParams.get('scope') === 'admin' ? 'admin' : 'player';
const scopedCookie = (scope: 'admin' | 'player') => `${cookieName}_${scope}`;

function setSession(response: NextResponse, request: NextRequest, scope: 'admin' | 'player', token = '', maxAge = 0) {
  const secure = (process.env.APP_ORIGIN || request.nextUrl.origin).startsWith('https:');
  response.cookies.set(scopedCookie(scope), token, { httpOnly: true, sameSite: 'strict', secure, path: '/', maxAge });
  return response;
}

export async function GET(request: NextRequest, context: Context) {
  try {
    const { path } = await context.params;
    const scope = path[0] === 'admin' ? 'admin' : scopeOf(request);
    const found = await activeUser(request.cookies.get(scopedCookie(scope))?.value);
    const me = found?.role === scope ? found : null;
    const route = path.join('/');
    if (route === 'state') return json(await readState(me));
    if (route === 'restrictions' || route === 'withdrawal') {
      if (!me || me.role !== 'player') throw new Rejected('Войди в тестовый аккаунт.', 401);
      if (route === 'restrictions') return json({ banned_at: me.banned_at, withdrawal_blocked_at: me.withdrawal_blocked_at });
      const input = request.nextUrl.searchParams.get('amount');
      const amount = input === null ? null : z.coerce.number().int().min(1).max(1_000_000_000).parse(input);
      return json(await readWithdrawal(me.id, amount));
    }
    if (path.length === 2 && path[0] === 'rounds') {
      if (!me || me.role !== 'player') throw new Rejected('Войди в тестовый аккаунт.', 401);
      return json(await readRound(z.uuid().parse(path[1]), me));
    }
    if (path[0] === 'admin') {
      if (!me || me.role !== 'admin') throw new Rejected('Требуется вход администратора.', 403);
      if (path.length === 1) {
        const params = request.nextUrl.searchParams;
        const days = Number(params.get('days') || 30);
        if (![7, 14, 30].includes(days)) throw new Rejected('Неизвестный период.');
        return json(await readAdmin(days, (params.get('q') ?? '').trim().toLowerCase().slice(0, 80), analyticsDimension(params.get('dimension') ?? '')));
      }
      if (path.length === 3 && path[1] === 'players') return json(await readAdminPlayer(z.uuid().parse(path[2])));
      if (path.length === 3 && path[1] === 'ftd') return json(await readFtdDelivery(z.uuid().parse(path[2])));
      if (path.length === 3 && path[1] === 'rounds') return json(await readRound(z.uuid().parse(path[2]), me));
    }
    throw new Rejected('Адрес не найден.', 404);
  } catch (error) { return handleError(error); }
}

export async function POST(request: NextRequest, context: Context) {
  try {
    checkOrigin(request);
    const { path } = await context.params;
    const scope = scopeOf(request);
    const token = request.cookies.get(scopedCookie(scope))?.value;
    const type = path.join('/');
    if (type === 'logout') {
      await signOut(token);
      return setSession(json({ ok: true }), request, scope);
    }
    if (!demoEnabled()) throw new Rejected('Демо-операции отключены.', 403);
    if (!request.headers.get('content-type')?.startsWith('application/json')) throw new Rejected('Ожидается JSON.', 415);
    if (Number(request.headers.get('content-length')) > 65_536) throw new Rejected('Запрос слишком большой.', 413);
    const body = await request.text();
    if (Buffer.byteLength(body) > 65_536) throw new Rejected('Запрос слишком большой.', 413);
    if (type === 'login') {
      const input = loginSchema.parse(JSON.parse(body));
      if (input.role !== scope) throw new Rejected('Некорректный режим входа.', 403);
      const current = await activeUser(token);
      if (current?.role === 'player' && input.role === 'player') return json({ ok: true });
      const next = await signIn(input);
      await signOut(token);
      return setSession(json({ ok: true }), request, scope, next, sessionSeconds);
    }
    if (type === 'action') {
      const me = await activeUser(token);
      if (!me || me.role !== scope) throw new Rejected('Войди в тестовый аккаунт.', 401);
      return json(await perform(me, actionSchema.parse(JSON.parse(body))));
    }
    throw new Rejected('Адрес не найден.', 404);
  } catch (error) { return handleError(error); }
}
