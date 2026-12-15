import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Pool, QueryResult, QueryResultRow } from "pg";
import { openFileBook, resetFileBookForTests } from "./filebook";

export type Db = {
  query<T extends QueryResultRow = QueryResultRow>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
};

type Sql = {
  query<T extends QueryResultRow = QueryResultRow>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
  exec(sql: string): Promise<void>;
};

let pool: Pool | null = null;
let sqlPromise: Promise<Sql> | null = null;
let ready: Promise<void> | null = null;

export function databaseUrl(): string | undefined {
  const keys = ["DATABASE_URL", "DATABASE_URL_UNPOOLED", "POSTGRES_URL", "POSTGRES_PRISMA_URL"] as const;
  for (const key of keys) {
    const value = process.env[key];
    if (value && /^postgres(ql)?:\/\//.test(value)) return value;
  }
  return undefined;
}

/** SSL for hosted Postgres. Render's external URL needs it; the internal hostname does not. */
export function postgresSsl(url: string): { rejectUnauthorized: false } | undefined {
  if (/sslmode=disable/i.test(url)) return undefined;
  let host = "";
  try {
    host = new URL(url.replace(/^postgres(ql)?:/i, "http:")).hostname;
  } catch {
    return undefined;
  }
  if (!host || host === "localhost" || host === "127.0.0.1" || host.endsWith(".internal")) return undefined;
  if (host.includes("render.com") || /sslmode=(require|verify-ca|verify-full|no-verify|prefer)/i.test(url)) {
    return { rejectUnauthorized: false };
  }
  return undefined;
}

function connectionString(url: string, ssl: { rejectUnauthorized: false } | undefined): string {
  if (!ssl) return url;
  return url
    .replace(/([?&])(?:sslmode|ssl|sslcert|sslkey|sslrootcert)=[^&]*/gi, "$1")
    .replace(/\?&/, "?")
    .replace(/[?&]$/, "");
}

function sqlStatements(file: string): string[] {
  return file
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.replace(/--[^\n]*/g, "").trim().length > 0);
}

async function openPg(url: string): Promise<Sql> {
  const { Pool } = await import("pg");
  const ssl = postgresSsl(url);
  if (!pool) {
    pool = new Pool({
      connectionString: connectionString(url, ssl),
      max: 2,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 10_000,
      ...(ssl ? { ssl } : {}),
    });
    pool.on("error", () => {
      /* the next query surfaces the failure */
    });
  }
  const db = pool;
  return {
    query: (sql, params) => db.query(sql, params),
    exec: async (sql) => {
      for (const statement of sqlStatements(sql)) await db.query(statement);
    },
  };
}

async function openSql(): Promise<Sql> {
  const url = databaseUrl();
  if (!url) return openFileBook();
  return openPg(url);
}

async function getSql(): Promise<Sql> {
  if (!sqlPromise) {
    sqlPromise = openSql().catch((error) => {
      sqlPromise = null;
      throw error;
    });
  }
  return sqlPromise;
}

export function startEquityUsd(): number {
  const raw = Number(process.env.START_EQUITY);
  if (!Number.isFinite(raw) || raw < 100) return 10_000;
  return Math.min(1_000_000, raw);
}

const BOOK_VERSION = 2;

async function applyBankroll(db: Sql): Promise<void> {
  const amount = startEquityUsd();
  const bumped = await db.query(
    `UPDATE bot_state SET cash_usd = $1, book_version = ${BOOK_VERSION} WHERE id = 1 AND book_version < ${BOOK_VERSION} RETURNING id`,
    [amount],
  );
  if ((bumped.rowCount ?? 0) === 0) return;
  await db.query(
    `UPDATE settings SET starting_equity_usd = $1, capital_cap_usd = $1, max_open_positions = 4 WHERE id = 1`,
    [amount],
  );
  console.log(`[tick] bankroll reset to ${amount}`);
}

async function applyPace(db: Sql): Promise<void> {
  const bumped = await db.query(
    `UPDATE settings SET max_open_positions = 8, max_position_pct = 0.02, scan_interval_sec = 75, pace_version = 1 WHERE id = 1 AND pace_version < 1 RETURNING id`,
  );
  if ((bumped.rowCount ?? 0) === 0) return;
  console.log("[tick] pace 8 positions · 2% size · scan 75s");
}

async function applyStrategy(db: Sql): Promise<void> {
  const current = await db.query(`SELECT strategy_version FROM settings WHERE id = 1`);
  let version = Number(current.rows[0]?.strategy_version ?? 0);
  if (version < 1) {
    await db.query(
      `UPDATE settings SET risk_pct = 0.01, max_position_pct = 0.05, max_open_positions = 5, buy_score_min = 80, stop_loss_pct = 0.06, time_stop_sec = 2700, strategy_version = 1 WHERE id = 1`,
    );
    await db.query(`UPDATE bot_state SET strategy_since = now() WHERE id = 1 AND strategy_since IS NULL`);
    console.log("[tick] strategy 1% risk · 5 positions · score 80 · ATR stop");
    version = 1;
  }
  if (version < 2) {
    await db.query(
      `UPDATE settings SET min_age_hours = 0.5, max_age_days = 14, min_liquidity_usd = 20000, buy_score_min = 80, strategy_version = 2 WHERE id = 1`,
    );
    console.log("[tick] universe 30m–14d · liq $20k · score 80");
    version = 2;
  }
  if (version < 3) {
    const amount = startEquityUsd();
    await db.query(`UPDATE positions SET status = 'closed', close_reason = 'book reset' WHERE status = 'open'`);
    await db.query(
      `UPDATE bot_state SET cash_usd = $1, book_version = 3, reset_at = now(), strategy_since = now() WHERE id = 1`,
      [amount],
    );
    await db.query(
      `UPDATE settings SET starting_equity_usd = $1, capital_cap_usd = $1, min_liquidity_usd = 40000, strategy_version = 3, reset_book = false WHERE id = 1`,
      [amount],
    );
    console.log(`[tick] paper book reset to ${amount} · gap filters`);
  }
}

/** Flattens the paper book only when settings.reset_book was turned on. Default is off. */
export async function applyBookResetIfRequested(db?: Sql): Promise<boolean> {
  const sql = db ?? (await getSql());
  const flag = await sql.query(`SELECT reset_book FROM settings WHERE id = 1`);
  if (flag.rows[0]?.reset_book !== true) return false;
  const amount = startEquityUsd();
  await sql.query(`UPDATE positions SET status = 'closed', close_reason = 'book reset' WHERE status = 'open'`);
  await sql.query(`UPDATE bot_state SET cash_usd = $1, book_version = 3, reset_at = now() WHERE id = 1`, [amount]);
  await sql.query(`UPDATE settings SET starting_equity_usd = $1, capital_cap_usd = $1, reset_book = false WHERE id = 1`, [amount]);
  console.log(`[tick] paper book reset to ${amount} on request`);
  return true;
}

export async function ensureDb(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      const db = await getSql();
      const dir = join(process.cwd(), "migrations");
      const files = readdirSync(dir)
        .filter((name) => name.endsWith(".sql"))
        .sort();
      for (const name of files) {
        await db.exec(readFileSync(join(dir, name), "utf8"));
      }
      await applyBankroll(db);
      await applyPace(db);
      await applyStrategy(db);
      await applyBookResetIfRequested(db);
    })().catch((error) => {
      ready = null;
      throw error;
    });
  }
  return ready;
}

const owner = `desk-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;

export async function withLock<T>(fn: (db: Db) => Promise<T>): Promise<{ ok: true; value: T } | { ok: false }> {
  await ensureDb();
  const db = await getSql();
  const locked = await db.query(
    `UPDATE cycle_lock
     SET owner = $1, until = now() + interval '3 minutes'
     WHERE id = 1 AND (until IS NULL OR until < now())
     RETURNING id`,
    [owner],
  );
  if (locked.rowCount === 0) return { ok: false };
  try {
    return { ok: true, value: await fn(db) };
  } finally {
    await db.query(`UPDATE cycle_lock SET until = now() WHERE id = 1 AND owner = $1`, [owner]).catch(() => undefined);
  }
}

export async function query<T extends QueryResultRow = QueryResultRow>(sql: string, params?: unknown[]): Promise<QueryResult<T>> {
  await ensureDb();
  const db = await getSql();
  return db.query<T>(sql, params);
}

export async function resetDbForTests(): Promise<void> {
  const current = pool;
  pool = null;
  sqlPromise = null;
  ready = null;
  resetFileBookForTests();
  if (current) await current.end().catch(() => undefined);
}
