import type { StakeKind } from './model';

export type GameDraft = { mode?: StakeKind; source?: string; target?: string; stake?: number; itemTarget?: string };
export const roundIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const itemIdPattern = /^[a-z0-9][a-z0-9-]{1,47}$/;

export function readGameDraft(query: Record<string, string | string[] | undefined>): GameDraft {
  const { mode, target, source, stake, itemTarget } = query;
  return {
    mode: mode === 'item' || mode === 'coins' ? mode : undefined,
    target: typeof target === 'string' && itemIdPattern.test(target) ? target : undefined,
    source: typeof source === 'string' && roundIdPattern.test(source) ? source : undefined,
    stake: typeof stake === 'string' && /^[1-9]\d{0,7}$/.test(stake) && Number(stake) <= 10_000_000 ? Number(stake) : undefined,
    itemTarget: typeof itemTarget === 'string' && itemIdPattern.test(itemTarget) ? itemTarget : undefined,
  };
}

export function gameHref(draft: GameDraft, page: '/' | '/deposit' = '/') {
  const query = new URLSearchParams();
  if (draft.mode) query.set('mode', draft.mode);
  if (draft.source) query.set('source', draft.source);
  if (draft.target) query.set('target', draft.target);
  if (draft.stake) query.set('stake', String(draft.stake));
  if (draft.itemTarget) query.set('itemTarget', draft.itemTarget);
  return query.size ? `${page}?${query}` : page;
}

export const roundHref = (id: string, admin = false) => `${admin ? '/admin/games' : '/history/round'}/${id}`;
