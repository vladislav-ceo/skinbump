ALTER TABLE users ADD COLUMN withdrawal_blocked_at timestamptz;

ALTER TABLE wallets ADD COLUMN bonus_balance integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT wallets_bonus_balance_range CHECK (bonus_balance BETWEEN 0 AND balance);

ALTER TABLE coins_ledger ADD COLUMN bonus_delta integer NOT NULL DEFAULT 0;

CREATE TABLE bonus_wagers (
  brand_id text NOT NULL,
  id uuid NOT NULL,
  user_id uuid NOT NULL,
  bonus_coins integer NOT NULL CHECK (bonus_coins > 0),
  multiplier_hundredths integer NOT NULL CHECK (multiplier_hundredths BETWEEN 0 AND 10000),
  required_coins bigint GENERATED ALWAYS AS ((bonus_coins::bigint * multiplier_hundredths + 99) / 100) STORED,
  played_coins bigint NOT NULL DEFAULT 0 CHECK (played_coins >= 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (brand_id, id),
  FOREIGN KEY (brand_id, user_id) REFERENCES wallets
);
CREATE INDEX bonus_wagers_by_user ON bonus_wagers (brand_id, user_id, created_at, id);

-- Existing grants had no wagering terms. Keep those grants at x0 unless an administrator edits them.
INSERT INTO bonus_wagers (brand_id, id, user_id, bonus_coins, multiplier_hundredths, created_at, updated_at)
SELECT brand_id, reference_id, user_id, amount, 0, created_at, created_at FROM coins_ledger WHERE kind = 'bonus';

-- Replay old balance entries so spent bonuses are not restored by a later regular credit.
DO $$
DECLARE owner record; entry record; bonus integer; before_entry integer;
BEGIN
  FOR owner IN SELECT DISTINCT brand_id, user_id FROM coins_ledger WHERE kind = 'bonus' LOOP
    bonus := 0;
    FOR entry IN
      SELECT id, kind, amount, balance_after FROM coins_ledger
      WHERE brand_id = owner.brand_id AND user_id = owner.user_id ORDER BY created_at, id
    LOOP
      before_entry := bonus;
      bonus := LEAST(entry.balance_after, CASE entry.kind
        WHEN 'bonus' THEN bonus + entry.amount
        WHEN 'upgrade_stake' THEN GREATEST(0, bonus + entry.amount)
        ELSE bonus END);
      IF bonus <> before_entry THEN
        UPDATE coins_ledger SET bonus_delta = bonus - before_entry WHERE brand_id = owner.brand_id AND id = entry.id;
      END IF;
    END LOOP;
    UPDATE wallets SET bonus_balance = LEAST(balance, bonus) WHERE brand_id = owner.brand_id AND user_id = owner.user_id;
  END LOOP;
END $$;
