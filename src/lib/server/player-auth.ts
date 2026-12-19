import * as oidc from 'openid-client';
import { brand, db, transaction } from './db';
import { digest, type SignInProvider } from './session';

const steamEndpoint = 'https://steamcommunity.com/openid/login';
const steamNamespace = 'http://specs.openid.net/auth/2.0';
const steamSelect = `${steamNamespace}/identifier_select`;

export type LoginAttempt = { returnTo: string; attribution: Record<string, string>; verifier: string; nonce: string };

export function playerAuthOptions() {
  return { steam: process.env.STEAM_LOGIN_ENABLED === '1', google: Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) };
}

export async function saveLoginAttempt(provider: SignInProvider, state: string, attempt: LoginAttempt) {
  await transaction(async client => {
    await client.query('DELETE FROM player_login_attempts WHERE expires_at <= now()');
    await client.query(`INSERT INTO player_login_attempts (brand_id, state_digest, provider, data, expires_at)
      VALUES ($1, $2, $3, $4, now() + interval '10 minutes')`, [brand(), digest(state), provider, attempt]);
  });
}

export async function consumeLoginAttempt(provider: SignInProvider, state: string) {
  const { rows: [row] } = await db.query<{ data: LoginAttempt }>(`DELETE FROM player_login_attempts
    WHERE brand_id = $1 AND state_digest = $2 AND provider = $3 AND expires_at > now() RETURNING data`, [brand(), digest(state), provider]);
  return row?.data;
}

function callback(origin: string, provider: SignInProvider) {
  return new URL(`/api/auth/${provider}/callback`, origin);
}

let google: Promise<oidc.Configuration> | undefined;
function googleConfiguration() {
  const id = process.env.GOOGLE_CLIENT_ID;
  const secret = process.env.GOOGLE_CLIENT_SECRET;
  if (!id || !secret) throw new Error('Google sign-in is disabled');
  google ??= oidc.discovery(new URL('https://accounts.google.com'), id, secret, undefined, {
    timeout: 8, execute: [oidc.enableNonRepudiationChecks],
  }).catch(error => { google = undefined; throw error; });
  return google;
}

export async function loginUrl(provider: SignInProvider, origin: string, state: string, attempt: LoginAttempt) {
  const redirect = callback(origin, provider);
  if (provider === 'google') {
    const config = await googleConfiguration();
    return oidc.buildAuthorizationUrl(config, { redirect_uri: redirect.href, scope: 'openid profile', state,
      nonce: attempt.nonce, code_challenge: await oidc.calculatePKCECodeChallenge(attempt.verifier), code_challenge_method: 'S256' });
  }
  redirect.searchParams.set('state', state);
  const steam = new URL(steamEndpoint);
  steam.search = new URLSearchParams({
    'openid.ns': steamNamespace, 'openid.mode': 'checkid_setup', 'openid.realm': `${origin}/`,
    'openid.return_to': redirect.href, 'openid.claimed_id': steamSelect, 'openid.identity': steamSelect,
  }).toString();
  return steam;
}

export async function verifyLogin(provider: SignInProvider, origin: string, state: string, attempt: LoginAttempt, params: URLSearchParams): Promise<{
  subject: string; name?: string;
}> {
  const redirect = callback(origin, provider);
  if (provider === 'google') {
    redirect.search = params.toString();
    const tokens = await oidc.authorizationCodeGrant(await googleConfiguration(), redirect, {
      expectedState: state, expectedNonce: attempt.nonce, pkceCodeVerifier: attempt.verifier,
    });
    const claims = tokens.claims();
    if (!claims?.sub) throw new Error('Google identity missing');
    return { subject: claims.sub, name: typeof claims.name === 'string' ? claims.name : undefined };
  }

  redirect.searchParams.set('state', state);
  const assertion = new URLSearchParams();
  for (const [name, value] of params) {
    if (!name.startsWith('openid.')) continue;
    if (assertion.has(name)) throw new Error('Repeated Steam assertion field');
    assertion.set(name, value);
  }
  const claimedId = assertion.get('openid.claimed_id') ?? '';
  const subject = /^https?:\/\/steamcommunity\.com\/openid\/id\/(\d{17})$/.exec(claimedId)?.[1];
  const signed = new Set(assertion.get('openid.signed')?.split(','));
  const nonceTime = Date.parse(assertion.get('openid.response_nonce')?.slice(0, 20) ?? '');
  if (!subject || assertion.get('openid.identity') !== claimedId || assertion.get('openid.op_endpoint') !== steamEndpoint
    || assertion.get('openid.mode') !== 'id_res' || assertion.get('openid.ns') !== steamNamespace
    || assertion.get('openid.return_to') !== redirect.href || !assertion.get('openid.sig')
    || !Number.isFinite(nonceTime) || Math.abs(Date.now() - nonceTime) > 5 * 60 * 1000
    || !['op_endpoint', 'return_to', 'response_nonce', 'assoc_handle', 'claimed_id', 'identity'].every(field => signed.has(field))) {
    throw new Error('Invalid Steam assertion');
  }
  assertion.set('openid.mode', 'check_authentication');
  const response = await fetch(steamEndpoint, { method: 'POST', body: assertion, redirect: 'error', signal: AbortSignal.timeout(8_000), cache: 'no-store' });
  if (!response.ok || !/^is_valid:true\r?$/m.test(await response.text())) throw new Error('Steam rejected the assertion');
  return { subject, name: `Steam · ${subject.slice(-6)}` };
}
