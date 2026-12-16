/** Position sizing, expectancy, and the gates described in docs/STRATEGY.md. */

export const HEAT_CAP = 0.06;
export const DAILY_LOSS_CAP = 0.03;
export const LOSS_COOLDOWN_MS = 24 * 3_600_000;
export const GAP_MIN_LIQUIDITY = 40_000;
export const GAP_MAX_IMPACT = 0.006;
/** Above this, at the size we would have traded before any cut, the pool is too thin to enter. */
export const GAP_IMPACT_SKIP = 0.015;
/** Below this, a 0.6% impact plus the pool fee leaves too little of a +1.5R target to learn from. */
export const GAP_MIN_NOTIONAL = 25;
export const GAP_WICK_MULT = 0.75;
export const GAP_MIN_TXNS = 20;
export const MAX_BUYS_PER_DAY = 2;
export const COST_MULTIPLE = 2;
export const ATR_MULT = 2;
export const MIN_SAMPLE = 30;

export type Regime = "RISK-ON" | "RISK-OFF";
export type RegimeMode = "on" | "soft" | "hard";

/** 80+ is a full 1% risk. 70–79 is a 0.25% probe so the paper book can measure that band live.
 *  RISK-SOFT halves whichever tier applies. A hard SOL drop buys nothing. */
export function entryTier(score: number, mode: RegimeMode): { riskPct: number; probe: boolean } | null {
  if (mode === "hard" || score < 70) return null;
  const probe = score < 80;
  const base = probe ? 0.0025 : 0.01;
  return { riskPct: mode === "soft" ? base / 2 : base, probe };
}

export function regimeFromChanges(changeH1: number | null, changeH6: number | null): Regime {
  if (changeH1 == null && changeH6 == null) return "RISK-OFF";
  if ((changeH1 ?? -99) > 0) return "RISK-ON";
  if ((changeH6 ?? -99) > 0 && (changeH1 ?? 0) > -1) return "RISK-ON";
  return "RISK-OFF";
}

/** Wilder-style ATR as a fraction of the last close. Null when the sample is too short. */
export function atrPercent(bars: { h: number; l: number; c: number }[], period = 14): number | null {
  if (bars.length < period + 1) return null;
  const trs: number[] = [];
  for (let i = 1; i < bars.length; i++) {
    const prev = bars[i - 1].c;
    const bar = bars[i];
    const tr = Math.max(bar.h - bar.l, Math.abs(bar.h - prev), Math.abs(bar.l - prev));
    trs.push(tr);
  }
  if (trs.length < period) return null;
  let atr = trs.slice(0, period).reduce((sum, value) => sum + value, 0) / period;
  for (let i = period; i < trs.length; i++) atr = (atr * (period - 1) + trs[i]) / period;
  const last = bars[bars.length - 1].c;
  if (!(last > 0) || !(atr > 0)) return null;
  return atr / last;
}

/** Largest recent 5-minute range, or the drop from that window's high to the last close. */
export function recentWickPct(bars: { h: number; l: number; c: number }[], barsBack = 12): number | null {
  const recent = bars.slice(-barsBack).filter((bar) => bar.h > 0 && bar.l >= 0 && bar.c > 0);
  if (recent.length === 0) return null;
  let worst = 0;
  for (const bar of recent) worst = Math.max(worst, (bar.h - bar.l) / bar.h);
  const high = Math.max(...recent.map((bar) => bar.h));
  const last = recent[recent.length - 1].c;
  if (high > 0 && last > 0) worst = Math.max(worst, (high - last) / high);
  return worst;
}

export function stopPercent(atr: number | null, fallback: number): number {
  const raw = atr != null && atr > 0 ? ATR_MULT * atr : fallback;
  return Math.min(0.18, Math.max(0.03, raw));
}

/** Dollar size so a stop-out loses about riskPct of equity, then capped. */
export function riskSizeUsd(equity: number, cash: number, stopPct: number, riskPct: number, maxPositionPct: number): number {
  if (!(equity > 0) || !(cash > 0) || !(stopPct > 0)) return 0;
  const byRisk = (riskPct * equity) / stopPct;
  const byCap = maxPositionPct * equity;
  const size = Math.min(byRisk, byCap, cash);
  if (size < 1) return 0;
  return Math.round(size * 100) / 100;
}

export function halfKelly(winRate: number, payoff: number): number | null {
  if (!(payoff > 0) || !(winRate >= 0) || !(winRate <= 1)) return null;
  const full = winRate - (1 - winRate) / payoff;
  return full / 2;
}

/** Fixed 1% until 30 post-strategy trades exist. After that, never risk more than half-Kelly. */
export function cappedRiskPct(base: number, sample: { wins: number; losses: number; avgWin: number; avgLoss: number } | null): number {
  if (!sample || sample.wins + sample.losses < MIN_SAMPLE || !(sample.avgLoss > 0)) return base;
  const winRate = sample.wins / (sample.wins + sample.losses);
  const kelly = halfKelly(winRate, sample.avgWin / sample.avgLoss);
  if (kelly == null || kelly <= 0) return base;
  return Math.min(base, kelly);
}

export function heatUsd(open: { size: number; entry: number; stop: number }[]): number {
  return open.reduce((sum, row) => {
    if (!(row.entry > 0) || !(row.size > 0)) return sum;
    const dist = Math.max(0, (row.entry - row.stop) / row.entry);
    return sum + row.size * (dist > 0 ? dist : 0.06);
  }, 0);
}

export function heatAllows(equity: number, openHeat: number, nextRisk: number): boolean {
  if (!(equity > 0)) return false;
  return openHeat + nextRisk <= equity * HEAT_CAP + 1e-6;
}

export function costGate(expectedMovePct: number, roundTripPct: number): boolean {
  if (!(expectedMovePct > 0)) return false;
  return expectedMovePct >= Math.max(0.005, roundTripPct) * COST_MULTIPLE;
}

export function dailyLossHit(sells: { pnl: number; at: number }[], startEquity: number, now: number): boolean {
  if (!(startEquity > 0)) return false;
  const day = new Date(now).toISOString().slice(0, 10);
  const pnl = sells.reduce((sum, row) => (new Date(row.at).toISOString().slice(0, 10) === day ? sum + row.pnl : sum), 0);
  return pnl <= -DAILY_LOSS_CAP * startEquity;
}

export function reentryBlocked(input: {
  mint: string;
  sells: { mint: string; pnl: number; at: number }[];
  buys: { mint: string; at: number }[];
  now: number;
  /** Buys before this stamp belong to the previous rule set and do not count. */
  strategySince?: number | null;
}): string | null {
  const recentLoss = input.sells.find((row) => row.mint === input.mint && row.pnl < 0 && input.now - row.at < LOSS_COOLDOWN_MS);
  if (recentLoss) return "stop-out blocks this mint for 24h";
  const day = new Date(input.now).toISOString().slice(0, 10);
  const buysToday = input.buys.filter((row) => {
    if (row.mint !== input.mint) return false;
    if (input.strategySince != null && row.at < input.strategySince) return false;
    return new Date(row.at).toISOString().slice(0, 10) === day;
  }).length;
  if (buysToday >= MAX_BUYS_PER_DAY) return "re-entry already used today";
  return null;
}

/** A pool this thin at the uncapped size is skipped. Between 0.6% and this, the size is cut instead. */
export function thinPoolSkip(fullSizeImpact: number): string | null {
  if (!(fullSizeImpact > GAP_IMPACT_SKIP + 1e-12)) return null;
  return `impact ${(fullSizeImpact * 100).toFixed(2)}% > 1.5% (pool trop mince)`;
}

/** Skip a buy that is likely to gap through its stop. Unknown wick or trade counts do not pass the check. */
export function gapEntryBlock(input: {
  liquidityUsd: number;
  wickPct: number | null;
  stopPct: number;
  buysH1: number | null;
  sellsH1: number | null;
}): string | null {
  if (!(input.liquidityUsd >= GAP_MIN_LIQUIDITY)) {
    return `liq $${Math.round(input.liquidityUsd / 1000)}k < $${GAP_MIN_LIQUIDITY / 1000}k`;
  }
  if (input.wickPct != null && input.stopPct > 0 && input.wickPct > input.stopPct * GAP_WICK_MULT + 1e-12) {
    return `range ${(input.wickPct * 100).toFixed(1)}% > ${(GAP_WICK_MULT * input.stopPct * 100).toFixed(1)}% stop`;
  }
  if (input.buysH1 != null && input.sellsH1 != null) {
    const txns = input.buysH1 + input.sellsH1;
    if (txns < GAP_MIN_TXNS) return `thin tape ${Math.round(txns)} trades/h`;
    if (Math.min(input.buysH1, input.sellsH1) === 0) return `one-sided tape ${Math.round(txns)} trades/h`;
  }
  return null;
}

/** Expected cost of a round trip. The slippage cap is a reject limit, not a fee that is always paid. */
export function expectedRoundTripPct(swapFeePct: number): number {
  return Math.max(0, swapFeePct) * 2 + 0.002;
}

export type Perf = {
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  avgWin: number;
  avgLoss: number;
  payoff: number;
  expectancyUsd: number;
  expectancyR: number;
  profitFactor: number;
  maxDrawdown: number;
  fees: number;
  dailyPnl: number;
  /** Extra dollars lost because a stop filled through the quote, past the stop price. */
  gapSlippage: number;
};

export function summarizePerformance(input: {
  sells: { pnl: number; risk: number; at: number; fees?: number; gapUsd?: number }[];
  equity: { equity: number }[];
  startEquity: number;
  now: number;
}): Perf {
  const wins = input.sells.filter((row) => row.pnl > 0);
  const losses = input.sells.filter((row) => row.pnl <= 0);
  const avgWin = wins.length ? wins.reduce((s, r) => s + r.pnl, 0) / wins.length : 0;
  const avgLoss = losses.length ? Math.abs(losses.reduce((s, r) => s + r.pnl, 0) / losses.length) : 0;
  const grossWin = wins.reduce((s, r) => s + r.pnl, 0);
  const grossLoss = Math.abs(losses.reduce((s, r) => s + r.pnl, 0));
  const winRate = input.sells.length ? wins.length / input.sells.length : 0;
  const lossRate = 1 - winRate;
  const rs = input.sells.filter((row) => row.risk > 0).map((row) => row.pnl / row.risk);
  let peak = 0;
  let maxDd = 0;
  for (const point of input.equity) {
    peak = Math.max(peak, point.equity);
    if (peak > 0) maxDd = Math.max(maxDd, (peak - point.equity) / peak);
  }
  const day = new Date(input.now).toISOString().slice(0, 10);
  return {
    trades: input.sells.length,
    wins: wins.length,
    losses: losses.length,
    winRate,
    avgWin,
    avgLoss,
    payoff: avgLoss > 0 ? avgWin / avgLoss : avgWin > 0 ? Infinity : 0,
    expectancyUsd: input.sells.length ? input.sells.reduce((s, r) => s + r.pnl, 0) / input.sells.length : 0,
    expectancyR: rs.length ? rs.reduce((s, r) => s + r, 0) / rs.length : winRate * (avgLoss > 0 ? avgWin / avgLoss : 0) - lossRate,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : 0,
    maxDrawdown: maxDd,
    fees: input.sells.reduce((s, r) => s + (r.fees ?? 0), 0),
    dailyPnl: input.sells.reduce((s, r) => (new Date(r.at).toISOString().slice(0, 10) === day ? s + r.pnl : s), 0),
    gapSlippage: input.sells.reduce((s, r) => s + (r.gapUsd ?? 0), 0),
  };
}
