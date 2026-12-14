import assert from "node:assert/strict";
import test from "node:test";
import { tradeView } from "./levels";

test("tp1 is 1.5R above the fill and a raised stop is the trail", () => {
  const view = tradeView({
    entry: 1,
    initialStop: 0.92,
    stop: 0.92,
    tpDone: 0,
    sizeUsd: 100,
    realized: 0,
    unrealized: 5,
    stopLossPct: 0.06,
    exit: { tokens: 100, cost: 100, liquidityUsd: 10_000_000, swapFeePct: 0, platformFeePct: 0, networkFeeUsd: 0 },
  });
  assert.ok(Math.abs(view.tp1 - 1.12) < 0.01);
  assert.equal(view.trailStop, null);
  assert.equal(view.partialDone, false);
  assert.ok(Math.abs(view.r - 0.625) < 0.02);

  const trailed = tradeView({
    entry: 1,
    initialStop: 0.92,
    stop: 1.02,
    tpDone: 1,
    sizeUsd: 100,
    realized: 8,
    unrealized: 1,
    stopLossPct: 0.06,
    exit: { tokens: 50, cost: 50, liquidityUsd: 10_000_000, swapFeePct: 0, platformFeePct: 0, networkFeeUsd: 0 },
  });
  assert.equal(trailed.partialDone, true);
  assert.equal(trailed.beActive, true);
  assert.equal(trailed.trailStop, 1.02);
  assert.ok(trailed.r > 1);
});
