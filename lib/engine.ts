import type { QueryResultRow } from "pg";
import { query, withLock, type Db } from "./db";
import { capNotionalForImpact, describeFees, impactAtNotional, networkFeeUsd, notionalForRisk, planEntry, planExit, roundTripCostPct } from "./costs";
import {
  applySell,
  gapThroughStop,
  managePosition,
  redact,
  type BookPosition,
  type Settings,
} from "./logic";
import { gateFor, previewBuyQuote, publicError, sendSwap } from "./live";
import { scoreCandidate } from "./score";
import { dumpPairCache, fetchCandleRisk, fetchSolPrice, hydratePairCache, quoteHeld, readRegime, scanMarket } from "./scanner";
import { COST_MULTIPLE, GAP_MIN_NOTIONAL, cappedRiskPct, costGate, dailyLossHit, entryTier, expectedRoundTripPct, gapEntryBlock, heatAllows, heatUsd, reentryBlocked, riskSizeUsd, stopPercent, thinPoolSkip } from "./strategy";
import { readWalletView, secretFlags } from "./wallet";

type StateRow = {
  cash_usd: number;
  last_scan_at: string | null;
  last_price_at: string | null;
};

type PosRow = {
  id: string;
  mode: "paper" | "live";
  mint: string;
  symbol: string;
  pair_address: string | null;
  decimals: number | null;
  entry_price: number;
  mark_price: number;
  peak_price: number;
  size_usd: number;
  initial_tokens: number;
  token_amount: number;
  cost_left: number;
  stop_price: number;
  tp_done: number;
  realized_pnl: number;
  opened_at: string;
  manage_after: string | null;
  entry_mid: number | null;
  liquidity_usd: number | null;
  swap_fee_pct: number | null;
  platform_fee_pct: number | null;
  network_fee_usd: number | null;
  fees_usd: number | null;
  initial_stop?: number | null;
};

function n(value: unknown): number {
  const x = typeof value === "number" ? value : Number(value);
  return Number.isFinite(x) ? x : 0;
}

export async function loadSettings(db: Db = { query }): Promise<Settings> {
  const result = await db.query(`SELECT * FROM settings WHERE id = 1`);
  const row = result.rows[0] as QueryResultRow;
  const ladder = Array.isArray(row.take_profit_ladder) ? row.take_profit_ladder.map(n) : JSON.parse(String(row.take_profit_ladder));
  const fractions = Array.isArray(row.take_profit_fractions) ? row.take_profit_fractions.map(n) : JSON.parse(String(row.take_profit_fractions));
  return {
    scanIntervalSec: n(row.scan_interval_sec),
    minLiquidityUsd: n(row.min_liquidity_usd),
    minAgeHours: n(row.min_age_hours),
    maxAgeDays: n(row.max_age_days),
    riskPct: n(row.risk_pct),
    maxPositionPct: n(row.max_position_pct),
    stopLossPct: n(row.stop_loss_pct),
    takeProfitLadder: ladder,
    takeProfitFractions: fractions,
    trailingActivatePct: n(row.trailing_activate_pct),
    trailingDistancePct: n(row.trailing_distance_pct),
    timeStopSec: n(row.time_stop_sec),
    slippageBps: n(row.slippage_bps),
    liveEnabled: process.env.TRADING_MODE === "paper" ? false : row.live_enabled === true,
    autoApprove: row.auto_approve === true,
    capitalCapUsd: n(row.capital_cap_usd),
    startingEquityUsd: n(row.starting_equity_usd) || 10_000,
    maxOpenPositions: n(row.max_open_positions) || 4,
    killed: row.killed === true,
    defaultSwapFeePct: row.default_swap_fee_pct == null ? 0.005 : n(row.default_swap_fee_pct),
    baseFeeLamports: row.base_fee_lamports == null ? 5_000 : n(row.base_fee_lamports),
    priorityFeeLamports: row.priority_fee_lamports == null ? 50_000 : n(row.priority_fee_lamports),
    platformFeePct: row.platform_fee_pct == null ? 0 : n(row.platform_fee_pct),
    maxRoundTripPct: row.max_round_trip_pct == null ? 0.03 : n(row.max_round_trip_pct),
    buyScoreMin: row.buy_score_min == null ? 70 : n(row.buy_score_min),
    resetBook: row.reset_book === true,
  };
}

const recentSkips = new Map<string, number>();
let entrySkips: string[] = [];

async function log(db: Db, action: string, message: string, extra: { symbol?: string; size?: number; pnl?: number; level?: string } = {}) {
  if (action === "SKIP" || action === "SCORE") {
    const key = `${action}|${extra.symbol ?? ""}|${message}`;
    const seen = recentSkips.get(key) ?? 0;
    const windowMs = action === "SCORE" ? 50_000 : message.startsWith("held:") ? 600_000 : 45_000;
    if (Date.now() - seen < windowMs) return;
    recentSkips.set(key, Date.now());
  }
  console.log(`[tick] ${action} ${extra.symbol ? "$" + extra.symbol + " " : ""}${message}`);
  await db.query(
    `INSERT INTO logs (level, action, symbol, message, size_usd, pnl_usd) VALUES ($1,$2,$3,$4,$5,$6)`,
    [extra.level ?? "info", action, extra.symbol ?? null, redact(message).slice(0, 280), extra.size ?? null, extra.pnl ?? null],
  );
}

async function openPositions(db: Db): Promise<PosRow[]> {
  const result = await db.query<PosRow>(`SELECT * FROM positions WHERE status = 'open' ORDER BY opened_at ASC`);
  return result.rows.map((row) => ({
    ...row,
    id: String(row.id),
    entry_price: n(row.entry_price),
    mark_price: n(row.mark_price),
    peak_price: n(row.peak_price),
    size_usd: n(row.size_usd),
    initial_tokens: n(row.initial_tokens),
    token_amount: n(row.token_amount),
    cost_left: n(row.cost_left),
    stop_price: n(row.stop_price),
    tp_done: n(row.tp_done),
    realized_pnl: n(row.realized_pnl),
    decimals: row.decimals == null ? null : n(row.decimals),
    entry_mid: row.entry_mid == null ? n(row.entry_price) : n(row.entry_mid),
    liquidity_usd: n(row.liquidity_usd),
    swap_fee_pct: row.swap_fee_pct == null ? 0.005 : n(row.swap_fee_pct),
    platform_fee_pct: n(row.platform_fee_pct),
    network_fee_usd: n(row.network_fee_usd),
    fees_usd: n(row.fees_usd),
  }));
}

function toBook(row: PosRow): BookPosition {
  return {
    entry: row.entry_price,
    mark: row.mark_price,
    peak: row.peak_price,
    initialTokens: row.initial_tokens,
    tokenAmount: row.token_amount,
    costLeft: row.cost_left,
    stopPrice: row.stop_price,
    initialStop: row.initial_stop == null ? row.stop_price : n(row.initial_stop),
    tpDone: row.tp_done,
    openedAtMs: new Date(row.opened_at).getTime(),
    realized: row.realized_pnl,
    entryMid: row.entry_mid ?? row.entry_price,
    liquidityUsd: row.liquidity_usd ?? 0,
    swapFeePct: row.swap_fee_pct ?? 0.005,
    platformFeePct: row.platform_fee_pct ?? 0,
    networkFeeUsd: row.network_fee_usd ?? 0,
    feesUsd: row.fees_usd ?? 0,
  };
}

async function deployedLive(db: Db): Promise<number> {
  const open = await db.query(`SELECT COALESCE(SUM(cost_left), 0) AS v FROM positions WHERE status = 'open' AND mode = 'live'`);
  const pending = await db.query(
    `SELECT COALESCE(SUM(size_usd), 0) AS v FROM pending_orders WHERE status = 'pending' AND side = 'BUY'`,
  );
  return n(open.rows[0]?.v) + n(pending.rows[0]?.v);
}

async function hasPending(db: Db, positionId: string, side: string): Promise<boolean> {
  const result = await db.query(
    `SELECT 1 FROM pending_orders WHERE position_id = $1 AND side = $2 AND status = 'pending' LIMIT 1`,
    [positionId, side],
  );
  return (result.rowCount ?? 0) > 0;
}

async function paperEquity(db: Db): Promise<{ cash: number; equity: number }> {
  const state = await db.query<StateRow>(`SELECT cash_usd FROM bot_state WHERE id = 1`);
  const cash = n(state.rows[0]?.cash_usd);
  const rows = await openPositions(db);
  let marked = 0;
  for (const row of rows) {
    if (row.mode !== "paper") continue;
    const book = toBook(row);
    const exit = planExit({
      mid: book.mark,
      tokens: book.tokenAmount,
      cost: book.costLeft,
      liquidityUsd: book.liquidityUsd,
      swapFeePct: book.swapFeePct,
      platformFeePct: book.platformFeePct,
      networkFeeUsd: book.networkFeeUsd,
    });
    marked += Math.max(0, exit.proceeds);
  }
  return { cash, equity: cash + marked };
}

async function snapshot(db: Db) {
  const { cash, equity } = await paperEquity(db);
  await db.query(`INSERT INTO equity_points (equity_usd, cash_usd) VALUES ($1, $2)`, [equity, cash]);
  await db.query(`DELETE FROM equity_points WHERE id NOT IN (SELECT id FROM equity_points ORDER BY id DESC LIMIT 500)`);
}

async function persistPosition(db: Db, row: PosRow, book: BookPosition, status: "open" | "closed", reason?: string) {
  await db.query(
    `UPDATE positions SET
      mark_price = $2, peak_price = $3, token_amount = $4, cost_left = $5, stop_price = $6,
      tp_done = $7, realized_pnl = $8, status = $9, closed_at = CASE WHEN $9 = 'closed' THEN now() ELSE closed_at END,
      exit_price = CASE WHEN $9 = 'closed' THEN $2 ELSE exit_price END, close_reason = COALESCE($10, close_reason),
      fees_usd = $11
     WHERE id = $1`,
    [row.id, book.mark, book.peak, book.tokenAmount, book.costLeft, book.stopPrice, book.tpDone, book.realized, status, reason ?? null, book.feesUsd],
  );
}

async function recordTrade(db: Db, row: PosRow, side: "BUY" | "SELL", price: number, size: number, pnl: number | null, reason: string, fees: number, mid: number, signature?: string) {
  await db.query(
    `INSERT INTO trades (position_id, mode, side, mint, symbol, price, size_usd, pnl_usd, reason, signature, fees_usd, mid_price)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [row.id, row.mode, side, row.mint, row.symbol, price, size, pnl, reason, signature ?? null, fees, mid],
  );
}

async function createPending(db: Db, input: {
  positionId?: string;
  side: "BUY" | "SELL";
  mint: string;
  symbol: string;
  pair?: string | null;
  decimals?: number | null;
  sizeUsd: number;
  tokenAmount?: number | null;
  price: number;
  reason: string;
}) {
  await db.query(
    `INSERT INTO pending_orders (position_id, status, side, mint, symbol, pair_address, decimals, size_usd, token_amount, price_usd, reason)
     VALUES ($1,'pending',$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [input.positionId ?? null, input.side, input.mint, input.symbol, input.pair ?? null, input.decimals ?? null, input.sizeUsd, input.tokenAmount ?? null, input.price, input.reason],
  );
  await log(db, input.side, `${input.side === "BUY" ? "ordre réel en attente" : "vente réelle en attente"} — ${input.reason}`, {
    symbol: input.symbol,
    size: input.sizeUsd,
  });
}

async function manageOpen(db: Db, settings: Settings, now: number) {
  const rows = await openPositions(db);
  if (rows.length === 0) return;
  const prices = await quoteHeld(rows.map((row) => ({ mint: row.mint, pair: row.pair_address })));
  if (prices.size === 0) {
    await log(db, "SKIP", "prix indisponibles (cache vide)");
    return;
  }
  for (const row of rows) {
    if (row.manage_after && new Date(row.manage_after).getTime() > now) continue;
    const quote = prices.get(row.mint.trim());
    if (!quote || now - quote.at > 120_000) continue;
    await db.query(`INSERT INTO price_ticks (mint, price) VALUES ($1, $2)`, [row.mint, quote.price]);
    const action = managePosition(toBook(row), quote.price, now, settings);
    if (action.kind === "hold") {
      await persistPosition(db, row, action.position, "open");
      continue;
    }
    if (row.mode === "live") {
      if (await hasPending(db, row.id, "SELL")) continue;
      await createPending(db, {
        positionId: row.id,
        side: "SELL",
        mint: row.mint,
        symbol: row.symbol,
        pair: row.pair_address,
        decimals: row.decimals,
        sizeUsd: action.tokens * quote.price,
        tokenAmount: action.tokens,
        price: quote.price,
        reason: action.reason,
      });
      if (settings.autoApprove) {
        const pending = await db.query(`SELECT id FROM pending_orders WHERE position_id = $1 AND status = 'pending' AND side = 'SELL' ORDER BY id DESC LIMIT 1`, [row.id]);
        const id = pending.rows[0]?.id;
        if (id != null) await decideOrder(db, String(id), "approve");
      }
      await persistPosition(db, row, action.position, "open");
      continue;
    }
    const sold = applySell(action.position, action.tokens, quote.price);
    if (action.reason.startsWith("take-profit")) sold.position.tpDone += 1;
    const closed = sold.position.tokenAmount <= sold.position.initialTokens * 0.001;
    await db.query(`UPDATE bot_state SET cash_usd = cash_usd + $1 WHERE id = 1`, [sold.proceeds]);
    await persistPosition(db, row, sold.position, closed ? "closed" : "open", closed ? action.reason : undefined);
    const gapPct = gapThroughStop(action.position.stopPrice, quote.price);
    let gapUsd = 0;
    if (gapPct != null && (action.reason === "stop-loss" || action.reason === "trailing stop")) {
      const fraction = action.position.tokenAmount > 0 ? action.tokens / action.position.tokenAmount : 1;
      const atStop = planExit({
        mid: action.position.stopPrice,
        tokens: action.tokens,
        cost: action.position.costLeft * fraction,
        liquidityUsd: action.position.liquidityUsd,
        swapFeePct: action.position.swapFeePct,
        platformFeePct: action.position.platformFeePct,
        networkFeeUsd: action.position.networkFeeUsd,
      });
      gapUsd = Math.max(0, atStop.pnl - sold.pnl);
    }
    const tradeReason = gapUsd > 0 ? `${action.reason} · gapusd=${gapUsd.toFixed(2)}` : action.reason;
    await recordTrade(db, row, "SELL", sold.fill, sold.costSold, sold.pnl, tradeReason, sold.fees.feeUsd, quote.price);
    const gapNote = gapPct == null
      ? ""
      : ` · stop $${action.position.stopPrice.toPrecision(4)}, quote $${quote.price.toPrecision(4)}, gap ${(gapPct * 100).toFixed(1)}%`;
    await log(db, "SELL", `${action.reason} · ${action.fractionLabel} · ${describeFees(sold.fees)}${gapNote}`, {
      symbol: row.symbol,
      size: sold.costSold,
      pnl: sold.pnl,
    });
  }
  await db.query(`DELETE FROM price_ticks WHERE id NOT IN (SELECT id FROM price_ticks ORDER BY id DESC LIMIT 2000)`);
  await db.query(`UPDATE bot_state SET last_price_at = now() WHERE id = 1`);
}

async function skip(db: Db, symbol: string, reason: string, size?: number) {
  entrySkips.push(reason);
  await log(db, "SKIP", `skip ${symbol}: ${reason}`, { symbol, size });
}

function skipReason(reason: string): string {
  if (reason.includes("impact")) return "impact too high";
  const cost = reason.match(/aller-retour\s+([0-9.]+)%\s*>\s*([0-9.]+)%/);
  if (cost) return `cost ${cost[1]}% > ${cost[2]}%`;
  return reason;
}

async function maybeEnter(db: Db, settings: Settings) {
  entrySkips = [];
  const rows = await openPositions(db);
  const openCount = rows.length;
  const slots = settings.maxOpenPositions - openCount;
  if (slots <= 0) {
    const names = [...new Set(rows.map((row) => row.symbol))];
    await log(db, "SKIP", `held: ${names.join(", ") || "BOOK"}`);
    return;
  }
  const state = await db.query(`SELECT regime, strategy_since FROM bot_state WHERE id = 1`);
  const regime = await readRegime(state.rows[0]?.regime ? String(state.rows[0].regime) : null);
  const strategySince = state.rows[0]?.strategy_since ? new Date(String(state.rows[0].strategy_since)).getTime() : null;
  await db.query(`UPDATE bot_state SET regime = $1 WHERE id = 1`, [regime.label]);
  if (regime.mode === "hard") {
    await log(db, "SKIP", `régime RISK-OFF sol ${regime.h1 == null ? "?" : regime.h1.toFixed(1)}%`);
    return;
  }
  const history = await db.query(`SELECT side, mint, pnl_usd, size_usd, at FROM trades ORDER BY at DESC LIMIT 120`);
  const sells = history.rows
    .filter((row) => row.side === "SELL")
    .map((row) => ({ mint: String(row.mint), pnl: n(row.pnl_usd), at: new Date(String(row.at)).getTime(), size: n(row.size_usd) }));
  const buys = history.rows
    .filter((row) => row.side === "BUY")
    .map((row) => ({ mint: String(row.mint), at: new Date(String(row.at)).getTime() }));
  const marked = await paperEquity(db);
  if (dailyLossHit(sells, settings.startingEquityUsd || marked.equity, Date.now())) {
    await log(db, "SKIP", "daily loss limit -3%");
    return;
  }
  const candidate = await db.query(
    `SELECT * FROM candidates
     WHERE (verdict = 'VALIDÉ' OR verdict = 'PRUDENCE') AND price_usd > 0
       AND updated_at > now() - interval '20 minutes'
     ORDER BY change_h1 DESC NULLS LAST, liquidity_usd DESC NULLS LAST
     LIMIT 12`,
  );
  const picks = (candidate.rows as QueryResultRow[])
    .map((pick) => ({ pick, scored: scoreCandidate(pick, settings.maxAgeDays, settings.buyScoreMin) }))
    .sort((a, b) => b.scored.score - a.scored.score);
  if (picks.length === 0) {
    await log(db, "SKIP", `aucun jeton au score ${settings.buyScoreMin}+`);
    return;
  }
  const openMints = new Set(rows.map((row) => row.mint.trim()));
  const pending = await db.query(`SELECT mint FROM pending_orders WHERE status = 'pending'`);
  const waiting = new Set(pending.rows.map((row) => String(row.mint)));
  const heldNames: string[] = [];
  let opened = 0;
  for (const { pick, scored } of picks) {
    const symbol = String(pick.symbol);
    const mint = String(pick.mint).trim();
    if (openMints.has(mint)) {
      heldNames.push(symbol);
      continue;
    }
    openMints.add(mint);
    if (waiting.has(mint)) {
      openMints.delete(mint);
      await skip(db, symbol, "ordre en attente");
      continue;
    }
    const again = reentryBlocked({ mint, sells, buys, now: Date.now(), strategySince });
    if (again) {
      openMints.delete(mint);
      await skip(db, symbol, again);
      continue;
    }
    if (scored.veto || String(pick.verdict) === "BLOQUÉ") {
      openMints.delete(mint);
      await skip(db, symbol, `bloqué · ${scored.reason}`);
      continue;
    }
    const feePct = pick.swap_fee_pct == null ? settings.defaultSwapFeePct : n(pick.swap_fee_pct);
    const roundTrip = expectedRoundTripPct(feePct);
    const candle = pick.pair_address ? await fetchCandleRisk(String(pick.pair_address)) : { atrPct: null, wickPct: null };
    const atr = candle.atrPct;
    const stopPct = stopPercent(atr, settings.stopLossPct);
    const target = 1.5 * stopPct;
    if (!costGate(target, roundTrip)) {
      openMints.delete(mint);
      const atrText = atr == null ? "?" : `${(atr * 100).toFixed(1)}%`;
      await skip(
        db,
        symbol,
        `move ${(target * 100).toFixed(1)}% < ${COST_MULTIPLE}x cost ${(roundTrip * 100).toFixed(1)}% · atr ${atrText} · score ${scored.score}`,
      );
      continue;
    }
    const tier = entryTier(scored.score, regime.mode);
    if (!tier) {
      openMints.delete(mint);
      await skip(db, symbol, `score ${scored.score} · under 70`);
      continue;
    }
    if (!(n(pick.change_h1) > -2) && !(n(pick.change_h24) > 0)) {
      await skip(db, symbol, "no momentum signal");
      continue;
    }
    if (opened >= slots) continue;
    const { equity, cash } = await paperEquity(db);
    const solPrice = (await fetchSolPrice()) ?? 0;
    const network = networkFeeUsd(solPrice, settings.baseFeeLamports, settings.priorityFeeLamports);
    const budget = settings.liveEnabled ? cash : Math.max(0, cash - network);
    const winners = sells.filter((row) => row.pnl > 0);
    const losers = sells.filter((row) => row.pnl <= 0);
    const sample = winners.length + losers.length >= 30
      ? {
          wins: winners.length,
          losses: losers.length,
          avgWin: winners.reduce((sum, row) => sum + row.pnl, 0) / winners.length,
          avgLoss: Math.abs(losers.reduce((sum, row) => sum + row.pnl, 0) / Math.max(1, losers.length)),
        }
      : null;
    const price = n(pick.price_usd);
    const liquidity = n(pick.liquidity_usd);
    const riskPct = cappedRiskPct(tier.riskPct, sample);
    const riskUsd = riskPct * equity;
    const guess = riskSizeUsd(equity, budget, stopPct, riskPct, settings.maxPositionPct);
    if (!(guess > 0) || !(price > 0)) {
      await skip(db, symbol, "taille ou prix insuffisant");
      continue;
    }
    const swapFeeGuess = pick.swap_fee_pct == null ? settings.defaultSwapFeePct : n(pick.swap_fee_pct);
    const preview = await previewBuyQuote(mint, guess);
    const swapFee = preview?.swapFeePct ?? swapFeeGuess;
    const poolCap = liquidity > 0 ? liquidity * 0.02 : budget;
    const sized = notionalForRisk({
      riskUsd,
      maxNotional: Math.min(budget, settings.maxPositionPct * equity, poolCap),
      mid: price,
      stopPct,
      liquidityUsd: liquidity,
      swapFeePct: swapFee,
      platformFeePct: settings.platformFeePct,
      networkFeeUsd: network,
      impactPct: null,
      slippageCap: settings.slippageBps / 10_000,
      maxRoundTripPct: settings.maxRoundTripPct,
    });
    if (!(sized.notional > 0)) {
      const probe = planEntry({
        mid: price,
        notionalUsd: Math.min(guess, poolCap),
        liquidityUsd: liquidity,
        swapFeePct: swapFee,
        platformFeePct: settings.platformFeePct,
        networkFeeUsd: network,
        impactPct: preview?.impactPct ?? null,
        slippageCap: settings.slippageBps / 10_000,
        maxRoundTripPct: settings.maxRoundTripPct,
      });
      await skip(db, symbol, probe.ok ? "impact too high" : skipReason(probe.reason), guess);
      continue;
    }
    const fullImpact = impactAtNotional({
      notional: sized.notional,
      quoteNotional: guess,
      quoteImpact: preview?.impactPct ?? null,
      liquidityUsd: liquidity,
    });
    const thin = thinPoolSkip(fullImpact);
    if (thin) {
      openMints.delete(mint);
      await skip(db, symbol, thin, sized.notional);
      continue;
    }
    const capped = capNotionalForImpact({
      desired: sized.notional,
      quoteNotional: guess,
      quoteImpact: preview?.impactPct ?? null,
      liquidityUsd: liquidity,
    });
    const cappedRoundTrip = roundTripCostPct({
      impactPct: capped.impactPct,
      swapFeePct: swapFee,
      platformFeePct: settings.platformFeePct,
      networkFeeUsd: network,
      notionalUsd: Math.max(capped.notional, 1),
    });
    if (!(capped.notional >= GAP_MIN_NOTIONAL) || !costGate(1.5 * sized.stopPct, cappedRoundTrip)) {
      openMints.delete(mint);
      await skip(db, symbol, `impact: taille min ${capped.notional.toFixed(0)}$ < ${GAP_MIN_NOTIONAL}$`);
      continue;
    }
    const gap = gapEntryBlock({
      liquidityUsd: liquidity,
      wickPct: candle.wickPct,
      stopPct: sized.stopPct,
      buysH1: pick.buys_h1 == null ? null : n(pick.buys_h1),
      sellsH1: pick.sells_h1 == null ? null : n(pick.sells_h1),
    });
    if (gap) {
      openMints.delete(mint);
      await skip(db, symbol, gap);
      continue;
    }
    const tradedLoss = sized.lossUsd * (capped.notional / sized.notional);
    const openHeat = heatUsd(rows.map((row) => ({ size: row.cost_left, entry: row.entry_price, stop: row.initial_stop ?? row.stop_price })));
    if (!heatAllows(equity, openHeat, tradedLoss)) {
      openMints.delete(mint);
      await skip(db, symbol, "portfolio heat");
      continue;
    }
    if (capped.notional + 0.01 < sized.notional) {
      await log(db, "SIZE", `taille réduite ${sized.notional.toFixed(0)}$ -> ${capped.notional.toFixed(0)}$ pour impact 0.6%`, {
        symbol,
        size: capped.notional,
      });
    }
    const plan = planEntry({
      mid: price,
      notionalUsd: capped.notional,
      liquidityUsd: liquidity,
      swapFeePct: swapFee,
      platformFeePct: settings.platformFeePct,
      networkFeeUsd: network,
      impactPct: capped.impactPct,
      slippageCap: settings.slippageBps / 10_000,
      maxRoundTripPct: settings.maxRoundTripPct,
    });
    if (!plan.ok) {
      openMints.delete(mint);
      await skip(db, symbol, skipReason(plan.reason), sized.notional);
      continue;
    }
    const held = await db.query(`SELECT id FROM positions WHERE status = 'open' AND mint = $1 LIMIT 1`, [mint]);
    if ((held.rowCount ?? 0) > 0) {
      heldNames.push(symbol);
      continue;
    }
  if (settings.liveEnabled) {
    const deployed = await deployedLive(db);
    const blockers = gateFor({
      liveEnabled: true,
      killed: settings.killed,
      approved: false,
      autoApprove: settings.autoApprove,
      deployedUsd: deployed,
      sizeUsd: plan.notional,
      capitalCapUsd: settings.capitalCapUsd,
      slippageBps: settings.slippageBps,
      verdict: "VALIDÉ",
    });
    const hard = blockers.filter((reason) => reason !== "approbation manuelle requise");
    if (hard.length > 0) {
      await log(db, "SKIP", `réel bloqué: ${hard[0]}`, { symbol, size: plan.notional });
      return;
    }
    await createPending(db, {
      side: "BUY",
      mint,
      symbol,
      pair: pick.pair_address ? String(pick.pair_address) : null,
      decimals: pick.decimals == null ? null : n(pick.decimals),
      sizeUsd: Math.min(plan.notional, Math.max(0, settings.capitalCapUsd - deployed)),
      price,
      reason: `${String(pick.verdict_reason ?? "validé")} · ${describeFees(plan.fees)}`,
    });
    if (settings.autoApprove) {
      const queued = await db.query(`SELECT id FROM pending_orders WHERE mint = $1 AND status = 'pending' AND side = 'BUY' ORDER BY id DESC LIMIT 1`, [mint]);
      if (queued.rows[0]?.id != null) await decideOrder(db, String(queued.rows[0].id), "approve");
    }
    opened += 1;
    continue;
  }
  const inserted = await db.query(
    `INSERT INTO positions (
      mode, mint, symbol, pair_address, decimals, status, entry_price, entry_mid, mark_price, peak_price,
      size_usd, initial_tokens, token_amount, cost_left, stop_price, initial_stop, liquidity_usd, swap_fee_pct,
      platform_fee_pct, network_fee_usd, fees_usd
    ) VALUES ('paper',$1,$2,$3,$4,'open',$5,$6,$6,$6,$7,$8,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`,
    [
      mint, symbol, pick.pair_address ?? null, pick.decimals ?? null, plan.fill, price, plan.notional,
      plan.tokens, plan.cost, plan.fill * (1 - sized.stopPct), plan.fill * (1 - sized.stopPct), liquidity, swapFee, settings.platformFeePct,
      network, plan.fees.feeUsd,
    ],
  );
  await db.query(`UPDATE bot_state SET cash_usd = cash_usd - $1 WHERE id = 1`, [plan.cost]);
  const id = String(inserted.rows[0].id);
  const tag = tier.probe ? "probe" : "plein";
  await recordTrade(db, { id, mode: "paper", mint, symbol } as PosRow, "BUY", plan.fill, plan.cost, null, `entrée papier · ${tag}`, plan.fees.feeUsd, price);
  await log(db, "BUY", `papier · ${tag} · fill ${plan.fill.toPrecision(4)} > mid ${price.toPrecision(4)} · stop ${(sized.stopPct * 100).toFixed(1)}% sous le fill · risque $${tradedLoss.toFixed(2)} · ${describeFees(plan.fees)} · ${String(pick.verdict_reason ?? "")}`, {
    symbol,
    size: plan.cost,
  });
    opened += 1;
    openMints.add(mint);
  }
  if (heldNames.length > 0) {
    await log(db, "SKIP", `held: ${[...new Set(heldNames)].join(", ")}`);
  }
  if (entrySkips.length > 0) {
    const tally = new Map<string, number>();
    for (const reason of entrySkips) tally.set(reason, (tally.get(reason) ?? 0) + 1);
    await log(db, "SCAN", `entrées: ${[...tally.entries()].map(([reason, count]) => `${reason} ${count}`).join(", ")}`);
  }
}

export async function runCycle(db: Db, opts: { fullScan: boolean; scan?: Awaited<ReturnType<typeof scanMarket>> }): Promise<{ scanned: number; eligible: number; notes: string[] }> {
  const settings = await loadSettings(db);
  if (settings.killed) return { scanned: 0, eligible: 0, notes: ["killed"] };
  let scanned = 0;
  let eligible = 0;
  let notes: string[] = [];
  await db.query(`UPDATE bot_state SET scanning = $1 WHERE id = 1`, [opts.fullScan]);
  try {
    await manageOpen(db, settings, Date.now());
    if (opts.fullScan) {
      await log(db, "SCAN", "scan start");
      let scan = opts.scan;
      if (!scan) {
        const cached = await db.query(`SELECT pair_cache FROM bot_state WHERE id = 1`);
        hydratePairCache(cached.rows[0]?.pair_cache ? String(cached.rows[0].pair_cache) : null);
        scan = await scanMarket(settings);
      }
      await db.query(`UPDATE bot_state SET pair_cache = $1 WHERE id = 1`, [dumpPairCache()]);
      scanned = scan.pairsSeen;
      eligible = scan.eligible;
      notes = scan.notes;
      for (const row of scan.rows) {
        await db.query(
          `INSERT INTO candidates (
            mint, symbol, name, pair_address, price_usd, liquidity_usd, age_hours, change_h1, change_h24,
            volume_h24, decimals, verdict, verdict_reason, rug_score, lp_locked_pct, top_holder_pct, swap_fee_pct,
            change_m5, volume_h1, buys_h1, sells_h1, updated_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,now())
          ON CONFLICT (mint) DO UPDATE SET
            symbol = EXCLUDED.symbol, name = EXCLUDED.name, pair_address = EXCLUDED.pair_address,
            price_usd = EXCLUDED.price_usd, liquidity_usd = EXCLUDED.liquidity_usd, age_hours = EXCLUDED.age_hours,
            change_h1 = EXCLUDED.change_h1, change_h24 = EXCLUDED.change_h24, volume_h24 = EXCLUDED.volume_h24,
            change_m5 = EXCLUDED.change_m5, volume_h1 = EXCLUDED.volume_h1, buys_h1 = EXCLUDED.buys_h1, sells_h1 = EXCLUDED.sells_h1,
            decimals = COALESCE(EXCLUDED.decimals, candidates.decimals),
            verdict = EXCLUDED.verdict, verdict_reason = EXCLUDED.verdict_reason, rug_score = EXCLUDED.rug_score,
            lp_locked_pct = EXCLUDED.lp_locked_pct, top_holder_pct = EXCLUDED.top_holder_pct,
            swap_fee_pct = EXCLUDED.swap_fee_pct, updated_at = now()`,
          [
            row.mint, row.symbol, row.name, row.pairAddress, row.priceUsd, row.liquidityUsd, row.ageHours,
            row.changeH1, row.changeH24, row.volumeH24, row.decimals, row.verdict, row.reason, row.rugScore,
            row.lpLockedPct, row.topHolderPct, row.swapFeePct, row.changeM5, row.volumeH1, row.buysH1, row.sellsH1,
          ],
        );
      }
      const sentiment = scan.eligible > 0 ? scan.validated / scan.eligible : 0;
      await db.query(
        `UPDATE bot_state SET
          pairs_scanned = pairs_scanned + $1, eligible = eligible + $2, validated = validated + $3,
          blocked = blocked + $4, sentiment = $5, fresh_memes = $6, last_scan_at = now(), last_error = NULL
         WHERE id = 1`,
        [scan.pairsSeen, scan.eligible, scan.validated, scan.blocked, sentiment, scan.fresh],
      );
      for (const note of scan.notes) await log(db, "SKIP", note);
      await log(db, "SKIP", `scan · ${scan.pairsSeen} paires · ${scan.eligible} éligibles · ${scan.validated} validées · ${scan.blocked} bloquées`);
      const flags = secretFlags();
      if (flags.walletPresent || flags.rpcPresent) {
        const view = await readWalletView();
        await db.query(
          `UPDATE bot_state SET wallet_address = $1, sol_balance = $2, usdc_balance = $3, wallet_checked_at = now() WHERE id = 1`,
          [view.address, view.sol, view.usdc],
        );
      }
      for (const row of scan.rows.slice(0, 8)) {
        const scored = scoreCandidate(row, settings.maxAgeDays, settings.buyScoreMin);
        await log(db, "SCORE", `score ${scored.score} · ${scored.reason}`, { symbol: row.symbol, size: scored.score });
      }
      await maybeEnter(db, settings);
      await snapshot(db);
      await db.query(`DELETE FROM logs WHERE id NOT IN (SELECT id FROM logs ORDER BY id DESC LIMIT 400)`);
    }
  } catch (error) {
    const message = redact(error instanceof Error ? error.message : "erreur").slice(0, 240);
    notes = [message];
    await db.query(`UPDATE bot_state SET last_error = $1 WHERE id = 1`, [message]);
    await log(db, "SKIP", `cycle interrompu: ${message}`, { level: "error" });
  } finally {
    await db.query(`UPDATE bot_state SET scanning = false WHERE id = 1`);
  }
  return { scanned, eligible, notes };
}

export async function decideOrder(db: Db, id: string, decision: "approve" | "reject"): Promise<{ ok: true } | { ok: false; error: string }> {
  const settings = await loadSettings(db);
  const found = await db.query(`SELECT * FROM pending_orders WHERE id = $1`, [id]);
  const order = found.rows[0] as QueryResultRow | undefined;
  if (!order || order.status !== "pending") return { ok: false, error: "ordre introuvable" };
  if (decision === "reject" || settings.killed) {
    await db.query(`UPDATE pending_orders SET status = 'rejected', decided_at = now(), error = $2 WHERE id = $1`, [
      id,
      settings.killed ? "arrêt d'urgence" : "refusé",
    ]);
    await log(db, "SKIP", settings.killed ? "ordre annulé par l'arrêt d'urgence" : "ordre refusé", { symbol: String(order.symbol) });
    return { ok: true };
  }
  const deployed = await deployedLive(db);
  const size = n(order.size_usd);
  const blockers = gateFor({
    liveEnabled: settings.liveEnabled,
    killed: settings.killed,
    approved: true,
    autoApprove: false,
    deployedUsd: order.side === "BUY" ? Math.max(0, deployed - size) : deployed,
    sizeUsd: size,
    capitalCapUsd: settings.capitalCapUsd,
    slippageBps: settings.slippageBps,
    verdict: "VALIDÉ",
  });
  if (blockers.length > 0) {
    await db.query(`UPDATE pending_orders SET error = $2 WHERE id = $1`, [id, blockers[0]]);
    return { ok: false, error: blockers[0] };
  }
  const view = await readWalletView();
  const solPrice = (await fetchSolPrice()) ?? 0;
  const network = networkFeeUsd(solPrice, settings.baseFeeLamports, settings.priorityFeeLamports);
  const meta = await db.query(`SELECT swap_fee_pct, liquidity_usd FROM candidates WHERE mint = $1`, [order.mint]);
  const swapFee = meta.rows[0]?.swap_fee_pct == null ? settings.defaultSwapFeePct : n(meta.rows[0].swap_fee_pct);
  const liquidity = n(meta.rows[0]?.liquidity_usd);
  try {
    const filled = await sendSwap(
      {
        side: order.side === "SELL" ? "SELL" : "BUY",
        mint: String(order.mint),
        sizeUsd: size,
        tokenAmount: order.token_amount == null ? null : n(order.token_amount),
        decimals: order.decimals == null ? null : n(order.decimals),
        slippageBps: settings.slippageBps,
        swapFeePct: swapFee,
        platformFeePct: settings.platformFeePct,
        networkFeeUsd: network,
        maxRoundTripPct: settings.maxRoundTripPct,
        priorityLamports: settings.priorityFeeLamports,
        baseLamports: settings.baseFeeLamports,
        mid: n(order.price_usd),
      },
      {
        liveEnabled: true,
        killed: false,
        approved: true,
        autoApprove: false,
        deployedUsd: order.side === "BUY" ? Math.max(0, deployed - size) : deployed,
        sizeUsd: size,
        capitalCapUsd: settings.capitalCapUsd,
        slippageBps: settings.slippageBps,
        verdict: "VALIDÉ",
      },
      { sol: view.sol, usdc: view.usdc },
    );
    await db.query(`UPDATE pending_orders SET status = 'sent', decided_at = now(), signature = $2, error = NULL WHERE id = $1`, [id, filled.signature]);
    const price = n(order.price_usd);
    if (order.side === "BUY") {
      const decimals = order.decimals == null ? null : n(order.decimals);
      const quotedTokens = decimals != null && filled.outAmountRaw > 0 ? filled.outAmountRaw / 10 ** decimals : 0;
      const implied = quotedTokens > 0 ? size / quotedTokens : price * (1 + filled.impactPct);
      const fill = Math.max(implied, price * (1 + filled.impactPct), price);
      const tokens = quotedTokens > 0 ? quotedTokens : size / fill;
      const cost = size + network + size * settings.platformFeePct;
      const feeUsd = Math.max(0, cost - tokens * price);
      const inserted = await db.query(
        `INSERT INTO positions (
          mode, mint, symbol, pair_address, decimals, status, entry_price, entry_mid, mark_price, peak_price,
          size_usd, initial_tokens, token_amount, cost_left, stop_price, signature, liquidity_usd, swap_fee_pct,
          platform_fee_pct, network_fee_usd, fees_usd
        ) VALUES ('live',$1,$2,$3,$4,'open',$5,$6,$6,$6,$7,$8,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`,
        [
          order.mint, order.symbol, order.pair_address, decimals, fill, price, size, tokens, cost,
          price * (1 - settings.stopLossPct), filled.signature, liquidity, filled.swapFeePct,
          settings.platformFeePct, network, feeUsd,
        ],
      );
      await recordTrade(db, { id: String(inserted.rows[0].id), mode: "live", mint: String(order.mint), symbol: String(order.symbol) } as PosRow, "BUY", fill, cost, null, "entrée réelle", feeUsd, price, filled.signature);
      await log(db, "BUY", `réel ${filled.signature.slice(0, 8)}… · fill ${fill.toPrecision(4)} · frais $${feeUsd.toFixed(2)}`, { symbol: String(order.symbol), size: cost });
    } else if (order.position_id != null) {
      const rows = await openPositions(db);
      const row = rows.find((item) => item.id === String(order.position_id));
      if (row) {
        const sold = applySell(toBook(row), n(order.token_amount), price, filled.impactPct);
        let proceeds = sold.proceeds;
        if (filled.outputMint === "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" && filled.outAmountRaw > 0) {
          proceeds = (filled.outAmountRaw / 1_000_000) * (1 - settings.platformFeePct) - network;
        } else if (filled.outputMint === "So11111111111111111111111111111111111111112" && filled.outAmountRaw > 0 && solPrice > 0) {
          proceeds = (filled.outAmountRaw / 1_000_000_000) * solPrice * (1 - settings.platformFeePct) - network;
        }
        const delta = proceeds - sold.proceeds;
        sold.proceeds = proceeds;
        sold.pnl += delta;
        sold.position.realized += delta;
        const feeUsd = Math.max(0, n(order.token_amount) * price - proceeds);
        sold.position.feesUsd = toBook(row).feesUsd + feeUsd;
        if (String(order.reason ?? "").startsWith("take-profit")) sold.position.tpDone += 1;
        const closed = sold.position.tokenAmount <= row.initial_tokens * 0.001;
        await persistPosition(db, row, sold.position, closed ? "closed" : "open", closed ? String(order.reason ?? "vente") : undefined);
        await db.query(`UPDATE positions SET signature = $2 WHERE id = $1`, [row.id, filled.signature]);
        await recordTrade(db, row, "SELL", sold.fill, sold.costSold, sold.pnl, String(order.reason ?? "vente"), feeUsd, price, filled.signature);
        await log(db, "SELL", `réel ${String(order.reason ?? "vente")} ${filled.signature.slice(0, 8)}… · frais $${feeUsd.toFixed(2)}`, {
          symbol: row.symbol,
          size: sold.costSold,
          pnl: sold.pnl,
        });
      }
    }
    return { ok: true };
  } catch (error) {
    const message = publicError(error);
    await db.query(`UPDATE pending_orders SET status = 'failed', decided_at = now(), error = $2 WHERE id = $1`, [id, message]);
    await log(db, "SKIP", `envoi refusé: ${message}`, { symbol: String(order.symbol), level: "error" });
    return { ok: false, error: message };
  }
}

export async function killBot(db: Db = { query }): Promise<void> {
  await db.query(`UPDATE settings SET killed = true, updated_at = now() WHERE id = 1`);
  await db.query(`UPDATE pending_orders SET status = 'cancelled', decided_at = now(), error = 'arrêt d''urgence' WHERE status = 'pending'`);
  await db.query(`UPDATE bot_state SET scanning = false WHERE id = 1`);
  await log(db, "SKIP", "ARRÊT D'URGENCE — le bot est stoppé, aucune position n'est fermée", { level: "error" });
}

export async function rearmBot(db: Db = { query }): Promise<void> {
  await db.query(`UPDATE settings SET killed = false, updated_at = now() WHERE id = 1`);
  await log(db, "SKIP", "bot réarmé");
}

export type TickResult = { scanned: number; eligible: number };

const idleTick: TickResult = { scanned: 0, eligible: 0 };

function logTick(result: TickResult, note?: string): void {
  console.log(`[tick] scanned=${result.scanned} eligible=${result.eligible}${note ? ` ${note}` : ""}`);
}

const PRICE_MS_OPEN = 4_000;
const PRICE_MS_FLAT = 15_000;

async function lockRetry<T>(fn: (db: Db) => Promise<T>, tries = 8): Promise<{ ok: true; value: T } | { ok: false }> {
  for (let attempt = 0; attempt < tries; attempt++) {
    const locked = await withLock(fn);
    if (locked.ok) return locked;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return { ok: false };
}

let scanTask: Promise<TickResult> | null = null;

async function finishScan(settings: Settings): Promise<TickResult> {
  try {
    const scan = await scanMarket(settings);
    const saved = await lockRetry(async (db) => runCycle(db, { fullScan: true, scan }));
    if (!saved.ok) return idleTick;
    const result = { scanned: saved.value.scanned, eligible: saved.value.eligible };
    logTick(result, saved.value.notes[0]);
    return result;
  } catch (error) {
    const message = redact(error instanceof Error ? error.message : "erreur").slice(0, 240);
    await lockRetry(async (db) => {
      await db.query(`UPDATE bot_state SET last_error = $1, scanning = false WHERE id = 1`, [message]);
      await log(db, "SKIP", `cycle interrompu: ${message}`, { level: "error" });
    });
    return idleTick;
  }
}

export async function maybeRunDue(forceScan = false): Promise<TickResult> {
  const locked = await withLock(async (db) => {
    const settings = await loadSettings(db);
    if (settings.killed) {
      logTick(idleTick, "killed");
      return { scan: false as const, settings };
    }
    const state = await db.query<StateRow>(`SELECT last_scan_at, last_price_at, cash_usd FROM bot_state WHERE id = 1`);
    const row = state.rows[0];
    const now = Date.now();
    const lastScan = row?.last_scan_at ? new Date(row.last_scan_at).getTime() : 0;
    const lastPrice = row?.last_price_at ? new Date(row.last_price_at).getTime() : 0;
    const openN = (await openPositions(db)).length;
    const scanDue = (forceScan || now - lastScan >= settings.scanIntervalSec * 1000) && scanTask == null;
    const priceDue = now - lastPrice >= (openN > 0 ? PRICE_MS_OPEN : PRICE_MS_FLAT);
    if (!scanDue && !priceDue) return { scan: false as const, settings };
    if (priceDue || openN > 0) await manageOpen(db, settings, now);
    if (!scanDue) return { scan: false as const, settings };
    const cached = await db.query(`SELECT pair_cache FROM bot_state WHERE id = 1`);
    hydratePairCache(cached.rows[0]?.pair_cache ? String(cached.rows[0].pair_cache) : null);
    await db.query(`UPDATE bot_state SET last_scan_at = now(), scanning = true WHERE id = 1`);
    return { scan: true as const, settings };
  });
  if (!locked.ok) {
    logTick(idleTick, "busy");
    return idleTick;
  }
  if (locked.value.scan && !scanTask) {
    const task = finishScan(locked.value.settings);
    let tracked: Promise<TickResult>;
    tracked = task.finally(() => {
      if (scanTask === tracked) scanTask = null;
    });
    scanTask = tracked;
  }
  if (forceScan && scanTask) return scanTask;
  return idleTick;
}

/** Price polls stay short. A scan runs outside the lock so the next poll can still check stops. */
let lastFinished = 0;
let pollInflight: Promise<TickResult> | null = null;

export function runTick(forceScan = false): Promise<TickResult> {
  if (forceScan) {
    const previous = pollInflight ?? Promise.resolve(idleTick);
    return previous.then(() => maybeRunDue(true));
  }
  if (pollInflight) return pollInflight;
  if (Date.now() - lastFinished < 3_000) return Promise.resolve(idleTick);
  const job = maybeRunDue(false);
  let tracked: Promise<TickResult>;
  tracked = job.finally(() => {
    lastFinished = Date.now();
    if (pollInflight === tracked) pollInflight = null;
  });
  pollInflight = tracked;
  return job;
}

export function ensureSchedulerLoop(): void {
  const g = globalThis as { __deskLoop?: boolean };
  if (g.__deskLoop) return;
  g.__deskLoop = true;
  const kick = (force: boolean) => {
    void runTick(force).catch((error: unknown) => {
      logTick(idleTick, error instanceof Error ? error.message : "erreur");
    });
  };
  setTimeout(() => kick(true), 400);
  const loop = setInterval(() => kick(false), PRICE_MS_OPEN);
  if (loop.unref) loop.unref();
}
