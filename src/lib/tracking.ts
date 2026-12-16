const attributionFields = new Set(['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term',
  'click_id', 'subid', 'gclid', 'fbclid', 'ttclid']);

export const baseDimensions = {
  utm_source: 'Источник', utm_campaign: 'Кампания', country: 'Страна платежа',
};

export function isSubField(key: string) {
  return /^sub(?:[1-9]|[12]\d|30)$/.test(key) || /^sub_(?!id_)[a-z][a-z0-9_]{0,27}$/.test(key);
}

export function analyticsDimension(key: string) {
  return Object.hasOwn(baseDimensions, key) || isSubField(key) ? key : 'utm_source';
}

export function normalizeAttribution(entries: Iterable<[string, string]>) {
  const clean: Record<string, string> = {};
  for (const [input, value] of entries) {
    const key = input.toLowerCase().replace(/^sub_id_([1-9]|[12]\d|30)$/, 'sub$1');
    if (!attributionFields.has(key) && !isSubField(key)) continue;
    const trimmed = value.trim().slice(0, 256);
    if (trimmed && !Object.hasOwn(clean, key)) clean[key] = trimmed;
    if (Object.keys(clean).length >= 48) break;
  }
  return clean;
}
