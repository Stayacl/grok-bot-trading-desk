CREATE TABLE IF NOT EXISTS settings (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  scan_interval_sec integer NOT NULL DEFAULT 300,
  min_liquidity_usd double precision NOT NULL DEFAULT 30000,
  min_age_hours double precision NOT NULL DEFAULT 1,
  max_age_days double precision NOT NULL DEFAULT 7,
  risk_pct double precision NOT NULL DEFAULT 0.02,
  max_position_pct double precision NOT NULL DEFAULT 0.25,
  stop_loss_pct double precision NOT NULL DEFAULT 0.08,
  take_profit_ladder jsonb NOT NULL DEFAULT '[0.12, 0.25, 0.45]',
  take_profit_fractions jsonb NOT NULL DEFAULT '[0.34, 0.33, 0.33]',
  trailing_activate_pct double precision NOT NULL DEFAULT 0.08,
  trailing_distance_pct double precision NOT NULL DEFAULT 0.06,
  time_stop_sec integer NOT NULL DEFAULT 900,
  slippage_bps integer NOT NULL DEFAULT 100,
  live_enabled boolean NOT NULL DEFAULT false,
  auto_approve boolean NOT NULL DEFAULT false,
  capital_cap_usd double precision NOT NULL DEFAULT 30,
  starting_equity_usd double precision NOT NULL DEFAULT 30,
  max_open_positions integer NOT NULL DEFAULT 1,
  killed boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS bot_state (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  cash_usd double precision NOT NULL DEFAULT 30,
  last_scan_at timestamptz,
  last_price_at timestamptz,
  scanning boolean NOT NULL DEFAULT false,
  pairs_scanned integer NOT NULL DEFAULT 0,
  eligible integer NOT NULL DEFAULT 0,
  validated integer NOT NULL DEFAULT 0,
  blocked integer NOT NULL DEFAULT 0,
  sentiment double precision NOT NULL DEFAULT 0,
  fresh_memes integer NOT NULL DEFAULT 0,
  last_error text,
  wallet_address text,
  sol_balance double precision,
  usdc_balance double precision,
  wallet_checked_at timestamptz
);

CREATE TABLE IF NOT EXISTS cycle_lock (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  owner text,
  until timestamptz
);

CREATE TABLE IF NOT EXISTS candidates (
  mint text PRIMARY KEY,
  symbol text NOT NULL,
  name text,
  pair_address text,
  price_usd double precision,
  liquidity_usd double precision,
  age_hours double precision,
  change_h1 double precision,
  change_h24 double precision,
  volume_h24 double precision,
  decimals integer,
  verdict text,
  verdict_reason text,
  rug_score integer,
  lp_locked_pct double precision,
  top_holder_pct double precision,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS positions (
  id bigserial PRIMARY KEY,
  mode text NOT NULL,
  mint text NOT NULL,
  symbol text NOT NULL,
  pair_address text,
  decimals integer,
  status text NOT NULL,
  entry_price double precision NOT NULL,
  mark_price double precision NOT NULL,
  peak_price double precision NOT NULL,
  size_usd double precision NOT NULL,
  initial_tokens double precision NOT NULL,
  token_amount double precision NOT NULL,
  cost_left double precision NOT NULL,
  stop_price double precision NOT NULL,
  tp_done integer NOT NULL DEFAULT 0,
  realized_pnl double precision NOT NULL DEFAULT 0,
  opened_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  exit_price double precision,
  close_reason text,
  signature text,
  manage_after timestamptz
);

CREATE TABLE IF NOT EXISTS trades (
  id bigserial PRIMARY KEY,
  position_id bigint,
  mode text NOT NULL,
  side text NOT NULL,
  mint text NOT NULL,
  symbol text NOT NULL,
  price double precision NOT NULL,
  size_usd double precision NOT NULL,
  pnl_usd double precision,
  reason text,
  signature text,
  at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS logs (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  level text NOT NULL,
  action text NOT NULL,
  symbol text,
  message text NOT NULL,
  size_usd double precision,
  pnl_usd double precision
);

CREATE TABLE IF NOT EXISTS pending_orders (
  id bigserial PRIMARY KEY,
  position_id bigint,
  status text NOT NULL,
  side text NOT NULL,
  mint text NOT NULL,
  symbol text NOT NULL,
  pair_address text,
  decimals integer,
  size_usd double precision NOT NULL,
  token_amount double precision,
  price_usd double precision NOT NULL,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  signature text,
  error text
);

CREATE TABLE IF NOT EXISTS equity_points (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  equity_usd double precision NOT NULL,
  cash_usd double precision NOT NULL
);

CREATE TABLE IF NOT EXISTS price_ticks (
  id bigserial PRIMARY KEY,
  mint text NOT NULL,
  price double precision NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS logs_at_idx ON logs (at DESC);
CREATE INDEX IF NOT EXISTS trades_at_idx ON trades (at DESC);
CREATE INDEX IF NOT EXISTS price_ticks_mint_idx ON price_ticks (mint, at DESC);
CREATE INDEX IF NOT EXISTS positions_status_idx ON positions (status);

INSERT INTO settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
INSERT INTO bot_state (id, cash_usd) VALUES (1, 30) ON CONFLICT (id) DO NOTHING;
INSERT INTO cycle_lock (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
