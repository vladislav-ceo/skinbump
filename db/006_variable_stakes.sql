ALTER TABLE rounds DROP CONSTRAINT rounds_stake_shape,
  ADD CONSTRAINT rounds_stake_shape CHECK (
    (stake_kind = 'item' AND source_id IS NOT NULL AND source_tier IS NOT NULL) OR
    (stake_kind = 'coins' AND source_id IS NULL AND source_tier IS NULL)
  );
