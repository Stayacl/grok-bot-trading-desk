import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_SETTINGS, positionSizeUsd, sanitizeSettings } from "./logic";
import { scoreCoin, type ScoreInput } from "./score";

function coin(over: Partial<ScoreInput> = {}): ScoreInput {
  return {
    verdict: "VALIDÉ",
    reason: "mint/gel révoqués · LP 100% · top 8% · score 8",
    rugScore: 8,
    lpLockedPct: 100,
    topHolderPct: 8,
    ageHours: 5,
    changeH1: 14,
    changeH24: 30,
    volumeH24: 40_000,
    liquidityUsd: 80_000,
    maxAgeDays: 7,
    ...over,
  };
}

test("unknown rug, LP, and holders stay unsafe and under the buy line", () => {
  const scored = scoreCoin(coin({
    verdict: "PRUDENCE",
    reason: "en attente RugCheck",
    rugScore: null,
    lpLockedPct: null,
    topHolderPct: null,
  }), 70);
  assert.equal(scored.buy, false);
  assert.ok(scored.score < 70, `score ${scored.score}`);
  for (const id of ["deployer", "pool", "crowd"] as const) {
    const check = scored.checks.find((item) => item.id === id);
    assert.equal(check?.passed, false);
    assert.ok((check?.points ?? 99) <= 4);
  }
});

test("a clean memecoin clears 70 so a $10k book can still buy it", () => {
  const scored = scoreCoin(coin(), 70);
  assert.equal(scored.veto, false);
  assert.ok(scored.score >= 70, `score ${scored.score}`);
  assert.equal(scored.buy, true);
  assert.equal(scored.checks.reduce((sum, check) => sum + check.points, 0), scored.score);
  assert.ok(positionSizeUsd(10_000, 10_000, DEFAULT_SETTINGS) >= 100);
});

test("no separate buyers stays under 70", () => {
  const scored = scoreCoin(coin({ changeH1: -8, changeH24: -12, volumeH24: 0 }), 70);
  assert.ok(scored.score < 70, `score ${scored.score}`);
  assert.equal(scored.buy, false);
  assert.equal(scored.checks.find((check) => check.id === "flow")?.reason, "no separate buyers");
});

test("a rugged deployer, a pulled LP, and a crowded top stay under 70", () => {
  const rug = scoreCoin(coin({ verdict: "BLOQUÉ", reason: "signalé comme rug", rugScore: 80 }), 70);
  const lp = scoreCoin(coin({ verdict: "BLOQUÉ", reason: "LP verrouillée 20%", lpLockedPct: 20 }), 70);
  const top = scoreCoin(coin({ verdict: "BLOQUÉ", reason: "top holder 60%", topHolderPct: 60 }), 70);
  for (const scored of [rug, lp, top]) {
    assert.equal(scored.veto, true);
    assert.ok(scored.score < 70, `score ${scored.score}`);
    assert.equal(scored.buy, false);
    assert.equal(scored.checks.reduce((sum, check) => sum + check.points, 0), scored.score);
  }
  assert.match(rug.reason, /rug/i);
  assert.match(lp.reason, /LP can be pulled/);
  assert.match(top.reason, /top 10/);
});

test("week-old hype does not pass the noise check", () => {
  const scored = scoreCoin(coin({ ageHours: 24 * 8 }), 70);
  const noise = scored.checks.find((check) => check.id === "noise");
  assert.equal(noise?.passed, false);
  assert.match(noise?.reason ?? "", /week-old/);
});

test("the buy threshold clamps to 50–90", () => {
  assert.equal(sanitizeSettings({ buyScoreMin: 200 }).buyScoreMin, 90);
  assert.equal(sanitizeSettings({ buyScoreMin: 10 }).buyScoreMin, 50);
  assert.equal(sanitizeSettings({}).buyScoreMin, 70);
});
