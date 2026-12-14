import { DEFAULT_SETTINGS } from "../lib/logic";
import { scoreCandidate } from "../lib/score";
import { fetchAtrPct, readRegime, scanMarket } from "../lib/scanner";
import { costGate, entryTier, expectedRoundTripPct, stopPercent } from "../lib/strategy";

const settings = {
  ...DEFAULT_SETTINGS,
  minAgeHours: 0.5,
  maxAgeDays: 14,
  minLiquidityUsd: 20_000,
  buyScoreMin: 70,
  stopLossPct: 0.06,
};

async function main() {
  const regime = await readRegime(null);
  let scan = await scanMarket(settings);
  const passes = [scan.notes];
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve, 400));
    scan = await scanMarket(settings);
    passes.push(scan.notes);
  }
  console.log(JSON.stringify({ regime, passes, seen: scan.pairsSeen, eligible: scan.eligible, validated: scan.validated, blocked: scan.blocked }, null, 2));
  const rows = [];
  let pass = 0;
  for (const row of scan.rows) {
    const scored = scoreCandidate(row, settings.maxAgeDays, 70);
    const blocked = scored.veto || row.verdict === "BLOQUÉ" || row.verdict === "IGNORÉ";
    const atr = blocked ? null : await fetchAtrPct(row.pairAddress);
    const stop = stopPercent(atr, settings.stopLossPct);
    const target = 1.5 * stop;
    const roundTrip = expectedRoundTripPct(row.swapFeePct ?? settings.defaultSwapFeePct);
    const costOk = !blocked && costGate(target, roundTrip);
    const tier = costOk ? entryTier(scored.score, regime.mode) : null;
    if (tier) pass += 1;
    rows.push({
      symbol: row.symbol,
      ageH: Number(row.ageHours.toFixed(1)),
      liq: Math.round(row.liquidityUsd),
      verdict: row.verdict,
      score: scored.score,
      veto: scored.veto,
      movePct: Number((target * 100).toFixed(1)),
      costPct: Number((roundTrip * 100).toFixed(1)),
      atrPct: atr == null ? null : Number((atr * 100).toFixed(2)),
      pass: Boolean(tier),
      probe: tier?.probe ?? false,
      why: tier ? (tier.probe ? "probe" : "full") : blocked ? scored.reason : !costOk ? "cost" : "score",
    });
  }
  console.log(JSON.stringify({ wouldBuy: pass, rows }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
