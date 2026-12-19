export const arrangementStatuses = { active: 'Активен', paused: 'На паузе', disabled: 'Отключён' } as const;
export type ArrangementStatus = keyof typeof arrangementStatuses;
export const payoutModels = ['CPA', 'CPL', 'RevShare'] as const;
export const payoutGoals = ['reg', 'ftd', 'rd'] as const;

type GeoTerms = { countries: string[]; note: string };
export type OfferTerms = GeoTerms & (
  | { model: 'CPA' | 'CPL'; currency: string; rates: Partial<Record<typeof payoutGoals[number], string>> }
  | { model: 'RevShare'; rate_bps: number }
);

export type Partner = { id: string; name: string; status: ArrangementStatus; version: number; projects: string[] };
export type Offer = { id: string; project_id: string; environment: 'sandbox' | 'production'; name: string; status: ArrangementStatus; terms: OfferTerms; version: number };
export type PartnerOffer = { partner_id: string; name: string; enabled: boolean; terms: OfferTerms | null; version: number };

export const currencyDigits = (currency: string) =>
  new Intl.NumberFormat('ru-RU', { style: 'currency', currency: /^[A-Z]{3}$/.test(currency) ? currency : 'USD' }).resolvedOptions().maximumFractionDigits ?? 2;

export function decimalUnits(value: string, digits: number) {
  const parts = /^(\d{1,16})(?:[.,](\d+))?$/.exec(value.trim());
  if (!parts || (parts[2]?.length ?? 0) > digits) return null;
  return BigInt(parts[1] + (parts[2] ?? '').padEnd(digits, '0')).toString();
}

export function displayUnits(value: string, digits: number, separator = '.') {
  if (!digits) return value;
  const padded = value.padStart(digits + 1, '0');
  return padded.slice(0, -digits) + separator + padded.slice(-digits);
}
