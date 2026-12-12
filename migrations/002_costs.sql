ALTER TABLE settings ADD COLUMN IF NOT EXISTS default_swap_fee_pct double precision NOT NULL DEFAULT 0.005;
ALTER TABLE settings ADD COLUMN IF NOT EXISTS base_fee_lamports integer NOT NULL DEFAULT 5000;
ALTER TABLE settings ADD COLUMN IF NOT EXISTS priority_fee_lamports integer NOT NULL DEFAULT 50000;
ALTER TABLE settings ADD COLUMN IF NOT EXISTS platform_fee_pct double precision NOT NULL DEFAULT 0;
ALTER TABLE settings ADD COLUMN IF NOT EXISTS max_round_trip_pct double precision NOT NULL DEFAULT 0.03;

ALTER TABLE candidates ADD COLUMN IF NOT EXISTS swap_fee_pct double precision;

ALTER TABLE positions ADD COLUMN IF NOT EXISTS entry_mid double precision;
ALTER TABLE positions ADD COLUMN IF NOT EXISTS liquidity_usd double precision NOT NULL DEFAULT 0;
ALTER TABLE positions ADD COLUMN IF NOT EXISTS swap_fee_pct double precision NOT NULL DEFAULT 0.005;
ALTER TABLE positions ADD COLUMN IF NOT EXISTS platform_fee_pct double precision NOT NULL DEFAULT 0;
ALTER TABLE positions ADD COLUMN IF NOT EXISTS network_fee_usd double precision NOT NULL DEFAULT 0;
ALTER TABLE positions ADD COLUMN IF NOT EXISTS fees_usd double precision NOT NULL DEFAULT 0;

ALTER TABLE trades ADD COLUMN IF NOT EXISTS fees_usd double precision;
ALTER TABLE trades ADD COLUMN IF NOT EXISTS mid_price double precision;
