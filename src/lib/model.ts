export const itemKinds = ['component', 'armor', 'tool', 'relic', 'weapon'] as const;
export type ItemKind = typeof itemKinds[number];
export const kindLabels: Record<ItemKind, string> = {
  component: 'Компонент', armor: 'Броня', tool: 'Инструмент', relic: 'Реликт', weapon: 'Оружие',
};

export const markets = {
  AM: { label: 'Армения', currency: 'AMD', coinsPerUnit: 1 },
  PL: { label: 'Польша', currency: 'PLN', coinsPerUnit: 100 },
  BR: { label: 'Бразилия', currency: 'BRL', coinsPerUnit: 70 },
} as const;
export type Country = keyof typeof markets;
export const depositMethods = ['mir', 'sbp', 'crypto'] as const;
export type DepositMethod = typeof depositMethods[number];
export const depositMethodLabels: Record<DepositMethod, string> = { mir: 'Карты МИР', sbp: 'СБП', crypto: 'Crypto' };
export type PaymentMethodOption = { id: string; kind: DepositMethod; name: string };
export type Brand = { id: string; label: string; game: string };
export const adminPanelTitle = 'Панель контроля данных проектов';
export type Item = { id: string; label: string; kind: ItemKind; tier: number; price: number; active: boolean; art_index: number | null };
export type InventoryItem = Item & { inventoryId: string };
export type AccountRestrictions = { banned_at: string | null; withdrawal_blocked_at: string | null };
export const accountBlockedMessage = 'Ваш аккаунт заблокирован. Напишите в поддержку.';
export const withdrawalBlockedMessage = 'Вывод средств для вашего аккаунта заблокирован. Напишите в поддержку.';
export type Actor = AccountRestrictions & { id: string; name: string; role: 'admin' | 'player' };
export type LedgerKind = 'deposit' | 'refund' | 'sell' | 'bonus' | 'upgrade_stake';
export type Ledger = { id: string; kind: LedgerKind; amount: number; bonus_delta: number; balance_after: number; reference_id: string; created_at: string };
export type StakeKind = 'item' | 'coins';
export type Round = { id: string; source_label: string; target_label: string; source_price: number;
  target_price: number; chance_bp: number; roll_bp: number; version: string; won: boolean; created_at: string; stake_kind: StakeKind;
  source_tier: number | null; target_tier: number };
export type Deposit = { id: string; country: Country; currency: string; amount_minor: number; coins: number; method: DepositMethod | null;
  method_id?: string | null; method_name?: string | null;
  state: 'pending' | 'succeeded' | 'failed' | 'cancelled' | 'refunded'; is_first: boolean; created_at: string; reviewed_at: string | null; refunded_at?: string | null };
export type BonusWager = { id: string; bonus_coins: number; multiplier_hundredths: number;
  required_coins: number; played_coins: number; created_at: string };
export type WagerProgress = { required: number; played: number };
export type Player = { balance: number; bonusBalance: number; wagers: BonusWager[]; wagerProgress: WagerProgress;
  inventory: InventoryItem[]; ledger: Ledger[]; rounds: Round[]; deposits: Deposit[] };
export type WithdrawalIssue = 'account_blocked' | 'withdrawal_blocked' | 'wager_incomplete' | 'bonus_not_withdrawable' | 'insufficient_funds';
export type WithdrawalStatus = AccountRestrictions & { balance: number; bonusBalance: number; regularBalance: number;
  wagerRemaining: number; available: number; amount: number | null; eligible: boolean; issues: WithdrawalIssue[] };
export type PublicRound = { item: Item; chance: number; won: boolean };
export type Snapshot = { brand: Brand; demo: boolean; me: Actor | null; catalog: Item[]; recentRounds: PublicRound[]; player: Player | null };
export type RestrictionRecord = { reason: string; actor: string };
export type AdminPlayer = Player & {
  account: Actor & { attribution: Record<string, string>; created_at: string; last_seen_at: string };
  restrictions: { ban: RestrictionRecord | null; withdrawal: RestrictionRecord | null };
};
export type FtdDelivery = {
  eventId: string | null;
  deliveries: { destination: 'ads' | 'analytics' | 'keitaro' | 'control_center'; status: string; attempts: number;
    last_attempt_at: string | null; sent_at: string | null; last_error: string | null }[];
};

export type AdminSnapshot = {
  counts: { users: number; today: number; deposits: number; ftd: number; volume: number; games: number };
  trend: { day: string; volume: number; deposits: number }[];
  users: (Actor & { balance: number; source: string | null; created_at: string })[];
  ledger: (Ledger & { name: string; user_id: string })[];
  deposits: (Deposit & { name: string; provider: string })[];
  rounds: (Round & { name: string })[];
  audit: { id: string; action: string; reason: string; created_at: string; actor: string; target: string | null }[];
  catalog: Item[];
  deliveries: { destination: string; status: string; total: number }[];
  sources: { source: string; registrations: number; ftd: number }[];
  subFields: string[];
};

// Replace this isolated ruleset when the product owner supplies the final game math.
const ruleVersion = 'sandbox-tier-2';
const coinsVersion = 'sandbox-coins-2';
const tierChanceBp = [3000, 2600, 2150, 1700, 1200];
const tierGapFactor = [100, 90, 80, 70, 60];

export function previewUpgrade(source: Item, target: Item) {
  const gap = target.tier - source.tier;
  const ceiling = tierChanceBp[target.tier - 1];
  if (!target.active || !ceiling || gap < 0 || gap >= tierGapFactor.length || target.price <= source.price) return null;
  const chance = Math.floor(source.price * ceiling * tierGapFactor[gap] / (target.price * 100));
  if (chance < 1) return null;
  return {
    chance,
    stake: source.price,
    version: ruleVersion,
    token: [ruleVersion, source.id, source.tier, source.price, target.id, target.tier, target.price].join(':'),
  };
}

export function coinStakeLimits(target: Item) {
  const ceiling = tierChanceBp[target.tier - 1];
  if (!target.active || !ceiling || target.price < 2) return null;
  const min = Math.ceil(target.price / ceiling);
  const max = target.price - 1;
  return { min, max, initial: Math.min(max, Math.max(min, Math.ceil(target.price / 2))) };
}

export function previewCoinUpgrade(target: Item, stake: number) {
  const limits = coinStakeLimits(target);
  if (!limits || !Number.isInteger(stake) || stake < limits.min || stake > limits.max) return null;
  return {
    chance: Math.floor(stake * tierChanceBp[target.tier - 1] / target.price),
    stake,
    version: coinsVersion,
    token: [coinsVersion, target.id, target.tier, target.price, stake].join(':'),
  };
}
