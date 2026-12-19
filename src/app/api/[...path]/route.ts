import { NextRequest, NextResponse } from 'next/server';
import { z, ZodError } from 'zod';
import { actionSchema, perform } from '@/lib/server/actions';
import { controlOperator, readAdminRoute } from '@/lib/server/admin-api';
import { readWithdrawal } from '@/lib/server/balance';
import { Rejected } from '@/lib/server/db';
import { readNotification, readNotifications } from '@/lib/server/notifications';
import { paymentMethods } from '@/lib/server/payment-methods';
import { readRound, readState } from '@/lib/server/read';
import { activeUser, cookieName, demoEnabled, demoPlayerCookie, loginSchema, rememberDemoPlayer, sessionSeconds, setDemoPlayer, setSession, signIn, signOut } from '@/lib/server/session';
import { appSurface } from '@/lib/server/surface';
import { captureTouch, setTrafficVisitor, touchInput, trafficCookie } from '@/lib/server/traffic';

export const runtime = 'nodejs';
type Context = { params: Promise<{ path: string[] }> };
const json = (data: unknown, status = 200) => NextResponse.json(data, {
  status, headers: { 'Cache-Control': 'private, no-store' },
});
const notificationRead = z.union([z.strictObject({ id: z.uuid() }), z.strictObject({ through: z.iso.datetime() })]);
const controlRoute = (path: string[]) => path.slice(0, 3).join('/') === 'control/v1/admin' && appSurface() === 'offer';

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

function scopeOf(request: NextRequest, path: string[]) {
  const scope = path[0] === 'admin' || request.nextUrl.searchParams.get('scope') === 'admin' ? 'admin' : 'player';
  if ((scope === 'admin') !== (appSurface() === 'admin')) throw new Rejected('Адрес не найден.', 404);
  return scope;
}
const scopedCookie = (scope: 'admin' | 'player') => `${cookieName}_${scope}`;
const appOrigin = (request: NextRequest) => process.env.APP_ORIGIN || request.nextUrl.origin;

export async function GET(request: NextRequest, context: Context) {
  try {
    const { path } = await context.params;
    if (controlRoute(path)) return json(await readAdminRoute(path.slice(3), request.nextUrl.searchParams, await controlOperator(request)));
    const scope = scopeOf(request, path);
    const found = await activeUser(request.cookies.get(scopedCookie(scope))?.value);
    const me = found?.role === scope ? found : null;
    const route = path.join('/');
    if (route === 'payment-methods' && scope === 'player') return json(await paymentMethods());
    if (route === 'state') {
      const response = json(await readState(me));
      if (me?.role === 'player') {
        const remembered = await rememberDemoPlayer(me.id, request.cookies.get(demoPlayerCookie)?.value);
        if (remembered) setDemoPlayer(response, appOrigin(request), remembered);
      }
      return response;
    }
    if (route === 'notifications' && scope === 'player') {
      if (!me) throw new Rejected('Войди в аккаунт.', 401);
      return json(await readNotifications(me.id));
    }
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
      return json(await readAdminRoute(path.slice(1), request.nextUrl.searchParams, me));
    }
    throw new Rejected('Адрес не найден.', 404);
  } catch (error) { return handleError(error); }
}

export async function POST(request: NextRequest, context: Context) {
  try {
    const { path } = await context.params;
    if (controlRoute(path) && path.length === 3) {
      const actor = await controlOperator(request);
      if (!demoEnabled()) throw new Rejected('Демо-операции отключены.', 403);
      if (!request.headers.get('content-type')?.startsWith('application/json')) throw new Rejected('Ожидается JSON.', 415);
      if (Number(request.headers.get('content-length')) > 65_536) throw new Rejected('Запрос слишком большой.', 413);
      const body = await request.text();
      if (Buffer.byteLength(body) > 65_536) throw new Rejected('Запрос слишком большой.', 413);
      return json(await perform(actor, actionSchema.parse(JSON.parse(body))));
    }
    checkOrigin(request);
    const scope = scopeOf(request, path);
    const token = request.cookies.get(scopedCookie(scope))?.value;
    const remembered = request.cookies.get(demoPlayerCookie)?.value;
    const visitor = request.cookies.get(trafficCookie)?.value;
    const origin = appOrigin(request);
    const type = path.join('/');
    if (type === 'logout') {
      const current = scope === 'player' ? await activeUser(token) : null;
      const browser = current?.role === 'player' ? await rememberDemoPlayer(current.id, remembered) : undefined;
      await signOut(token);
      const response = setSession(json({ ok: true }), origin, scope);
      if (browser) setDemoPlayer(response, origin, browser);
      if (scope === 'player') setTrafficVisitor(response, origin);
      return response;
    }
    if (!request.headers.get('content-type')?.startsWith('application/json')) throw new Rejected('Ожидается JSON.', 415);
    if (Number(request.headers.get('content-length')) > 65_536) throw new Rejected('Запрос слишком большой.', 413);
    const body = await request.text();
    if (Buffer.byteLength(body) > 65_536) throw new Rejected('Запрос слишком большой.', 413);
    if (type === 'notifications' && scope === 'player') {
      const me = await activeUser(token);
      if (me?.role !== 'player') throw new Rejected('Войди в аккаунт.', 401);
      return json(await readNotification(me.id, notificationRead.parse(JSON.parse(body))));
    }
    if (type === 'traffic' && scope === 'player') {
      const me = await activeUser(token);
      const touch = await captureTouch(touchInput.parse(JSON.parse(body)), visitor, me?.role === 'player' ? me.id : undefined);
      const response = json({ clickId: touch.clickId, touchId: touch.touchId });
      setTrafficVisitor(response, origin, touch.visitor);
      return response;
    }
    if (!demoEnabled()) throw new Rejected('Демо-операции отключены.', 403);
    if (type === 'login') {
      const input = loginSchema.parse(JSON.parse(body));
      if (input.role !== scope) throw new Rejected('Некорректный режим входа.', 403);
      const current = await activeUser(token);
      if (current?.role === 'player' && input.role === 'player') return json({ ok: true });
      const next = await signIn(input, remembered, visitor);
      await signOut(token);
      const response = setSession(json({ ok: true }), origin, scope, next.token, sessionSeconds);
      if (next.remembered) setDemoPlayer(response, origin, next.remembered);
      return response;
    }
    if (type === 'action') {
      const me = await activeUser(token);
      if (!me || me.role !== scope) throw new Rejected('Войди в тестовый аккаунт.', 401);
      return json(await perform(me, actionSchema.parse(JSON.parse(body))));
    }
    throw new Rejected('Адрес не найден.', 404);
  } catch (error) { return handleError(error); }
}
