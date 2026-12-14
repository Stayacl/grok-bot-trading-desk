import { planExit, priceForNet, type FeeBreakdown } from "./costs";

export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const SOL_MINT = "So11111111111111111111111111111111111111112";
export const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]+$/;

export function isPubkey(value: string): boolean {
  return value.length >= 32 && value.length <= 44 && BASE58.test(value);
}

export function cleanSymbol(raw: string | undefined | null): string {
  const t = (raw ?? "").replace(/[^A-Za-z0-9]/g, "").slice(0, 12).toUpperCase();
  return t || "???";
}

const MAJOR_SYMBOLS = new Set([
  "SOL", "WSOL", "USDC", "USDT", "USD1", "PYUSD", "USDS", "UXD", "USDH",
  "JITOSOL", "MSOL", "BSOL", "JUPSOL", "INF", "STSOL", "BONKSOL", "HSOL", "DSOL",
  "LAINESOL", "SCNSOL", "VSOL", "HUBSOL", "PICOSOL", "CLOCKSOL", "JITO",
  "WETH", "WBTC", "CBBTC", "TBTC",
]);

export function isMajorMint(mint: string): boolean {
  return mint === SOL_MINT || mint === USDC_MINT || mint === USDT_MINT;
}

/** Base-token majors: wrapped SOL, stables, LSTs, and wrapped BTC/ETH. */
export function isMajorAsset(mint: string, symbol?: string | null): boolean {
  if (isMajorMint(mint)) return true;
  return MAJOR_SYMBOLS.has(cleanSymbol(symbol));
}

export type Settings = {
  scanIntervalSec: number;
  minLiquidityUsd: number;
  minAgeHours: number;
  maxAgeDays: number;
  riskPct: number;
  maxPositionPct: number;
  stopLossPct: number;
  buyScoreMin: number;
  takeProfitLadder: number[];
  takeProfitFractions: number[];
  trailingActivatePct: number;
  trailingDistancePct: number;
  timeStopSec: number;
  slippageBps: number;
  liveEnabled: boolean;
  autoApprove: boolean;
  capitalCapUsd: number;
  startingEquityUsd: number;
  maxOpenPositions: number;
  killed: boolean;
  defaultSwapFeePct: number;
  baseFeeLamports: number;
  priorityFeeLamports: number;
  platformFeePct: number;
  maxRoundTripPct: number;
  resetBook: boolean;
};

export const DEFAULT_SETTINGS: Settings = {
  scanIntervalSec: 75,
  minLiquidityUsd: 30_000,
  minAgeHours: 1,
  maxAgeDays: 7,
  riskPct: 0.02,
  maxPositionPct: 0.02,
  stopLossPct: 0.08,
  buyScoreMin: 70,
  takeProfitLadder: [0.12, 0.25, 0.45],
  takeProfitFractions: [0.34, 0.33, 0.33],
  trailingActivatePct: 0.08,
  trailingDistancePct: 0.06,
  timeStopSec: 900,
  slippageBps: 100,
  liveEnabled: false,
  autoApprove: false,
  capitalCapUsd: 10_000,
  startingEquityUsd: 10_000,
  maxOpenPositions: 8,
  killed: false,
  defaultSwapFeePct: 0.005,
  baseFeeLamports: 5_000,
  priorityFeeLamports: 50_000,
  platformFeePct: 0,
  maxRoundTripPct: 0.03,
  resetBook: false,
};

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

function num(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function ladder(value: unknown, fallback: number[], min: number, max: number): number[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 4) return fallback;
  const out: number[] = [];
  for (const item of value) {
    const n = num(item, NaN);
    if (!Number.isFinite(n)) return fallback;
    out.push(clamp(n, min, max));
  }
  for (let i = 1; i < out.length; i++) {
    if (out[i] <= out[i - 1]) return fallback;
  }
  return out;
}

/** Accepts a partial JSON body and returns a full, clamped settings object. */
export function sanitizeSettings(input: unknown, base: Settings = DEFAULT_SETTINGS): Settings {
  const src = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
  const fractions = ladder(src.takeProfitFractions, base.takeProfitFractions, 0.05, 0.9);
  const fractionSum = fractions.reduce((a, b) => a + b, 0);
  return {
    scanIntervalSec: Math.round(clamp(num(src.scanIntervalSec, base.scanIntervalSec), 60, 3600)),
    minLiquidityUsd: clamp(num(src.minLiquidityUsd, base.minLiquidityUsd), 1_000, 5_000_000),
    minAgeHours: clamp(num(src.minAgeHours, base.minAgeHours), 0.25, 72),
    maxAgeDays: clamp(num(src.maxAgeDays, base.maxAgeDays), 0.5, 30),
    riskPct: clamp(num(src.riskPct, base.riskPct), 0.005, 0.02),
    maxPositionPct: clamp(num(src.maxPositionPct, base.maxPositionPct), 0.01, 0.25),
    stopLossPct: clamp(num(src.stopLossPct, base.stopLossPct), 0.03, 0.25),
    buyScoreMin: Math.round(clamp(num(src.buyScoreMin, base.buyScoreMin), 50, 90)),
    takeProfitLadder: ladder(src.takeProfitLadder, base.takeProfitLadder, 0.04, 3),
    takeProfitFractions: fractionSum > 0.99 ? fractions.map((f) => f / fractionSum) : base.takeProfitFractions,
    trailingActivatePct: clamp(num(src.trailingActivatePct, base.trailingActivatePct), 0.03, 0.8),
    trailingDistancePct: clamp(num(src.trailingDistancePct, base.trailingDistancePct), 0.02, 0.25),
    timeStopSec: Math.round(clamp(num(src.timeStopSec, base.timeStopSec), 60, 7200)),
    slippageBps: Math.round(clamp(num(src.slippageBps, base.slippageBps), 10, 300)),
    liveEnabled: bool(src.liveEnabled, base.liveEnabled),
    autoApprove: bool(src.autoApprove, base.autoApprove),
    capitalCapUsd: clamp(num(src.capitalCapUsd, base.capitalCapUsd), 1, 1_000_000),
    startingEquityUsd: base.startingEquityUsd,
    maxOpenPositions: Math.round(clamp(num(src.maxOpenPositions, base.maxOpenPositions), 1, 10)),
    killed: base.killed,
    defaultSwapFeePct: clamp(num(src.defaultSwapFeePct, base.defaultSwapFeePct), 0.001, 0.02),
    baseFeeLamports: Math.round(clamp(num(src.baseFeeLamports, base.baseFeeLamports), 5_000, 1_000_000)),
    priorityFeeLamports: Math.round(clamp(num(src.priorityFeeLamports, base.priorityFeeLamports), 0, 2_000_000)),
    platformFeePct: clamp(num(src.platformFeePct, base.platformFeePct), 0, 0.01),
    maxRoundTripPct: clamp(num(src.maxRoundTripPct, base.maxRoundTripPct), 0.005, 0.15),
    resetBook: bool(src.resetBook, false),
  };
}

export function positionSizeUsd(equity: number, cash: number, settings: Settings): number {
  if (!(equity > 0) || !(cash > 0) || !(settings.stopLossPct > 0)) return 0;
  const byRisk = (settings.riskPct * equity) / settings.stopLossPct;
  const byCap = settings.maxPositionPct * equity;
  const size = Math.min(byRisk, byCap, cash);
  if (size < 1) return 0;
  return Math.round(size * 100) / 100;
}

export type AgeFilter = { ok: true; ageHours: number } | { ok: false; reason: string };

/** DexScreener usually sends milliseconds. A few payloads send unix seconds. */
export function createdAtMs(value: number | null | undefined): number | null {
  if (value == null || !Number.isFinite(value) || value <= 0) return null;
  return value < 1e12 ? value * 1000 : value;
}

export function filterPair(input: {
  liquidityUsd: number | null;
  createdAtMs: number | null;
  now: number;
  settings: Pick<Settings, "minLiquidityUsd" | "minAgeHours" | "maxAgeDays">;
}): AgeFilter {
  const liq = input.liquidityUsd ?? 0;
  if (!(liq >= input.settings.minLiquidityUsd)) {
    return { ok: false, reason: `liquidité $${Math.round(liq).toLocaleString("en-US")} < $${Math.round(input.settings.minLiquidityUsd).toLocaleString("en-US")}` };
  }
  const created = createdAtMs(input.createdAtMs);
  if (created == null) {
    return { ok: false, reason: "âge inconnu" };
  }
  const ageHours = (input.now - created) / 3_600_000;
  if (ageHours < input.settings.minAgeHours) {
    return { ok: false, reason: `âge ${ageHours.toFixed(1)} h < ${input.settings.minAgeHours} h` };
  }
  const maxHours = input.settings.maxAgeDays * 24;
  if (ageHours > maxHours) {
    return { ok: false, reason: `âge ${(ageHours / 24).toFixed(1)} j > ${input.settings.maxAgeDays} j` };
  }
  return { ok: true, ageHours };
}

export type Verdict = "VALIDÉ" | "PRUDENCE" | "BLOQUÉ";

export type RiskInput = {
  mintAuthority: string | null;
  freezeAuthority: string | null;
  rugged: boolean;
  scoreNormalised: number | null;
  lpLockedPct: number | null;
  topHolderPct: number | null;
  insiderHolderPct: number;
  dangerRisks: string[];
};

export function classifyRisk(input: RiskInput): { verdict: Verdict; reason: string } {
  if (input.rugged) return { verdict: "BLOQUÉ", reason: "signalé comme rug" };
  if (input.mintAuthority) return { verdict: "BLOQUÉ", reason: "autorité de mint encore active" };
  if (input.freezeAuthority) return { verdict: "BLOQUÉ", reason: "autorité de gel encore active" };
  if (input.dangerRisks.length > 0) {
    return { verdict: "BLOQUÉ", reason: input.dangerRisks[0] };
  }
  if (input.insiderHolderPct >= 15) {
    return { verdict: "BLOQUÉ", reason: `insiders ${input.insiderHolderPct.toFixed(0)}%` };
  }
  if (input.topHolderPct != null && input.topHolderPct > 40) {
    return { verdict: "BLOQUÉ", reason: `top holder ${input.topHolderPct.toFixed(0)}%` };
  }
  if (input.lpLockedPct != null && input.lpLockedPct < 50) {
    return { verdict: "BLOQUÉ", reason: `LP verrouillée ${input.lpLockedPct.toFixed(0)}%` };
  }
  const score = input.scoreNormalised;
  if (score != null && score > 40) {
    return { verdict: "BLOQUÉ", reason: `score RugCheck ${Math.round(score)}` };
  }

  const prudence: string[] = [];
  if (input.lpLockedPct == null) prudence.push("LP inconnue");
  else if (input.lpLockedPct < 80) prudence.push(`LP ${input.lpLockedPct.toFixed(0)}%`);
  if (input.topHolderPct == null) prudence.push("concentration inconnue");
  else if (input.topHolderPct > 20) prudence.push(`top holder ${input.topHolderPct.toFixed(0)}%`);
  if (input.insiderHolderPct > 0) prudence.push(`insiders ${input.insiderHolderPct.toFixed(0)}%`);
  if (score == null) prudence.push("score indisponible");
  else if (score > 20) prudence.push(`score ${Math.round(score)}`);

  if (prudence.length > 0) return { verdict: "PRUDENCE", reason: prudence.join(" · ") };
  return {
    verdict: "VALIDÉ",
    reason: `mint/gel révoqués · LP ${input.lpLockedPct!.toFixed(0)}% · top ${input.topHolderPct!.toFixed(0)}% · score ${Math.round(score!)}`,
  };
}

export type BookPosition = {
  entry: number;
  entryMid: number;
  mark: number;
  peak: number;
  initialTokens: number;
  tokenAmount: number;
  costLeft: number;
  stopPrice: number;
  initialStop?: number;
  tpDone: number;
  openedAtMs: number;
  realized: number;
  liquidityUsd: number;
  swapFeePct: number;
  platformFeePct: number;
  networkFeeUsd: number;
  feesUsd: number;
};

export type ExitAction =
  | { kind: "hold"; position: BookPosition }
  | { kind: "sell"; position: BookPosition; tokens: number; reason: string; fractionLabel: string };

function exitInput(pos: BookPosition, mid: number, tokens: number, cost: number) {
  return {
    mid,
    tokens,
    cost,
    liquidityUsd: pos.liquidityUsd,
    swapFeePct: pos.swapFeePct,
    platformFeePct: pos.platformFeePct,
    networkFeeUsd: pos.networkFeeUsd,
  };
}

/** A stop or trail that the quote has gapped through fills at the stop, not at the print. */
export function exitMidFor(reason: string, quote: number, stop: number): number {
  const protective = reason === "stop-loss" || reason === "trailing stop";
  if (protective && stop > 0 && quote > 0 && quote < stop) return stop;
  return quote;
}

/** The stop is a price. +1.5R still requires the net profit after costs. No clock exit.
 *  After the partial fills, the stop on the remainder is at least break-even. */
export function managePosition(pos: BookPosition, price: number, now: number, settings: Settings): ExitAction {
  void now;
  const next: BookPosition = { ...pos, mark: price, peak: Math.max(pos.peak, price) };
  if (!(price > 0) || !(next.tokenAmount > 0) || !(next.costLeft > 0)) return { kind: "hold", position: next };

  const entry = next.entry > 0 ? next.entry : next.entryMid;
  const anchor = next.initialStop && next.initialStop > 0 && next.initialStop < entry ? next.initialStop : next.stopPrice;
  const riskPct = entry > anchor && anchor > 0 ? Math.min(0.25, Math.max(0.03, (entry - anchor) / entry)) : settings.stopLossPct;
  const full = planExit(exitInput(next, price, next.tokenAmount, next.costLeft));
  const atPeak = planExit(exitInput(next, next.peak, next.tokenAmount, next.costLeft));
  const breakEven = priceForNet(exitInput(next, 0, next.tokenAmount, next.costLeft), 0);
  if (next.tpDone >= 1 && breakEven > next.stopPrice) next.stopPrice = breakEven;
  const trailed = priceForNet(exitInput(next, 0, next.tokenAmount, next.costLeft), Math.max(0, atPeak.pnlPct - riskPct));
  if (atPeak.pnlPct >= 1.5 * riskPct && trailed > next.stopPrice) next.stopPrice = trailed;

  if (next.tpDone === 0 && full.pnlPct >= 1.5 * riskPct) {
    if (breakEven > next.stopPrice) next.stopPrice = breakEven;
    const sellTokens = Math.min(next.tokenAmount, next.initialTokens * 0.5);
    if (sellTokens > 0 && sellTokens < next.tokenAmount * 0.98) {
      return {
        kind: "sell",
        position: next,
        tokens: sellTokens,
        reason: "take-profit +1.5R",
        fractionLabel: "50%",
      };
    }
  }

  if (next.stopPrice > 0 && price <= next.stopPrice) {
    const raised = next.initialStop != null && next.stopPrice > next.initialStop * 1.001 && next.tpDone === 0;
    return {
      kind: "sell",
      position: next,
      tokens: next.tokenAmount,
      reason: raised ? "trailing stop" : "stop-loss",
      fractionLabel: "100%",
    };
  }

  return { kind: "hold", position: next };
}

export function applySell(pos: BookPosition, tokens: number, mid: number, impactPct?: number | null): {
  position: BookPosition;
  proceeds: number;
  pnl: number;
  costSold: number;
  fees: FeeBreakdown;
  fill: number;
} {
  const sold = Math.min(Math.max(tokens, 0), pos.tokenAmount);
  const frac = pos.tokenAmount > 0 ? sold / pos.tokenAmount : 0;
  const costSold = pos.costLeft * frac;
  const exit = planExit({ ...exitInput(pos, mid, sold, costSold), impactPct });
  return {
    position: {
      ...pos,
      tokenAmount: pos.tokenAmount - sold,
      costLeft: pos.costLeft - costSold,
      realized: pos.realized + exit.pnl,
      mark: mid,
      feesUsd: pos.feesUsd + exit.fees.feeUsd,
    },
    proceeds: exit.proceeds,
    pnl: exit.pnl,
    costSold,
    fees: exit.fees,
    fill: exit.fill,
  };
}

export type LiveGateInput = {
  liveEnabled: boolean;
  killed: boolean;
  walletPresent: boolean;
  rpcPresent: boolean;
  approved: boolean;
  autoApprove: boolean;
  deployedUsd: number;
  sizeUsd: number;
  capitalCapUsd: number;
  slippageBps: number;
  verdict: string | null;
};

export function liveSendBlockers(input: LiveGateInput): string[] {
  const reasons: string[] = [];
  if (!input.liveEnabled) reasons.push("mode réel désactivé");
  if (input.killed) reasons.push("arrêt d'urgence");
  if (!input.walletPresent) reasons.push("WALLET_PRIVATE_KEY absent");
  if (!input.rpcPresent) reasons.push("SOLANA_RPC_URL absent");
  if (!input.approved && !input.autoApprove) reasons.push("approbation manuelle requise");
  if (input.deployedUsd + input.sizeUsd > input.capitalCapUsd + 1e-6) reasons.push("plafond de capital atteint");
  if (input.slippageBps < 10 || input.slippageBps > 300) reasons.push("slippage hors limite");
  if (input.verdict !== "VALIDÉ") reasons.push("jeton non validé");
  if (!(input.sizeUsd > 0)) reasons.push("taille nulle");
  return reasons;
}

export function redact(text: string): string {
  let out = text;
  const secret = process.env.WALLET_PRIVATE_KEY?.trim();
  if (secret && secret.length >= 32) out = out.split(secret).join("[clé]");
  const rpc = process.env.SOLANA_RPC_URL?.trim();
  if (rpc && rpc.length >= 12 && /key|token|api/i.test(rpc)) out = out.split(rpc).join("[rpc]");
  return out.replace(/[1-9A-HJ-NP-Za-km-z]{80,}/g, "[secret]");
}
