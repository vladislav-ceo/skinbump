export const appSurface = () => process.env.APP_SURFACE === 'admin' ? 'admin' : 'offer';

export function offerOrigin() {
  return process.env.OFFER_ORIGIN || 'http://127.0.0.1:3100';
}
