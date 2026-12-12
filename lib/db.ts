import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from "pg";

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

function sslFor(url: string): { rejectUnauthorized: false } | undefined {
  if (/sslmode=(require|verify-ca|verify-full|no-verify)/i.test(url) || url.includes("render.com")) {
    return { rejectUnauthorized: false };
  }
  return undefined;
}

export function getPool(): Pool {
  const url = databaseUrl();
  if (!url) throw new Error("DATABASE_URL absent");
  if (!pool) {
    pool = new Pool({ connectionString: url, max: 4, idleTimeoutMillis: 20_000, ssl: sslFor(url) });
    pool.on("error", () => {
      /* the next query surfaces the failure */
    });
  }
  return pool;
}

async function openSql(): Promise<Sql> {
  const url = databaseUrl();
  if (url) {
    const db = getPool();
    return {
      query: (sql, params) => db.query(sql, params),
      exec: async (sql) => {
        await db.query(sql);
      },
    };
  }
  const { PGlite } = await import("@electric-sql/pglite");
  const dir = process.env.DESK_DATA_DIR || join(process.cwd(), ".data", "pglite");
  mkdirSync(dir, { recursive: true });
  const local = new PGlite(dir);
  await local.waitReady;
  return {
    query: async (sql, params) => {
      const result = await local.query(sql, params as never[] | undefined);
      const rows = result.rows as QueryResultRow[];
      const rowCount = rows.length > 0 ? rows.length : (result.affectedRows ?? 0);
      return { rows, rowCount } as QueryResult;
    },
    exec: async (sql) => {
      await local.exec(sql);
    },
  };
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

export async function ensureDb(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      const db = await getSql();
      const dir = join(process.cwd(), "migrations");
      const files = readdirSync(dir).filter((name) => name.endsWith(".sql")).sort();
      for (const name of files) {
        await db.exec(readFileSync(join(dir, name), "utf8"));
      }
    })().catch((error) => {
      ready = null;
      throw error;
    });
  }
  return ready;
}

const owner = `desk-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;

export async function withLock<T>(fn: (db: Db) => Promise<T>): Promise<{ ok: true; value: T } | { ok: false }> {
  const db = await getSql();
  const locked = await db.query(
    `UPDATE cycle_lock
     SET owner = $1, until = now() + interval '3 minutes'
     WHERE id = 1 AND (until IS NULL OR until < now() OR owner = $1)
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

export type Client = PoolClient;
