ALTER TABLE items ADD COLUMN art_index smallint CHECK (art_index BETWEEN 0 AND 35);
ALTER TABLE items DROP CONSTRAINT items_kind_check,
  ADD CONSTRAINT items_kind_check CHECK (kind IN ('component', 'armor', 'tool', 'relic', 'weapon'));

UPDATE items SET active = false, art_index = legacy.art_index
FROM (VALUES ('field-kit', 34), ('repair-tool', 20), ('scout-vest', 23), ('signal-core', 35),
             ('forge-hammer', 21), ('night-guard', 22), ('ember-relic', 31), ('vault-core', 33)) AS legacy(id, art_index)
WHERE items.brand_id = 'skinup' AND items.id = legacy.id;

INSERT INTO items (brand_id, id, label, kind, tier, price, art_index) VALUES
('skinup', 'rust-ak-redline', 'AK-47 Redline', 'weapon', 5, 12800, 0),
('skinup', 'rust-ak-tempered', 'AK-47 Tempered', 'weapon', 5, 9500, 1),
('skinup', 'rust-ak-gold-spirit', 'AK-47 Gold Spirit', 'weapon', 5, 11200, 2),
('skinup', 'rust-lr300-arctic', 'LR-300 Arctic', 'weapon', 3, 5600, 3),
('skinup', 'rust-thompson-glory', 'Thompson Glory', 'weapon', 3, 4900, 4),
('skinup', 'rust-mp5-neon', 'MP5A4 Neon', 'weapon', 3, 4200, 5),
('skinup', 'rust-custom-smg-toxic', 'Custom SMG Toxic', 'weapon', 2, 3600, 6),
('skinup', 'rust-semi-rifle-carbon', 'Semi Rifle Carbon', 'weapon', 3, 5900, 7),
('skinup', 'rust-bolt-action-frost', 'Bolt Action Frost', 'weapon', 4, 7400, 8),
('skinup', 'rust-l96-sniper-camo', 'L96 Sniper Camo', 'weapon', 5, 9800, 9),
('skinup', 'rust-m39-desert', 'M39 Rifle Desert', 'weapon', 4, 6700, 10),
('skinup', 'rust-pump-shotgun-ember', 'Pump Shotgun Ember', 'weapon', 3, 4200, 11),
('skinup', 'rust-double-barrel-burn', 'Double Barrel Burn', 'weapon', 2, 3900, 12),
('skinup', 'rust-python-copper', 'Python Revolver Copper', 'weapon', 2, 2900, 13),
('skinup', 'rust-revolver-rusted', 'Revolver Rusted', 'weapon', 1, 1600, 14),
('skinup', 'rust-semi-pistol-black', 'Semi Pistol Black', 'weapon', 1, 1200, 15),
('skinup', 'rust-rocket-launcher-hazard', 'Rocket Launcher Hazard', 'weapon', 4, 7900, 16),
('skinup', 'rust-flamethrower-blaze', 'Flamethrower Blaze', 'weapon', 4, 6500, 17),
('skinup', 'rust-chainsaw-industrial', 'Chainsaw Industrial', 'tool', 3, 5200, 18),
('skinup', 'rust-pickaxe-steel', 'Pickaxe Steel', 'tool', 1, 1100, 19),
('skinup', 'rust-hatchet-rusty', 'Hatchet Rusty', 'tool', 1, 950, 20),
('skinup', 'rust-salvaged-hammer-iron', 'Salvaged Hammer Iron', 'tool', 1, 1300, 21),
('skinup', 'rust-metal-facemask-crimson', 'Metal Facemask Crimson', 'armor', 4, 8400, 22),
('skinup', 'rust-metal-chest-plate', 'Metal Chest Plate', 'armor', 3, 5400, 23),
('skinup', 'rust-road-sign-kilt', 'Road Sign Kilt', 'armor', 2, 2700, 24),
('skinup', 'rust-hoodie-red', 'Hoodie Red', 'armor', 1, 1250, 25),
('skinup', 'rust-jacket-black', 'Jacket Black', 'armor', 2, 2400, 26),
('skinup', 'rust-pants-tactical', 'Pants Tactical', 'armor', 1, 1800, 27),
('skinup', 'rust-gloves-leather', 'Gloves Leather', 'armor', 1, 1200, 28),
('skinup', 'rust-boots-military', 'Boots Military', 'armor', 1, 1600, 29),
('skinup', 'rust-hazmat-orange', 'Hazmat Suit Orange', 'armor', 4, 6800, 30),
('skinup', 'rust-skull-mask', 'Skull Mask', 'armor', 2, 3400, 31),
('skinup', 'rust-wooden-crate', 'Wooden Crate', 'component', 1, 120, 32),
('skinup', 'rust-elite-crate', 'Elite Crate', 'relic', 2, 3000, 33),
('skinup', 'rust-supply-box', 'Supply Box', 'component', 1, 800, 34),
('skinup', 'rust-furnace-skin', 'Furnace Skin', 'relic', 2, 2200, 35);
