import { planExit, priceForNet } from "./costs";
import { ensureDb, query } from "./db";
import { DEFAULT_SETTINGS, type Settings } from "./logic";
import { loadSettings } from "./engine";
import { secretFlags } from "./wallet";

export type DeskPayload = {
  ok: boolean;
  error: string | null;
  killed: boolean;
  mode: "paper" | "live";
  liveReady: { wallet: boolean; rpc: boolean };
  wallet: { address: string | null; sol: number | null; usdc: number | null };
  equity: number;
  cash: number;
  startEquity: number;
  pnlPct: number;
  tradeCount: number;
  wins: number;
  losses: number;
  winRate: number;
  bestTrade: number;
  totalFees: number;
  stats: { scanned: number; eligible: number; validated: number; blocked: number; sentiment: number; fresh: number };
  wheel: { symbol: string; verdict: string; changeH1: number }[];
  signal: { symbol: string; mint: string; price: number; changeH1: number; reason: string; ageSec: number | null } | null;
  position: {
    id: string;
    mode: string;
    symbol: string;
    mint: string;
    pair: string | null;
    entry: number;
    mark: number;
    size: number;
    pnl: number;
    pnlPct: number;
    fees: number;
    breakeven: number;
    fill: number;
    openedAt: string;
  } | null;
  logs: { at: string; action: string; symbol: string | null; message: string; size: number | null; pnl: number | null }[];
  pending: { id: string; side: string; symbol: string; size: number; price: number; reason: string; ageSec: number }[];
  settings: Settings;
  scanning: boolean;
  lastScanAt: string | null;
  lastError: string | null;
};

function n(value: unknown): number {
  const x = Number(value);
  return Number.isFinite(x) ? x : 0;
}

function liveReady() {
  const flags = secretFlags();
  return { wallet: flags.walletPresent, rpc: flags.rpcPresent };
}

export function emptyDesk(error: string): DeskPayload {
  return {
    ok: false,
    error,
    killed: false,
    mode: "paper",
    liveReady: liveReady(),
    wallet: { address: null, sol: null, usdc: null },
    equity: 10_000,
    cash: 10_000,
    startEquity: 10_000,
    pnlPct: 0,
    tradeCount: 0,
    wins: 0,
    losses: 0,
    winRate: 0,
    bestTrade: 0,
    totalFees: 0,
    stats: { scanned: 0, eligible: 0, validated: 0, blocked: 0, sentiment: 0, fresh: 0 },
    wheel: [],
    signal: null,
    position: null,
    logs: [],
    pending: [],
    settings: DEFAULT_SETTINGS,
    scanning: false,
    lastScanAt: null,
    lastError: error,
  };
}

export async function loadDesk(): Promise<DeskPayload> {
  try {
    await ensureDb();
  } catch (error) {
    return emptyDesk(error instanceof Error ? error.message : "base indisponible");
  }
  const settings = await loadSettings();
  const state = await query(`SELECT * FROM bot_state WHERE id = 1`);
  const row = state.rows[0] ?? {};
  const cash = n(row.cash_usd);
  const openPaper = await query(`SELECT * FROM positions WHERE status = 'open' AND mode = 'paper'`);
  let marked = 0;
  for (const item of openPaper.rows) {
    const exit = planExit({
      mid: n(item.mark_price),
      tokens: n(item.token_amount),
      cost: n(item.cost_left),
      liquidityUsd: n(item.liquidity_usd),
      swapFeePct: item.swap_fee_pct == null ? settings.defaultSwapFeePct : n(item.swap_fee_pct),
      platformFeePct: n(item.platform_fee_pct),
      networkFeeUsd: n(item.network_fee_usd),
    });
    marked += Math.max(0, exit.proceeds);
  }
  const equity = cash + marked;
  const feeSum = await query(`SELECT COALESCE(SUM(fees_usd), 0) AS v FROM trades`);
  const start = settings.startingEquityUsd || 10_000;
  const statsQ = await query(
    `SELECT
       COUNT(*) FILTER (WHERE side = 'BUY') AS buys,
       COUNT(*) FILTER (WHERE side = 'SELL' AND pnl_usd > 0) AS wins,
       COUNT(*) FILTER (WHERE side = 'SELL' AND pnl_usd <= 0) AS losses,
       COALESCE(MAX(pnl_usd), 0) AS best
     FROM trades`,
  );
  const buys = n(statsQ.rows[0]?.buys);
  const wins = n(statsQ.rows[0]?.wins);
  const losses = n(statsQ.rows[0]?.losses);
  const wheelQ = await query(
    `SELECT symbol, verdict, change_h1 FROM candidates
     WHERE updated_at > now() - interval '30 minutes' AND verdict <> 'IGNORÉ'
     ORDER BY liquidity_usd DESC NULLS LAST LIMIT 12`,
  );
  const signalQ = await query(
    `SELECT symbol, mint, price_usd, change_h1, verdict_reason, updated_at FROM candidates
     WHERE verdict = 'VALIDÉ' AND updated_at > now() - interval '30 minutes'
     ORDER BY change_h1 DESC NULLS LAST LIMIT 1`,
  );
  const posQ = await query(
    `SELECT id, mode, symbol, mint, pair_address, entry_price, entry_mid, mark_price, cost_left, token_amount, opened_at,
            liquidity_usd, swap_fee_pct, platform_fee_pct, network_fee_usd, fees_usd
     FROM positions WHERE status = 'open'
     ORDER BY CASE WHEN mode = 'live' THEN 0 ELSE 1 END, opened_at DESC LIMIT 1`,
  );
  const logsQ = await query(
    `SELECT at, action, symbol, message, size_usd, pnl_usd FROM logs ORDER BY id DESC LIMIT 18`,
  );
  const pendingQ = await query(
    `SELECT id, side, symbol, size_usd, price_usd, reason, created_at FROM pending_orders WHERE status = 'pending' ORDER BY id ASC`,
  );
  const sig = signalQ.rows[0];
  const pos = posQ.rows[0];
  const entry = pos ? n(pos.entry_price) : 0;
  const mark = pos ? n(pos.mark_price) : 0;
  const cost = pos ? n(pos.cost_left) : 0;
  const tokens = pos ? n(pos.token_amount) : 0;
  const exitInput = pos
    ? {
        tokens,
        cost,
        liquidityUsd: n(pos.liquidity_usd),
        swapFeePct: pos.swap_fee_pct == null ? settings.defaultSwapFeePct : n(pos.swap_fee_pct),
        platformFeePct: n(pos.platform_fee_pct),
        networkFeeUsd: n(pos.network_fee_usd),
      }
    : null;
  const markedExit = exitInput && mark > 0 ? planExit({ ...exitInput, mid: mark }) : null;
  const pnl = markedExit ? markedExit.pnl : 0;
  const breakeven = exitInput && tokens > 0 ? priceForNet(exitInput, 0) : 0;
  return {
    ok: true,
    error: null,
    killed: settings.killed,
    mode: settings.liveEnabled ? "live" : "paper",
    liveReady: liveReady(),
    wallet: {
      address: row.wallet_address ? String(row.wallet_address) : null,
      sol: row.sol_balance == null ? null : n(row.sol_balance),
      usdc: row.usdc_balance == null ? null : n(row.usdc_balance),
    },
    equity,
    cash,
    startEquity: start,
    pnlPct: start > 0 ? (equity / start - 1) * 100 : 0,
    tradeCount: buys,
    wins,
    losses,
    winRate: wins + losses > 0 ? wins / (wins + losses) : 0,
    bestTrade: n(statsQ.rows[0]?.best),
    totalFees: n(feeSum.rows[0]?.v),
    stats: {
      scanned: n(row.pairs_scanned),
      eligible: n(row.eligible),
      validated: n(row.validated),
      blocked: n(row.blocked),
      sentiment: n(row.sentiment),
      fresh: n(row.fresh_memes),
    },
    wheel: wheelQ.rows.map((item) => ({
      symbol: String(item.symbol),
      verdict: String(item.verdict),
      changeH1: n(item.change_h1),
    })),
    signal: sig
      ? {
          symbol: String(sig.symbol),
          mint: String(sig.mint),
          price: n(sig.price_usd),
          changeH1: n(sig.change_h1),
          reason: String(sig.verdict_reason ?? ""),
          ageSec: sig.updated_at ? (Date.now() - new Date(String(sig.updated_at)).getTime()) / 1000 : null,
        }
      : null,
    position: pos
      ? {
          id: String(pos.id),
          mode: String(pos.mode),
          symbol: String(pos.symbol),
          mint: String(pos.mint),
          pair: pos.pair_address ? String(pos.pair_address) : null,
          entry,
          mark,
          size: cost,
          pnl,
          pnlPct: cost > 0 ? (pnl / cost) * 100 : 0,
          fees: n(pos.fees_usd),
          breakeven,
          fill: entry,
          openedAt: String(pos.opened_at),
        }
      : null,
    logs: logsQ.rows.reverse().map((item) => ({
      at: new Date(String(item.at)).toISOString(),
      action: String(item.action),
      symbol: item.symbol ? String(item.symbol) : null,
      message: String(item.message),
      size: item.size_usd == null ? null : n(item.size_usd),
      pnl: item.pnl_usd == null ? null : n(item.pnl_usd),
    })),
    pending: pendingQ.rows.map((item) => ({
      id: String(item.id),
      side: String(item.side),
      symbol: String(item.symbol),
      size: n(item.size_usd),
      price: n(item.price_usd),
      reason: String(item.reason ?? ""),
      ageSec: (Date.now() - new Date(String(item.created_at)).getTime()) / 1000,
    })),
    settings,
    scanning: row.scanning === true,
    lastScanAt: row.last_scan_at ? new Date(String(row.last_scan_at)).toISOString() : null,
    lastError: row.last_error ? String(row.last_error) : null,
  };
}
