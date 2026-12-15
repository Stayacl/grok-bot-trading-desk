import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Keypair } from "@solana/web3.js";
import bs58 from "bs58";

const MINT = "22222222222222222222222222222222222222222222";
const PAIR = "33333333333333333333333333333333333333333333";
const POSTGRES = "postgresql:///grokdesk?host=/var/run/postgresql";

let price = 0.001;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

async function paperScenario(): Promise<void> {
  const secret = bs58.encode(Keypair.generate().secretKey);
  process.env.WALLET_PRIVATE_KEY = secret;
  delete process.env.SOLANA_RPC_URL;
  const { ensureDb, query, resetDbForTests } = await import("./db");
  const { runCycle, killBot } = await import("./engine");
  const { loadDesk } = await import("./desk");
  const { readWalletView } = await import("./wallet");
  await resetDbForTests();
  await ensureDb();
  await query(`UPDATE settings SET max_position_pct = 0.25, max_open_positions = 4, scan_interval_sec = 300 WHERE id = 1`);
  await query(`
    TRUNCATE positions, trades, logs, pending_orders, candidates, equity_points, price_ticks RESTART IDENTITY
  `);
  await query(`
    UPDATE bot_state SET cash_usd = 10000, last_scan_at = NULL, last_price_at = NULL, scanning = false,
      pairs_scanned = 0, eligible = 0, validated = 0, blocked = 0, sentiment = 0, fresh_memes = 0,
      last_error = NULL, wallet_address = NULL, sol_balance = NULL, usdc_balance = NULL
    WHERE id = 1
  `);
  await query(`UPDATE settings SET killed = false, live_enabled = false, auto_approve = false WHERE id = 1`);

  const original = globalThis.fetch;
  price = 0.001;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("token-profiles")) return json([{ chainId: "solana", tokenAddress: MINT }]);
    if (url.includes("token-boosts") || url.includes("/search")) return json([]);
    if (url.includes("rugcheck")) {
      return json({
        mintAuthority: null,
        freezeAuthority: null,
        rugged: false,
        score_normalised: 8,
        token: { decimals: 6 },
        topHolders: [{ pct: 8, insider: false }],
        markets: [{ lp: { lpLockedPct: 100, lpLockedUSD: 90_000 } }],
        risks: [],
      });
    }
    if (url.includes("So11111111111111111111111111111111111111112")) {
      return json([{
        chainId: "solana",
        pairAddress: PAIR,
        baseToken: { address: "So11111111111111111111111111111111111111112", symbol: "SOL", name: "Solana" },
        priceUsd: "150",
        liquidity: { usd: 50_000_000 },
        pairCreatedAt: Date.now() - 400 * 86_400_000,
        priceChange: { h1: 1.4, h6: 3.1 },
      }]);
    }
    if (url.includes("tokens/v1")) {
      return json([{
        chainId: "solana",
        pairAddress: PAIR,
        baseToken: { address: MINT, symbol: "WOBBLZ", name: "Wobblz" },
        priceUsd: String(price),
        liquidity: { usd: 80_000 },
        pairCreatedAt: Date.now() - 5 * 3_600_000,
        priceChange: { h1: 14, h24: 30 },
        volume: { h1: 4_000, h24: 40_000 },
        txns: { h1: { buys: 40, sells: 28 } },
      }]);
    }
    if (secret.length > 0 && url.includes(secret)) return json({ leaked: true }, 500);
    return json({});
  }) as typeof fetch;

  try {
    const db = { query };
    await runCycle(db, { fullScan: true });
    const open = await query(`SELECT status, symbol, size_usd, entry_price, entry_mid, fees_usd FROM positions`);
    assert.equal(open.rowCount, 1);
    assert.equal(open.rows[0].status, "open");
    assert.equal(open.rows[0].symbol, "WOBBLZ");
    assert.ok(Number(open.rows[0].entry_price) > Number(open.rows[0].entry_mid));
    assert.ok(Number(open.rows[0].fees_usd) > 0);
    const cash = await query(`SELECT cash_usd FROM bot_state WHERE id = 1`);
    assert.ok(Number(cash.rows[0].cash_usd) < 10_000);
    await runCycle(db, { fullScan: true });
    const once = await query(`SELECT id FROM positions WHERE status = 'open' AND mint = $1`, [MINT]);
    assert.equal(once.rowCount, 1);
    const openDesk = await loadDesk();
    assert.equal(openDesk.positions.length, 1);
    assert.ok(Math.abs(openDesk.realizedPnl + openDesk.unrealizedPnl - openDesk.totalPnl) < 1e-6);
    assert.ok(Math.abs(openDesk.totalPnl - (openDesk.equity - openDesk.startEquity)) < 1e-6);

    price = 0.0008;
    await runCycle(db, { fullScan: false });
    const closed = await query(`SELECT status, close_reason FROM positions`);
    assert.equal(closed.rows[0].status, "closed");
    assert.match(String(closed.rows[0].close_reason), /stop/);
    const closedDesk = await loadDesk();
    assert.equal(closedDesk.positions.length, 0);
    assert.ok(Math.abs(closedDesk.realizedPnl + closedDesk.unrealizedPnl - closedDesk.totalPnl) < 1e-6);

    const view = await readWalletView();
    const desk = await loadDesk();
    const blob = JSON.stringify({ view, desk });
    assert.equal(blob.includes(secret), false);
    assert.equal(view.address, Keypair.fromSecretKey(bs58.decode(secret)).publicKey.toBase58());
    assert.equal(view.error, null);

    await query(`TRUNCATE positions, trades, logs, pending_orders, candidates, equity_points, price_ticks RESTART IDENTITY`);
    await query(`UPDATE bot_state SET cash_usd = 30, pairs_scanned = 0, eligible = 0, validated = 0, blocked = 0 WHERE id = 1`);
    await killBot(db);
    price = 0.001;
    await runCycle(db, { fullScan: true });
    const afterKill = await query(`SELECT COUNT(*)::int AS n FROM positions`);
    assert.equal(afterKill.rows[0].n, 0);
    const still = await query(`SELECT status FROM positions`);
    assert.equal(still.rowCount, 0);
    await query(`UPDATE settings SET killed = false WHERE id = 1`);
    await query(`TRUNCATE logs RESTART IDENTITY`);
    await query(`UPDATE bot_state SET cash_usd = 30, pairs_scanned = 0, eligible = 0, validated = 0, blocked = 0, fresh_memes = 0, sentiment = 0, last_error = NULL, last_scan_at = NULL WHERE id = 1`);
  } finally {
    globalThis.fetch = original;
    delete process.env.WALLET_PRIVATE_KEY;
  }
}

test("cycle papier postgres : achat puis stop, sans fuite de clé", async () => {
  process.env.DATABASE_URL = POSTGRES;
  delete process.env.DESK_DATA_DIR;
  await paperScenario();
});

test("cycle papier fichier : achat puis stop, sans PGlite", async () => {
  delete process.env.DATABASE_URL;
  delete process.env.DATABASE_URL_UNPOOLED;
  delete process.env.POSTGRES_URL;
  delete process.env.POSTGRES_PRISMA_URL;
  process.env.DESK_DATA_DIR = mkdtempSync(join(tmpdir(), "desk-"));
  process.env.TRADING_MODE = "paper";
  await paperScenario();
  const { existsSync } = await import("node:fs");
  assert.equal(existsSync(join(process.env.DESK_DATA_DIR, "desk.json")), true);
  assert.equal(existsSync(join(process.env.DESK_DATA_DIR, "pglite")), false);
});
