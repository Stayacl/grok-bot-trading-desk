import { priceForNet } from "./costs";

export type ExitCost = {
  tokens: number;
  cost: number;
  liquidityUsd: number;
  swapFeePct: number;
  platformFeePct: number;
  networkFeeUsd: number;
};

export type TradeView = {
  entry: number;
  initialStop: number;
  stop: number;
  tp1: number;
  breakeven: number;
  trailStop: number | null;
  beActive: boolean;
  partialDone: boolean;
  r: number;
  riskPct: number;
};

/** Display levels for an open trade. Mirrors the live stop and the +1.5R partial; does not place orders. */
export function tradeView(input: {
  entry: number;
  initialStop: number;
  stop: number;
  tpDone: number;
  sizeUsd: number;
  realized: number;
  unrealized: number;
  stopLossPct: number;
  exit: ExitCost;
}): TradeView {
  const entry = input.entry > 0 ? input.entry : 0;
  const initial = input.initialStop > 0 && input.initialStop < entry ? input.initialStop : input.stop > 0 && input.stop < entry ? input.stop : entry * (1 - input.stopLossPct);
  const riskPct = entry > initial && initial > 0 ? Math.min(0.25, Math.max(0.03, (entry - initial) / entry)) : input.stopLossPct;
  const priced = input.exit.tokens > 0 && input.exit.cost > 0;
  const tp1 = priced ? priceForNet(input.exit, 1.5 * riskPct) : entry * (1 + 1.5 * riskPct);
  const breakeven = priced ? priceForNet(input.exit, 0) : entry;
  const partialDone = input.tpDone >= 1;
  const trailActive = initial > 0 && input.stop > initial * 1.001;
  const beActive = partialDone || (trailActive && breakeven > 0 && input.stop >= breakeven * 0.995);
  const riskUsd = Math.max(0, (input.sizeUsd > 0 ? input.sizeUsd : input.exit.cost) * riskPct);
  const r = riskUsd > 0 ? (input.unrealized + input.realized) / riskUsd : 0;
  return {
    entry,
    initialStop: initial,
    stop: input.stop > 0 ? input.stop : initial,
    tp1,
    breakeven,
    trailStop: trailActive ? input.stop : null,
    beActive,
    partialDone,
    r,
    riskPct,
  };
}
