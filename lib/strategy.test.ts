import assert from "node:assert/strict";
import test from "node:test";
import { capNotionalForImpact, impactAtNotional, notionalForRisk, planEntry, planExit } from "./costs";
import {
  atrPercent,
  cappedRiskPct,
  costGate,
  dailyLossHit,
  entryTier,
  gapEntryBlock,
  heatAllows,
  reentryBlocked,
  regimeFromChanges,
  recentWickPct,
  riskSizeUsd,
  thinPoolSkip,
  summarizePerformance,
} from "./strategy";

test("a 70 scores a quarter-percent probe and a quiet tape halves it", () => {
  assert.equal(entryTier(68, "on"), null);
  assert.deepEqual(entryTier(74, "on"), { riskPct: 0.0025, probe: true });
  assert.deepEqual(entryTier(84, "on"), { riskPct: 0.01, probe: false });
  assert.deepEqual(entryTier(74, "soft"), { riskPct: 0.00125, probe: true });
  assert.equal(entryTier(90, "hard"), null);
});

test("SOL above the short window is risk-on, a down hour is risk-off", () => {
  assert.equal(regimeFromChanges(1.2, -2), "RISK-ON");
  assert.equal(regimeFromChanges(-2, -1), "RISK-OFF");
  assert.equal(regimeFromChanges(null, null), "RISK-OFF");
});

test("a stop-out including both-way fees stays inside the risk budget", () => {
  const sized = notionalForRisk({
    riskUsd: 12.43,
    maxNotional: 500,
    mid: 0.001049,
    stopPct: 0.18,
    liquidityUsd: 70_000,
    swapFeePct: 0.005,
    platformFeePct: 0,
    networkFeeUsd: 0,
    impactPct: 0.0093,
    slippageCap: 0.05,
    maxRoundTripPct: 0.08,
  });
  assert.ok(sized.notional > 0);
  assert.ok(sized.notional < 12.43 / 0.18);
  assert.ok(sized.stopPct >= 2 * 0.028);
  assert.ok(sized.lossUsd <= 12.43 + 0.01);
  const entry = planEntry({
    mid: 0.001049,
    notionalUsd: sized.notional,
    liquidityUsd: 70_000,
    swapFeePct: 0.005,
    platformFeePct: 0,
    networkFeeUsd: 0,
    impactPct: 0.0093,
    slippageCap: 0.05,
    maxRoundTripPct: 0.08,
  });
  assert.equal(entry.ok, true);
  if (!entry.ok) return;
  const exit = planExit({
    mid: entry.fill * (1 - sized.stopPct),
    tokens: entry.tokens,
    cost: entry.cost,
    liquidityUsd: 70_000,
    swapFeePct: 0.005,
    platformFeePct: 0,
    networkFeeUsd: 0,
  });
  assert.ok(-exit.pnl <= 12.43 + 0.01);
});

test("a stop seven hours ago still blocks the mint", () => {
  const now = Date.parse("2026-12-14T18:00:00Z");
  assert.equal(
    reentryBlocked({ mint: "A", sells: [{ mint: "A", pnl: -10, at: now - 7 * 3_600_000 }], buys: [], now }),
    "stop-out blocks this mint for 24h",
  );
  assert.equal(
    reentryBlocked({ mint: "A", sells: [{ mint: "A", pnl: -10, at: now - 25 * 3_600_000 }], buys: [], now }),
    null,
  );
});

test("a thin pool or a wick inside the stop is refused", () => {
  assert.match(
    gapEntryBlock({ liquidityUsd: 22_000, wickPct: 0.02, stopPct: 0.08, buysH1: 40, sellsH1: 30 }) ?? "",
    /liq/,
  );
  assert.match(
    gapEntryBlock({ liquidityUsd: 80_000, wickPct: 0.07, stopPct: 0.08, buysH1: 40, sellsH1: 30 }) ?? "",
    /range/,
  );
  assert.match(
    gapEntryBlock({ liquidityUsd: 80_000, wickPct: 0.02, stopPct: 0.08, buysH1: 4, sellsH1: 3 }) ?? "",
    /thin/,
  );
  assert.equal(
    gapEntryBlock({ liquidityUsd: 80_000, wickPct: 0.04, stopPct: 0.08, buysH1: 30, sellsH1: 22 }),
    null,
  );
});

test("impact above 1.5% at the planned size is a thin pool", () => {
  const atFull = impactAtNotional({ notional: 168, quoteNotional: 168, quoteImpact: 0.0382, liquidityUsd: 80_000 });
  assert.ok(Math.abs(atFull - 0.0382) < 1e-9);
  assert.equal(thinPoolSkip(atFull), "impact 3.82% > 1.5% (pool trop mince)");
  assert.equal(thinPoolSkip(0.012), null);
});

test("a 2% quote is resized so the impact is 0.6%", () => {
  const capped = capNotionalForImpact({ desired: 200, quoteNotional: 200, quoteImpact: 0.02, liquidityUsd: 80_000 });
  assert.ok(capped.notional > 50 && capped.notional < 65, `notional ${capped.notional}`);
  assert.ok(capped.impactPct <= 0.006 + 1e-6);
  const already = capNotionalForImpact({ desired: 40, quoteNotional: 200, quoteImpact: 0.004, liquidityUsd: 80_000 });
  assert.equal(already.notional, 40);
});

test("a 5-minute wick larger than the stop is the skip signal", () => {
  const bars = [
    { h: 1, l: 0.97, c: 0.99 },
    { h: 1.02, l: 0.7, c: 0.98 },
  ];
  const wick = recentWickPct(bars, 6);
  assert.ok(wick != null && wick > 0.18);
  assert.ok(recentWickPct([{ h: 1, l: 0.95, c: 0.99 }], 6)! < 0.08);
});

test("1% risk and a 6% stop sizes to about 16.7% of equity, then the 5% cap", () => {
  assert.equal(riskSizeUsd(10_000, 10_000, 0.06, 0.01, 0.05), 500);
  assert.equal(riskSizeUsd(10_000, 10_000, 0.2, 0.01, 0.25), 500);
});

test("heat blocks a new risk that would push the book through 6%", () => {
  assert.equal(heatAllows(10_000, 500, 100), true);
  assert.equal(heatAllows(10_000, 550, 100), false);
});

test("the expected move must clear three times the round trip", () => {
  assert.equal(costGate(0.02, 0.012), false);
  assert.equal(costGate(0.05, 0.012), true);
});

test("a -3% day pauses new entries", () => {
  const now = Date.parse("2026-12-12T18:00:00Z");
  assert.equal(dailyLossHit([{ pnl: -320, at: now - 60_000 }], 10_000, now), true);
  assert.equal(dailyLossHit([{ pnl: -50, at: now - 60_000 }], 10_000, now), false);
});

test("a loss blocks the same mint for six hours and a second re-entry is refused", () => {
  const now = Date.parse("2026-12-13T15:00:00Z");
  assert.equal(
    reentryBlocked({ mint: "A", sells: [{ mint: "A", pnl: -10, at: now - 3_600_000 }], buys: [], now }),
    "stop-out blocks this mint for 24h",
  );
  assert.equal(
    reentryBlocked({
      mint: "A",
      sells: [],
      buys: [
        { mint: "A", at: Date.parse("2026-12-13T01:00:00Z") },
        { mint: "A", at: Date.parse("2026-12-13T09:00:00Z") },
      ],
      now,
    }),
    "re-entry already used today",
  );
  assert.equal(
    reentryBlocked({
      mint: "A",
      sells: [],
      buys: [
        { mint: "A", at: Date.parse("2026-12-12T18:00:00Z") },
        { mint: "A", at: Date.parse("2026-12-12T22:00:00Z") },
      ],
      now,
    }),
    null,
  );
  assert.equal(
    reentryBlocked({
      mint: "A",
      sells: [],
      buys: [
        { mint: "A", at: Date.parse("2026-12-13T08:00:00Z") },
        { mint: "A", at: Date.parse("2026-12-13T10:00:00Z") },
      ],
      now,
      strategySince: Date.parse("2026-12-13T12:00:00Z"),
    }),
    null,
  );
});

test("ATR is a fraction of price and half-Kelly never raises the 1% risk", () => {
  const flat = Array.from({ length: 20 }, (_, i) => ({ h: 1.02, l: 0.98, c: 1 + i * 0.001 }));
  const atr = atrPercent(flat);
  assert.ok(atr != null && atr > 0 && atr < 0.1);
  const capped = cappedRiskPct(0.01, { wins: 18, losses: 12, avgWin: 20, avgLoss: 10 });
  assert.ok(capped <= 0.01);
});

test("expectancy is the mean R and profit factor is gross win over gross loss", () => {
  const stats = summarizePerformance({
    sells: [
      { pnl: 20, risk: 10, at: Date.now() },
      { pnl: -10, risk: 10, at: Date.now() },
    ],
    equity: [{ equity: 100 }, { equity: 90 }, { equity: 110 }],
    startEquity: 100,
    now: Date.now(),
  });
  assert.equal(stats.expectancyR, 0.5);
  assert.equal(stats.profitFactor, 2);
  assert.ok(stats.payoff === 2);
  assert.ok(stats.maxDrawdown > 0);
});
