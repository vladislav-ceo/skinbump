import { NextRequest, NextResponse } from 'next/server';
import { randomBytes } from 'node:crypto';
import { consumeLoginAttempt, loginUrl, playerAuthOptions, saveLoginAttempt, verifyLogin } from '@/lib/server/player-auth';
import { cookieName, isSessionToken, sessionSeconds, setSession, signInPlayer, signOut } from '@/lib/server/session';
import { appSurface } from '@/lib/server/surface';
import { trafficCookie } from '@/lib/server/traffic';
import { normalizeAttribution } from '@/lib/tracking';

export const runtime = 'nodejs';

function returnPath(value: string | null, origin: string) {
  if (!value?.startsWith('/') || value.length > 1500) return '/';
  const url = new URL(value, origin);
  if (url.origin !== origin || /^\/(api|admin)(\/|$)/.test(url.pathname)) return '/';
  url.searchParams.delete('auth_notice');
  return `${url.pathname}${url.search}`;
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ provider: string; step: string }> }) {
  const { provider, step } = await params;
  if (appSurface() !== 'offer' || (provider !== 'google' && provider !== 'steam') || !['start', 'callback'].includes(step)) {
    return new NextResponse(null, { status: 404 });
  }

  const origin = process.env.APP_ORIGIN;
  if (!origin) return new NextResponse(null, { status: 503 });
  const query = request.nextUrl.searchParams;
  const cookie = `skinbump_auth_${provider}`;
  const cookieOptions = { httpOnly: true, sameSite: 'lax' as const, secure: origin.startsWith('https:'), path: `/api/auth/${provider}` };
  let destination = '/';

  function finish(notice?: string) {
    const target = new URL(destination, origin);
    if (notice) target.searchParams.set('auth_notice', notice);
    const response = NextResponse.redirect(target, { headers: { 'Cache-Control': 'no-store' } });
    response.cookies.set(cookie, '', { ...cookieOptions, maxAge: 0 });
    return response;
  }

  try {
    if (step === 'start') {
      destination = returnPath(query.get('returnTo'), origin);
      if (!playerAuthOptions()[provider]) return finish('unavailable');
      const state = randomBytes(32).toString('base64url');
      const attempt = { returnTo: destination, attribution: normalizeAttribution(query), verifier: randomBytes(32).toString('base64url'),
        nonce: randomBytes(32).toString('base64url') };
      const external = await loginUrl(provider, origin, state, attempt);
      await saveLoginAttempt(provider, state, attempt);
      const response = NextResponse.redirect(external, { headers: { 'Cache-Control': 'no-store' } });
      response.cookies.set(cookie, state, { ...cookieOptions, maxAge: 600 });
      return response;
    }

    const state = query.get('state') ?? undefined;
    if (!isSessionToken(state) || query.getAll('state').length !== 1 || state !== request.cookies.get(cookie)?.value) return finish('failed');
    const attempt = await consumeLoginAttempt(provider, state);
    if (!attempt) return finish('failed');
    destination = attempt.returnTo;
    if (query.get('error') === 'access_denied' || query.get('openid.mode') === 'cancel') return finish('cancelled');
    if (!playerAuthOptions()[provider]) return finish('unavailable');
    const player = await verifyLogin(provider, origin, state, attempt, query);
    const token = await signInPlayer(provider, player.subject, attempt.attribution, player.name, request.cookies.get(trafficCookie)?.value);
    await signOut(request.cookies.get(`${cookieName}_player`)?.value);
    return setSession(finish(), origin, 'player', token, sessionSeconds);
  } catch {
    return finish('failed');
  }
}
