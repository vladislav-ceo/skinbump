INSERT INTO brands (id, label, game) VALUES ('skinup', 'SkinUp', 'Rust'), ('forge-test', 'Forge Lab', 'Тестовая игра');

INSERT INTO items (brand_id, id, label, kind, tier, price)
SELECT brands.id, sample.id, sample.label, sample.kind, sample.tier, sample.price
FROM brands CROSS JOIN (VALUES
  ('field-kit', 'Полевой комплект', 'component', 1, 120),
  ('repair-tool', 'Инструмент механика', 'tool', 1, 175),
  ('scout-vest', 'Жилет разведчика', 'armor', 2, 290),
  ('signal-core', 'Сигнальное ядро', 'component', 2, 360),
  ('forge-hammer', 'Молот кузнеца', 'tool', 3, 580),
  ('night-guard', 'Доспех дозорного', 'armor', 3, 790),
  ('ember-relic', 'Реликт «Уголь»', 'relic', 4, 1240),
  ('vault-core', 'Ядро хранилища', 'relic', 5, 2800)
) AS sample(id, label, kind, tier, price);

UPDATE items SET label = 'Синтетический модуль' WHERE brand_id = 'forge-test' AND id = 'field-kit';
