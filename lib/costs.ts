export type FeeBreakdown = {
  swapFeePct: number;
  impactPct: number;
  platformFeePct: number;
  networkFeeUsd: number;
  swapFeeUsd: number;
  impactUsd: number;
  platformFeeUsd: number;
  feeUsd: number;
  fill: number;
};

function impactReserve(input: {
  quoteNotional: number;
  quoteImpact: number | null;
  liquidityUsd: number;
}): number | null {
  if (input.quoteImpact != null && input.quoteImpact > 0 && input.quoteImpact < 0.95 && input.quoteNotional > 0) {
    return (input.quoteNotional * (1 - input.quoteImpact)) / input.quoteImpact;
  }
  if (input.liquidityUsd > 0) return input.liquidityUsd / 2;
  return null;
}

/** One-way impact of `notional` on the quote's implied reserve, or on half the pool. */
export function impactAtNotional(input: {
  notional: number;
  quoteNotional: number;
  quoteImpact: number | null;
  liquidityUsd: number;
}): number {
  const reserve = impactReserve(input);
  if (reserve == null || !(reserve > 0) || !(input.notional > 0)) return 1;
  return input.notional / (reserve + input.notional);
}

/** Largest notional whose one-way impact is at most `cap`, using the quote's implied reserve or half the pool. */
export function capNotionalForImpact(input: {
  desired: number;
  quoteNotional: number;
  quoteImpact: number | null;
  liquidityUsd: number;
  cap?: number;
}): { notional: number; impactPct: number } {
  const cap = input.cap ?? 0.006;
  const reserve = impactReserve(input);
  if (reserve == null || !(reserve > 0) || !(cap > 0) || !(cap < 1) || !(input.desired > 0)) {
    return { notional: 0, impactPct: 1 };
  }
  const maxSize = (cap * reserve) / (1 - cap);
  const notional = Math.round(Math.min(input.desired, Math.max(0, maxSize)) * 100) / 100;
  const impactPct = notional > 0 ? notional / (reserve + notional) : cap;
  return { notional, impactPct };
}

/** Constant-product impact against the quote-side reserve (half the pool). */
export function impactFromLiquidity(sizeUsd: number, liquidityUsd: number): number {
  if (!(sizeUsd > 0)) return 0;
  if (!(liquidityUsd > 0)) return 0.01;
  const reserve = liquidityUsd / 2;
  return sizeUsd / (reserve + sizeUsd);
}

export function networkFeeUsd(solPriceUsd: number, baseLamports: number, priorityLamports: number): number {
  if (!(solPriceUsd > 0)) return 0;
  const lamports = Math.max(0, baseLamports) + Math.max(0, priorityLamports);
  return (lamports / 1_000_000_000) * solPriceUsd;
}

export function roundTripCostPct(input: {
  impactPct: number;
  swapFeePct: number;
  platformFeePct: number;
  networkFeeUsd: number;
  notionalUsd: number;
}): number {
  const variable = 2 * (input.impactPct + input.swapFeePct + input.platformFeePct);
  const network = input.notionalUsd > 0 ? (2 * input.networkFeeUsd) / input.notionalUsd : 1;
  return variable + network;
}

export function feeFromPair(pair: { labels?: string[]; feeBps?: number; fee?: number } | null | undefined): number | null {
  if (!pair) return null;
  if (typeof pair.feeBps === "number" && pair.feeBps > 0 && pair.feeBps <= 200) return pair.feeBps / 10_000;
  if (typeof pair.fee === "number" && pair.fee > 0 && pair.fee <= 0.02) return pair.fee;
  for (const label of pair.labels ?? []) {
    const match = /(\d+(?:\.\d+)?)\s*%/.exec(label);
    if (!match) continue;
    const pct = Number(match[1]) / 100;
    if (pct >= 0.0001 && pct <= 0.02) return pct;
  }
  return null;
}

type RouteHop = { swapInfo?: { feeAmount?: string; feeMint?: string } };

/** Pool fee implied by route hops charged in the input mint. Null when the quote does not say. */
export function feePctFromRoute(quote: {
  inAmount?: unknown;
  swapUsdValue?: unknown;
  routePlan?: RouteHop[];
}, inputMint: string): number | null {
  const usd = Number(quote.swapUsdValue);
  const inAmount = Number(quote.inAmount);
  if (!(usd > 0) || !(inAmount > 0)) return null;
  let feeUsd = 0;
  let saw = false;
  for (const hop of quote.routePlan ?? []) {
    const fee = Number(hop.swapInfo?.feeAmount);
    if (!(fee > 0) || hop.swapInfo?.feeMint !== inputMint) continue;
    feeUsd += (fee / inAmount) * usd;
    saw = true;
  }
  return saw ? feeUsd / usd : null;
}

export function describeFees(fees: FeeBreakdown): string {
  const usd = (value: number) => `$${value.toFixed(2)}`;
  const pct = (value: number) => `${(value * 100).toFixed(2)}%`;
  return `frais ${usd(fees.feeUsd)} (pool ${pct(fees.swapFeePct)} · impact ${pct(fees.impactPct)} · réseau ${usd(fees.networkFeeUsd)} · platef. ${pct(fees.platformFeePct)})`;
}

export type EntryPlan =
  | { ok: false; reason: string }
  | {
      ok: true;
      mid: number;
      fill: number;
      tokens: number;
      notional: number;
      cost: number;
      roundTripPct: number;
      fees: FeeBreakdown;
    };

export function planEntry(input: {
  mid: number;
  notionalUsd: number;
  liquidityUsd: number;
  swapFeePct: number;
  platformFeePct: number;
  networkFeeUsd: number;
  impactPct?: number | null;
  slippageCap: number;
  maxRoundTripPct: number;
}): EntryPlan {
  const { mid, notionalUsd: notional } = input;
  if (!(mid > 0) || !(notional > 0)) return { ok: false, reason: "prix ou taille nulle" };
  const impact = input.impactPct != null && input.impactPct >= 0 ? input.impactPct : impactFromLiquidity(notional, input.liquidityUsd);
  if (impact > input.slippageCap + 1e-12) {
    return { ok: false, reason: `impact ${(impact * 100).toFixed(2)}% au-dessus du slippage` };
  }
  const roundTripPct = roundTripCostPct({
    impactPct: impact,
    swapFeePct: input.swapFeePct,
    platformFeePct: input.platformFeePct,
    networkFeeUsd: input.networkFeeUsd,
    notionalUsd: notional,
  });
  if (roundTripPct > input.maxRoundTripPct + 1e-12) {
    return { ok: false, reason: `aller-retour ${(roundTripPct * 100).toFixed(2)}% > ${(input.maxRoundTripPct * 100).toFixed(2)}%` };
  }
  const fill = mid * (1 + impact);
  const swapFeeUsd = notional * input.swapFeePct;
  const platformFeeUsd = (notional - swapFeeUsd) * input.platformFeePct;
  const afterFees = notional - swapFeeUsd - platformFeeUsd;
  const impactUsd = afterFees * (impact / (1 + impact));
  const tokens = (afterFees - impactUsd) / mid;
  const fees: FeeBreakdown = {
    swapFeePct: input.swapFeePct,
    impactPct: impact,
    platformFeePct: input.platformFeePct,
    networkFeeUsd: input.networkFeeUsd,
    swapFeeUsd,
    impactUsd,
    platformFeeUsd,
    feeUsd: swapFeeUsd + platformFeeUsd + impactUsd + input.networkFeeUsd,
    fill,
  };
  return {
    ok: true,
    mid,
    fill,
    tokens,
    notional,
    cost: notional + input.networkFeeUsd,
    roundTripPct,
    fees,
  };
}

export type RiskSize = {
  notional: number;
  stopPct: number;
  lossUsd: number;
};

function lossIfStopped(
  input: {
    mid: number;
    notional: number;
    stopPct: number;
    liquidityUsd: number;
    swapFeePct: number;
    platformFeePct: number;
    networkFeeUsd: number;
    impactPct?: number | null;
    slippageCap: number;
    maxRoundTripPct: number;
  },
): { loss: number; roundTripPct: number } | null {
  const entry = planEntry({
    mid: input.mid,
    notionalUsd: input.notional,
    liquidityUsd: input.liquidityUsd,
    swapFeePct: input.swapFeePct,
    platformFeePct: input.platformFeePct,
    networkFeeUsd: input.networkFeeUsd,
    impactPct: input.impactPct,
    slippageCap: input.slippageCap,
    maxRoundTripPct: input.maxRoundTripPct,
  });
  if (!entry.ok) return null;
  const exit = planExit({
    mid: entry.fill * (1 - input.stopPct),
    tokens: entry.tokens,
    cost: entry.cost,
    liquidityUsd: input.liquidityUsd,
    swapFeePct: input.swapFeePct,
    platformFeePct: input.platformFeePct,
    networkFeeUsd: input.networkFeeUsd,
  });
  return { loss: Math.max(0, -exit.pnl), roundTripPct: entry.roundTripPct };
}

/** Largest notional whose exit at the stop, after both-way fees and impact, loses at most riskUsd.
 *  The stop is at least twice the round trip below the fill, so the entry spread is not the stop. */
export function notionalForRisk(input: {
  riskUsd: number;
  maxNotional: number;
  mid: number;
  stopPct: number;
  liquidityUsd: number;
  swapFeePct: number;
  platformFeePct: number;
  networkFeeUsd: number;
  impactPct?: number | null;
  slippageCap: number;
  maxRoundTripPct: number;
}): RiskSize {
  const empty = { notional: 0, stopPct: input.stopPct, lossUsd: 0 };
  if (!(input.riskUsd > 0) || !(input.maxNotional >= 1) || !(input.mid > 0) || !(input.stopPct > 0)) return empty;
  const probe = Math.min(input.maxNotional, Math.max(1, input.riskUsd / input.stopPct));
  const probed = lossIfStopped({ ...input, notional: probe, stopPct: input.stopPct });
  const stopPct = Math.min(0.45, Math.max(input.stopPct, probed ? 2 * probed.roundTripPct : 0));
  let lo = 1;
  let hi = input.maxNotional;
  let best = 0;
  let lossUsd = 0;
  for (let i = 0; i < 22; i++) {
    const notional = (lo + hi) / 2;
    const lost = lossIfStopped({ ...input, notional, stopPct });
    if (lost && lost.loss <= input.riskUsd + 1e-6) {
      best = notional;
      lossUsd = lost.loss;
      lo = notional;
    } else {
      hi = notional;
    }
  }
  if (best < 1) return { notional: 0, stopPct, lossUsd: 0 };
  const notional = Math.round(best * 100) / 100;
  const final = lossIfStopped({ ...input, notional, stopPct });
  if (final && final.loss <= input.riskUsd + 0.01) return { notional, stopPct, lossUsd: final.loss };
  const fallback = Math.floor((best - 0.05) * 100) / 100;
  const again = fallback >= 1 ? lossIfStopped({ ...input, notional: fallback, stopPct }) : null;
  if (!again || again.loss > input.riskUsd + 0.01) return { notional: 0, stopPct, lossUsd: 0 };
  return { notional: fallback, stopPct, lossUsd: again.loss };
}

/** Largest notional that stays within 2% of pool liquidity and still clears slippage and round-trip caps. */
export function fitEntrySize(input: {
  desiredUsd: number;
  mid: number;
  liquidityUsd: number;
  swapFeePct: number;
  platformFeePct: number;
  networkFeeUsd: number;
  slippageCap: number;
  maxRoundTripPct: number;
}): number {
  const poolCap = input.liquidityUsd > 0 ? input.liquidityUsd * 0.02 : 0;
  const ceiling = Math.min(input.desiredUsd, poolCap);
  if (!(ceiling >= 1) || !(input.mid > 0)) return 0;
  const accepts = (notional: number) =>
    planEntry({
      mid: input.mid,
      notionalUsd: notional,
      liquidityUsd: input.liquidityUsd,
      swapFeePct: input.swapFeePct,
      platformFeePct: input.platformFeePct,
      networkFeeUsd: input.networkFeeUsd,
      slippageCap: input.slippageCap,
      maxRoundTripPct: input.maxRoundTripPct,
    }).ok;
  if (accepts(ceiling)) return Math.round(ceiling * 100) / 100;
  let lo = 1;
  let hi = ceiling;
  let best = 0;
  for (let i = 0; i < 18; i++) {
    const mid = (lo + hi) / 2;
    if (accepts(mid)) {
      best = mid;
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return best >= 1 ? Math.round(best * 100) / 100 : 0;
}

export type ExitPlan = {
  fill: number;
  proceeds: number;
  pnl: number;
  pnlPct: number;
  fees: FeeBreakdown;
};

export function planExit(input: {
  mid: number;
  tokens: number;
  cost: number;
  liquidityUsd: number;
  swapFeePct: number;
  platformFeePct: number;
  networkFeeUsd: number;
  impactPct?: number | null;
}): ExitPlan {
  const midValue = input.tokens * input.mid;
  const impact = input.impactPct != null && input.impactPct >= 0
    ? input.impactPct
    : impactFromLiquidity(Math.max(midValue, 0), input.liquidityUsd);
  const fill = input.mid * (1 - Math.min(impact, 0.95));
  const gross = input.tokens * fill;
  const swapFeeUsd = gross * input.swapFeePct;
  const platformFeeUsd = (gross - swapFeeUsd) * input.platformFeePct;
  const impactUsd = Math.max(0, midValue - gross);
  const proceeds = gross - swapFeeUsd - platformFeeUsd - input.networkFeeUsd;
  const pnl = proceeds - input.cost;
  return {
    fill,
    proceeds,
    pnl,
    pnlPct: input.cost > 0 ? pnl / input.cost : 0,
    fees: {
      swapFeePct: input.swapFeePct,
      impactPct: impact,
      platformFeePct: input.platformFeePct,
      networkFeeUsd: input.networkFeeUsd,
      swapFeeUsd,
      impactUsd,
      platformFeeUsd,
      feeUsd: swapFeeUsd + platformFeeUsd + impactUsd + input.networkFeeUsd,
      fill,
    },
  };
}

/** Mid price at which an exit of this lot reaches targetNetPct after costs. */
export function priceForNet(input: Omit<Parameters<typeof planExit>[0], "mid">, targetNetPct: number): number {
  const ref = input.tokens > 0 && input.cost > 0 ? input.cost / input.tokens : 1;
  let lo = ref * 0.02;
  let hi = ref * 30;
  for (let i = 0; i < 48; i++) {
    const mid = (lo + hi) / 2;
    if (planExit({ ...input, mid }).pnlPct >= targetNetPct) hi = mid;
    else lo = mid;
  }
  return hi;
}
