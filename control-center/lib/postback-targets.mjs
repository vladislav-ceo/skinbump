import { z } from 'zod';

const parameter = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/);
const statusMap = z.partialRecord(z.enum(['reg', 'ftd', 'rd', 'refund']), z.string().min(1).max(40));
const environment = z.enum(['sandbox', 'production']).default('sandbox');
const target = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('webhook'), environment, url: z.url(), secret: z.string().min(20) }),
  z.strictObject({ type: z.literal('s2s'), environment, url: z.url(), clickParam: parameter.default('subid'),
    statusParam: parameter.default('status'), idParam: parameter.default('tid'), statuses: statusMap }),
]).superRefine((entry, context) => {
  let url;
  try { url = new URL(entry.url); } catch { return; }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  const testHttp = loopback && entry.environment === 'sandbox' && process.env.CONTROL_POSTBACK_ALLOW_LOCAL === '1' && url.protocol === 'http:';
  if (url.username || url.password || url.hash || (url.protocol !== 'https:' && !testHttp)) {
    context.addIssue({ code: 'custom', path: ['url'], message: 'Use a configured HTTPS destination.' });
  }
  if (entry.type === 's2s' && new Set([entry.clickParam, entry.statusParam, entry.idParam]).size !== 3) {
    context.addIssue({ code: 'custom', path: ['clickParam'], message: 'S2S parameter names must be distinct.' });
  }
});

export function postbackTargets() {
  return z.record(z.string().regex(/^[a-z0-9][a-z0-9-]{1,47}$/), target).parse(JSON.parse(process.env.CONTROL_POSTBACK_TARGETS || '{}'));
}
