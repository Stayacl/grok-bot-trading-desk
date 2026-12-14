import { planExit, priceForNet } from "./costs";
import { ensureDb, query } from "./db";
import { tradeView } from "./levels";
import { DEFAULT_SETTINGS, type Settings } from "./logic";
import { loadSettings } from "./engine";
import { reconcilePnl } from "./pnl";
import { coinNumber, scoreCandidate, type ScoreCheck } from "./score";
import { summarizePerformance, type Perf } from "./strategy";
import { quoteHeld, type MarkQuote } from "./scanner";
import { secretFlags } from "./wallet";

export type OpenPosition = {
  id: string;
  mode: string;
  symbol: string;
  mint: string;
  pair: string | null;
  entry: number;
  mark: number;
  size: number;
  value: number;
  pnl: number;
  pnlPct: number;
  fees: number;
  breakeven: number;
  fill: number;
  openedAt: string;
  heldSec: number;
  stop: number;
  initialStop: number;
  tp1: number;
  trailStop: number | null;
  beActive: boolean;
  partialDone: boolean;
  r: number;
  takeProfits: number[];
  priceAgeSec: number | null;
  priceSource: "dex" | "cache" | "gecko" | "last";
  stale: boolean;
};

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
  realizedPnl: number;
  unrealizedPnl: number;
  totalPnl: number;
  openExposure: number;
  pnlPct: number;
  equityCurve: { t: number; equity: number }[];
  tradeCount: number;
  wins: number;
  losses: number;
  winRate: number;
  bestTrade: number;
  totalFees: number;
  stats: { scanned: number; eligible: number; validated: number; blocked: number; sentiment: number; fresh: number };
  board: {
    symbol: string;
    mint: string;
    pair: string | null;
    price: number;
    number: string;
    score: number;
    buy: boolean;
    reason: string;
    checks: ScoreCheck[];
  }[];
  signal: { symbol: string; mint: string; price: number; changeH1: number; reason: string; ageSec: number | null } | null;
  positions: OpenPosition[];
  position: OpenPosition | null;
  logs: { at: string; action: string; symbol: string | null; message: string; size: number | null; pnl: number | null }[];
  feed: { at: string; action: string; symbol: string | null; message: string; pnl: number | null; count: number }[];
  closed: { symbol: string; pnl: number; at: string; reason: string }[];
  avgHoldSec: number | null;
  pending: { id: string; side: string; symbol: string; size: number; price: number; reason: string; ageSec: number }[];
  settings: Settings;
  scanning: boolean;
  lastScanAt: string | null;
  lastError: string | null;
  regime: "RISK-ON" | "RISK-SOFT" | "RISK-OFF" | "—";
  performance: Perf;
  tiers: { probe: Perf; full: Perf };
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
    realizedPnl: 0,
    unrealizedPnl: 0,
    totalPnl: 0,
    openExposure: 0,
    pnlPct: 0,
    equityCurve: [],
    tradeCount: 0,
    wins: 0,
    losses: 0,
    winRate: 0,
    bestTrade: 0,
    totalFees: 0,
    stats: { scanned: 0, eligible: 0, validated: 0, blocked: 0, sentiment: 0, fresh: 0 },
    board: [],
    signal: null,
    positions: [],
    position: null,
    logs: [],
    feed: [],
    closed: [],
    avgHoldSec: null,
    pending: [],
    settings: DEFAULT_SETTINGS,
    scanning: false,
    lastScanAt: null,
    lastError: error,
    regime: "—",
    performance: emptyPerf(),
    tiers: { probe: emptyPerf(), full: emptyPerf() },
  };
}

function emptyPerf(): Perf {
  return {
    trades: 0, wins: 0, losses: 0, winRate: 0, avgWin: 0, avgLoss: 0, payoff: 0,
    expectancyUsd: 0, expectancyR: 0, profitFactor: 0, maxDrawdown: 0, fees: 0, dailyPnl: 0, gapSlippage: 0,
  };
}

function markPosition(item: Record<string, unknown>, settings: Settings, quote: MarkQuote | null, now: number): OpenPosition {
  const stored = n(item.mark_price);
  const mark = quote && quote.price > 0 ? quote.price : stored;
  const tokens = n(item.token_amount);
  const cost = n(item.cost_left);
  const exitInput = {
    tokens,
    cost,
    liquidityUsd: n(item.liquidity_usd),
    swapFeePct: item.swap_fee_pct == null ? settings.defaultSwapFeePct : n(item.swap_fee_pct),
    platformFeePct: n(item.platform_fee_pct),
    networkFeeUsd: n(item.network_fee_usd),
  };
  const exit = mark > 0 && tokens > 0 ? planExit({ ...exitInput, mid: mark }) : null;
  const pnl = exit ? exit.pnl : 0;
  const openedMs = item.opened_at ? new Date(String(item.opened_at)).getTime() : now;
  const done = n(item.tp_done);
  const takeProfits = settings.takeProfitLadder.slice(done).map((rung) => priceForNet(exitInput, rung)).filter((price) => price > 0);
  const levels = tradeView({
    entry: n(item.entry_price),
    initialStop: n(item.initial_stop),
    stop: n(item.stop_price),
    tpDone: done,
    sizeUsd: n(item.size_usd),
    realized: n(item.realized_pnl),
    unrealized: pnl,
    stopLossPct: settings.stopLossPct || 0.06,
    exit: exitInput,
  });
  const ageSec = quote ? Math.max(0, (now - quote.at) / 1000) : null;
  const value = exit ? exit.proceeds : cost;
  return {
    id: String(item.id),
    mode: String(item.mode),
    symbol: String(item.symbol),
    mint: String(item.mint),
    pair: item.pair_address ? String(item.pair_address) : null,
    entry: n(item.entry_price),
    mark,
    size: cost,
    value,
    pnl,
    pnlPct: cost > 0 ? (pnl / cost) * 100 : 0,
    fees: n(item.fees_usd),
    breakeven: tokens > 0 ? priceForNet(exitInput, 0) : 0,
    fill: n(item.entry_price),
    openedAt: new Date(openedMs).toISOString(),
    heldSec: Math.max(0, (now - openedMs) / 1000),
    stop: levels.stop,
    initialStop: levels.initialStop,
    tp1: levels.tp1,
    trailStop: levels.trailStop,
    beActive: levels.beActive,
    partialDone: levels.partialDone,
    r: levels.r,
    takeProfits,
    priceAgeSec: ageSec,
    priceSource: quote?.source ?? "last",
    stale: ageSec == null || ageSec > 120,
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
  const openRows = await query(
    `SELECT id, mode, symbol, mint, pair_address, entry_price, entry_mid, mark_price, size_usd, cost_left, token_amount, opened_at,
            stop_price, initial_stop, tp_done, realized_pnl, liquidity_usd, swap_fee_pct, platform_fee_pct, network_fee_usd, fees_usd
     FROM positions WHERE status = 'open'
     ORDER BY opened_at ASC`,
  );
  const quotes = await quoteHeld(openRows.rows.map((item) => ({ mint: String(item.mint), pair: item.pair_address ? String(item.pair_address) : null }))).catch(
    () => new Map<string, MarkQuote>(),
  );
  const now = Date.now();
  for (const item of openRows.rows) {
    const quote = quotes.get(String(item.mint));
    if (!quote) continue;
    item.mark_price = quote.price;
    if (quote.pair) item.pair_address = quote.pair;
    await query(`UPDATE positions SET mark_price = $2 WHERE id = $1`, [item.id, quote.price]).catch(() => undefined);
  }
  const positions: OpenPosition[] = openRows.rows.map((item) => markPosition(item, settings, quotes.get(String(item.mint).trim()) ?? null, now));
  const start = settings.startingEquityUsd || 10_000;
  const pnl = reconcilePnl({
    cash,
    startEquity: start,
    open: positions.map((item) => ({ cost: item.size, value: item.value })),
  });
  const feeSum = await query(`SELECT COALESCE(SUM(fees_usd), 0) AS v FROM trades`);
  const sellQ = await query(`SELECT mint, pnl_usd, size_usd, fees_usd, at, reason FROM trades WHERE side = 'SELL' ORDER BY at ASC LIMIT 400`);
  const buyQ = await query(`SELECT mint, at, reason FROM trades WHERE side = 'BUY' ORDER BY at ASC LIMIT 400`);
  const resetAt = row.reset_at ? new Date(String(row.reset_at)).getTime() : 0;
  const buysByMint = new Map<string, { at: number; probe: boolean }[]>();
  for (const item of buyQ.rows) {
    const mint = String(item.mint ?? "");
    const list = buysByMint.get(mint) ?? [];
    list.push({ at: new Date(String(item.at)).getTime(), probe: /probe/i.test(String(item.reason ?? "")) });
    buysByMint.set(mint, list);
  }
  const sellRows = sellQ.rows
    .map((item) => {
      const at = new Date(String(item.at)).getTime();
      const mint = String(item.mint ?? "");
      const buys = buysByMint.get(mint) ?? [];
      let probe = false;
      for (const buy of buys) if (buy.at <= at) probe = buy.probe;
      return {
        pnl: n(item.pnl_usd),
        risk: Math.max(1, n(item.size_usd) * (settings.stopLossPct || 0.06)),
        at,
        fees: n(item.fees_usd),
        gapUsd: Number(/gapusd=([0-9.]+)/.exec(String(item.reason ?? ""))?.[1] ?? 0),
        probe,
      };
    })
    .filter((item) => !resetAt || item.at >= resetAt);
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
  const boardQ = await query(
    `SELECT symbol, mint, pair_address, price_usd, liquidity_usd, age_hours, change_h1, change_h24, volume_h24, verdict, verdict_reason, rug_score, lp_locked_pct, top_holder_pct
     FROM candidates
     WHERE updated_at > now() - interval '30 minutes' AND verdict <> 'IGNORÉ'
     ORDER BY updated_at DESC LIMIT 8`,
  );
  const signalQ = await query(
    `SELECT symbol, mint, price_usd, change_h1, verdict_reason, updated_at FROM candidates
     WHERE verdict = 'VALIDÉ' AND updated_at > now() - interval '30 minutes'
     ORDER BY change_h1 DESC NULLS LAST LIMIT 1`,
  );
  const curveQ = await query(`SELECT at, equity_usd FROM equity_points ORDER BY id ASC LIMIT 160`);
  const logsQ = await query(
    `SELECT at, action, symbol, message, size_usd, pnl_usd FROM logs ORDER BY id DESC LIMIT 60`,
  );
  const closedQ = await query(
    `SELECT symbol, pnl_usd, at, reason FROM trades WHERE side = 'SELL' ORDER BY id DESC LIMIT 12`,
  );
  const pendingQ = await query(
    `SELECT id, side, symbol, size_usd, price_usd, reason, created_at FROM pending_orders WHERE status = 'pending' ORDER BY id ASC`,
  );
  const sig = signalQ.rows[0];
  const equityCurve = curveQ.rows.map((item) => ({
    t: new Date(String(item.at)).getTime(),
    equity: n(item.equity_usd),
  }));
  equityCurve.push({ t: now, equity: pnl.equity });
  const lastCurve = curveQ.rows.at(-1);
  const lastCurveAt = lastCurve ? new Date(String(lastCurve.at)).getTime() : 0;
  if (now - lastCurveAt > 15_000) {
    await query(`INSERT INTO equity_points (equity_usd, cash_usd) VALUES ($1, $2)`, [pnl.equity, cash]).catch(() => undefined);
  }
  const position = positions[0] ?? null;
  const chronological = [...logsQ.rows].reverse();
  const feed: DeskPayload["feed"] = [];
  for (const item of chronological) {
    const action = String(item.action);
    const symbol = item.symbol ? String(item.symbol) : null;
    const message = String(item.message);
    const pnl = item.pnl_usd == null ? null : n(item.pnl_usd);
    const at = new Date(String(item.at)).toISOString();
    const reason = message.replace(/^skip\s+\S+:\s*/, "");
    const prev = feed[feed.length - 1];
    const sameSkip = prev && prev.action === "SKIP" && action === "SKIP" && prev.message.replace(/^skip\s+\S+:\s*/, "") === reason;
    if (sameSkip && prev) {
      prev.count += 1;
      prev.at = at;
      prev.symbol = null;
      prev.message = reason;
      prev.pnl = pnl ?? prev.pnl;
    } else if (prev && prev.action === action && prev.message === message && prev.symbol === symbol) {
      prev.count += 1;
      prev.at = at;
      prev.pnl = pnl ?? prev.pnl;
    } else {
      feed.push({ at, action, symbol, message, pnl, count: 1 });
    }
  }
  feed.reverse();
  const avgHoldSec = positions.length > 0 ? positions.reduce((sum, item) => sum + item.heldSec, 0) / positions.length : null;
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
    equity: pnl.equity,
    cash,
    startEquity: start,
    realizedPnl: pnl.realizedPnl,
    unrealizedPnl: pnl.unrealizedPnl,
    totalPnl: pnl.totalPnl,
    openExposure: pnl.openExposure,
    pnlPct: start > 0 ? (pnl.equity / start - 1) * 100 : 0,
    equityCurve,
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
    board: boardQ.rows
      .map((item) => {
        const scored = scoreCandidate(item, settings.maxAgeDays, settings.buyScoreMin);
        const mint = String(item.mint ?? "");
        return {
          symbol: String(item.symbol),
          mint,
          pair: item.pair_address ? String(item.pair_address) : null,
          price: n(item.price_usd),
          number: coinNumber(mint || String(item.symbol)),
          score: scored.score,
          buy: scored.buy,
          reason: scored.reason,
          checks: scored.checks,
        };
      })
      .sort((a, b) => b.score - a.score),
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
    positions,
    position,
    logs: chronological.map((item) => ({
      at: new Date(String(item.at)).toISOString(),
      action: String(item.action),
      symbol: item.symbol ? String(item.symbol) : null,
      message: String(item.message),
      size: item.size_usd == null ? null : n(item.size_usd),
      pnl: item.pnl_usd == null ? null : n(item.pnl_usd),
    })),
    feed,
    closed: closedQ.rows.map((item) => ({
      symbol: String(item.symbol),
      pnl: n(item.pnl_usd),
      at: new Date(String(item.at)).toISOString(),
      reason: String(item.reason ?? ""),
    })),
    avgHoldSec,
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
    regime: row.regime === "RISK-ON" || row.regime === "RISK-SOFT" || row.regime === "RISK-OFF" ? row.regime : "—",
    performance: summarizePerformance({
      sells: sellRows,
      equity: equityCurve.map((point) => ({ equity: point.equity })),
      startEquity: start,
      now,
    }),
    tiers: {
      probe: summarizePerformance({ sells: sellRows.filter((item) => item.probe), equity: equityCurve.map((point) => ({ equity: point.equity })), startEquity: start, now }),
      full: summarizePerformance({ sells: sellRows.filter((item) => !item.probe), equity: equityCurve.map((point) => ({ equity: point.equity })), startEquity: start, now }),
    },
  };
}
