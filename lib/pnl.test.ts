import assert from "node:assert/strict";
import test from "node:test";
import { reconcilePnl } from "./pnl";

test("realized plus unrealized equals equity minus the starting bankroll", () => {
  const book = reconcilePnl({
    cash: 8959.67,
    startEquity: 10_000,
    open: [{ cost: 1023.91, value: 1003.9 }],
  });
  assert.ok(Math.abs(book.equity - 9963.57) < 1e-6);
  assert.ok(Math.abs(book.unrealizedPnl - -20.01) < 1e-6);
  assert.ok(Math.abs(book.totalPnl - (book.equity - 10_000)) < 1e-9);
  assert.ok(Math.abs(book.realizedPnl + book.unrealizedPnl - book.totalPnl) < 1e-9);
  assert.ok(Math.abs(book.openExposure - 1023.91) < 1e-9);
});

test("a round trip counts entry cost once", () => {
  const open = reconcilePnl({
    cash: 9_750,
    startEquity: 10_000,
    open: [{ cost: 250, value: 240 }],
  });
  assert.ok(Math.abs(open.unrealizedPnl - -10) < 1e-9);
  assert.ok(Math.abs(open.realizedPnl) < 1e-9);
  assert.ok(Math.abs(open.realizedPnl + open.unrealizedPnl - open.totalPnl) < 1e-9);

  const closed = reconcilePnl({
    cash: 9_990,
    startEquity: 10_000,
    open: [],
  });
  assert.equal(closed.unrealizedPnl, 0);
  assert.ok(Math.abs(closed.realizedPnl - -10) < 1e-9);
  assert.ok(Math.abs(closed.realizedPnl + closed.unrealizedPnl - closed.totalPnl) < 1e-9);
});
