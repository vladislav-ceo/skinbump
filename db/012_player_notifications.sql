CREATE TABLE player_notifications (
  brand_id text NOT NULL,
  user_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  category text NOT NULL CHECK (category IN ('payment', 'round', 'inventory', 'bonus', 'account', 'system')),
  tone text NOT NULL CHECK (tone IN ('success', 'error', 'warning', 'info', 'pending')),
  title text NOT NULL,
  detail text,
  href text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  read_at timestamptz,
  PRIMARY KEY (brand_id, user_id, id),
  FOREIGN KEY (brand_id, user_id) REFERENCES users
);

CREATE INDEX player_notifications_recent ON player_notifications (brand_id, user_id, created_at DESC, id DESC);
CREATE INDEX player_notifications_unread ON player_notifications (brand_id, user_id, created_at DESC, id DESC) WHERE read_at IS NULL;

INSERT INTO player_notifications (brand_id, user_id, category, tone, title, detail, href, created_at)
SELECT brand_id, user_id, 'payment',
  CASE state WHEN 'pending' THEN 'pending' WHEN 'succeeded' THEN 'success' WHEN 'failed' THEN 'error' ELSE 'info' END,
  CASE state WHEN 'pending' THEN 'Заявка на пополнение принята' WHEN 'succeeded' THEN 'Баланс пополнен'
    WHEN 'failed' THEN 'Пополнение отклонено' WHEN 'cancelled' THEN 'Пополнение отменено' ELSE 'Пополнение возвращено' END,
  CASE state WHEN 'pending' THEN 'Ожидаем подтверждения в админке.' WHEN 'succeeded' THEN '+' || coins || ' Coins зачислено'
    WHEN 'refunded' THEN coins || ' Coins списано при возврате' END,
  '/deposit', COALESCE(refunded_at, reviewed_at, created_at)
FROM deposits;
