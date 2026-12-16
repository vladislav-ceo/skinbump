ALTER TABLE rounds
  ALTER COLUMN source_id DROP NOT NULL,
  ALTER COLUMN source_tier DROP NOT NULL,
  ADD COLUMN stake_kind text NOT NULL DEFAULT 'item',
  ADD CONSTRAINT rounds_target_tier_range CHECK (target_tier BETWEEN 1 AND 5),
  ADD CONSTRAINT rounds_stake_shape CHECK (
    (stake_kind = 'item' AND source_id IS NOT NULL AND source_tier IS NOT NULL) OR
    (stake_kind = 'coins' AND source_id IS NULL AND source_tier IS NULL AND source_price = (target_price + 1) / 2)
  );

ALTER TABLE coins_ledger
  DROP CONSTRAINT coins_ledger_kind_check,
  DROP CONSTRAINT coins_ledger_check,
  ADD CONSTRAINT coins_ledger_kind_check CHECK (kind IN ('deposit', 'refund', 'sell', 'bonus', 'upgrade_stake')),
  ADD CONSTRAINT coins_ledger_amount_sign CHECK (
    (kind IN ('refund', 'upgrade_stake') AND amount < 0) OR
    (kind NOT IN ('refund', 'upgrade_stake') AND amount > 0)
  );
