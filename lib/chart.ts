import { isPubkey } from "./logic";
import { query } from "./db";

export type Candle = { t: number; o: number; h: number; l: number; c: number; v: number };
export type Marker = { t: number; side: "BUY" | "SELL"; price: number; pnl: number | null; reason: string | null };

async function gecko(pair: string, aggregate: number): Promise<Candle[]> {
  const url = `https://api.geckoterminal.com/api/v2/networks/solana/pools/${pair}/ohlcv/minute?aggregate=${aggregate}&limit=80&currency=usd`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { accept: "application/json" } });
    if (!res.ok) return [];
    const body = (await res.json()) as { data?: { attributes?: { ohlcv_list?: number[][] } } };
    const list = body.data?.attributes?.ohlcv_list ?? [];
    return list
      .map((row) => ({ t: row[0] * 1000, o: row[1], h: row[2], l: row[3], c: row[4], v: row[5] ?? 0 }))
      .filter((row) => row.c > 0)
      .sort((a, b) => a.t - b.t);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function fromTicks(mint: string, bucketMs: number): Promise<Candle[]> {
  const result = await query(`SELECT price, at FROM price_ticks WHERE mint = $1 ORDER BY at ASC LIMIT 240`, [mint]);
  const buckets = new Map<number, Candle>();
  for (const row of result.rows) {
    const price = Number(row.price);
    const t = Math.floor(new Date(String(row.at)).getTime() / bucketMs) * bucketMs;
    const cur = buckets.get(t);
    if (!cur) buckets.set(t, { t, o: price, h: price, l: price, c: price, v: 0 });
    else {
      cur.h = Math.max(cur.h, price);
      cur.l = Math.min(cur.l, price);
      cur.c = price;
    }
  }
  return [...buckets.values()];
}

export async function loadChart(mint: string, pair: string | null, aggregate = 1): Promise<{ candles: Candle[]; markers: Marker[] }> {
  if (!isPubkey(mint)) return { candles: [], markers: [] };
  const tf = aggregate === 5 ? 5 : 1;
  let candles: Candle[] = [];
  if (pair && isPubkey(pair)) candles = await gecko(pair, tf);
  if (candles.length < 2) candles = await fromTicks(mint, tf * 60_000);
  const trades = await query(
    `SELECT side, price, pnl_usd, at, reason FROM trades WHERE mint = $1 ORDER BY at DESC LIMIT 30`,
    [mint],
  );
  const markers: Marker[] = trades.rows.map((row) => ({
    t: new Date(String(row.at)).getTime(),
    side: row.side === "SELL" ? "SELL" : "BUY",
    price: Number(row.price),
    pnl: row.pnl_usd == null ? null : Number(row.pnl_usd),
    reason: row.reason == null ? null : String(row.reason),
  }));
  return { candles, markers };
}
