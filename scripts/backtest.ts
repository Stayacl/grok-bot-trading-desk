import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { replay, type Bar, type Series } from "../lib/replay";
import { summarizePerformance } from "../lib/strategy";

const CACHE = "/tmp/bt-cache";
const GECKO = "https://api.geckoterminal.com/api/v2";

async function getJson(url: string): Promise<unknown> {
  mkdirSync(CACHE, { recursive: true });
  const file = join(CACHE, Buffer.from(url).toString("base64url").slice(0, 80) + ".json");
  try {
    return JSON.parse(readFileSync(file, "utf8")) as unknown;
  } catch {
    let last = "error";
    for (let attempt = 0; attempt < 5; attempt++) {
      const res = await fetch(url, { headers: { accept: "application/json", "user-agent": "grok-bot-trading-desk" } });
      if (res.status === 429) {
        last = "429";
        await new Promise((resolve) => setTimeout(resolve, 1200 * (attempt + 1)));
        continue;
      }
      if (!res.ok) throw new Error(`${res.status} ${url}`);
      const body = await res.json();
      writeFileSync(file, JSON.stringify(body));
      return body;
    }
    throw new Error(`${last} ${url}`);
  }
}

function barsFrom(payload: unknown): Bar[] {
  const list = (payload as { data?: { attributes?: { ohlcv_list?: number[][] } } }).data?.attributes?.ohlcv_list ?? [];
  return list
    .map((row) => ({ t: row[0] * 1000, o: row[1], h: row[2], l: row[3], c: row[4], v: row[5] ?? 0 }))
    .filter((row) => row.c > 0)
    .sort((a, b) => a.t - b.t);
}

async function main() {
  const pools: { address: string; liquidity: number }[] = [];
  const lists = [
    ...[1, 2, 3].map((page) => `${GECKO}/networks/solana/trending_pools?page=${page}`),
    ...[1, 2].map((page) => `${GECKO}/networks/solana/new_pools?page=${page}`),
  ];
  for (const url of lists) {
    const payload = (await getJson(url)) as {
      data?: { attributes?: { address?: string; reserve_in_usd?: string } }[];
    };
    for (const item of payload.data ?? []) {
      const address = item.attributes?.address ?? "";
      const liquidity = Number(item.attributes?.reserve_in_usd ?? 0);
      if (address && liquidity >= 20_000 && !pools.some((pool) => pool.address === address)) pools.push({ address, liquidity });
    }
    await new Promise((resolve) => setTimeout(resolve, 350));
  }
  const series: Series[] = [];
  for (const pool of pools.slice(0, 70)) {
    try {
      const payload = await getJson(`${GECKO}/networks/solana/pools/${pool.address}/ohlcv/minute?aggregate=5&limit=240&currency=usd`);
      const bars = barsFrom(payload);
      if (bars.length >= 40) series.push({ id: pool.address.slice(0, 6), liquidity: pool.liquidity, bars });
    } catch (error) {
      console.error("skip", pool.address, error instanceof Error ? error.message : error);
    }
    await new Promise((resolve) => setTimeout(resolve, 700));
  }
  let sol: Bar[] = [];
  const search = (await getJson(`${GECKO}/search/pools?query=SOL%20USDC&network=solana`)) as {
    data?: { attributes?: { address?: string; name?: string; reserve_in_usd?: string } }[];
  };
  const solPool = (search.data ?? [])
    .filter((item) => /SOL/i.test(item.attributes?.name ?? "") && Number(item.attributes?.reserve_in_usd ?? 0) > 1_000_000)
    .sort((a, b) => Number(b.attributes?.reserve_in_usd ?? 0) - Number(a.attributes?.reserve_in_usd ?? 0))[0];
  if (solPool?.attributes?.address) {
    sol = barsFrom(await getJson(`${GECKO}/networks/solana/pools/${solPool.attributes.address}/ohlcv/minute?aggregate=5&limit=240&currency=usd`));
  }
  const stamps = series.flatMap((pool) => pool.bars.map((bar) => bar.t)).sort((a, b) => a - b);
  const cut = stamps[Math.floor(stamps.length * 0.6)] ?? Date.now();
  const from = stamps[0] ?? 0;
  const to = stamps[stamps.length - 1] ?? 0;
  const reasons = (trades: { reason: string }[]) => {
    const counts: Record<string, number> = {};
    for (const trade of trades) counts[trade.reason] = (counts[trade.reason] ?? 0) + 1;
    return counts;
  };
  const report = (
    label: string,
    start: number,
    end: number,
    wider: boolean,
    gap?: { minLiquidity: number; rangeVsStop: number; window: number },
    cooldownMs?: number,
  ) => {
    const run = replay({ pools: series, sol, from: start, to: end, mode: "new", timers: false, wider, gap, cooldownMs });
    const days = Math.max(1 / 24, (end - start) / 86_400_000);
    const stats = summarizePerformance({
      sells: run.trades.map((trade) => ({ pnl: trade.pnl, risk: Math.max(0.01, trade.risk), at: trade.at })),
      equity: [{ equity: 10_000 }, { equity: run.equity }],
      startEquity: 10_000,
      now: end,
    });
    return {
      label,
      pools: series.length,
      trades: stats.trades,
      tradesPerDay: stats.trades / days,
      winRate: stats.winRate,
      avgWin: stats.avgWin,
      avgLoss: stats.avgLoss,
      payoff: stats.payoff,
      expectancyUsd: stats.expectancyUsd,
      expectancyR: stats.expectancyR,
      profitFactor: stats.profitFactor,
      maxDrawdown: run.maxDrawdown,
      returnPct: (run.equity / 10_000 - 1) * 100,
      equity: run.equity,
      exits: reasons(run.trades),
    };
  };
  const table = {
    sample: series.length,
    from,
    cut,
    to,
    train: {
      current: report("current hard regime", from, cut, false),
      wider: report("soft regime + more entries", from, cut, true),
    },
    test: {
      current: report("current hard regime", cut, to, false),
      wider: report("soft regime + more entries", cut, to, true),
    },
    note: "Same 5-minute candles and 0.6% per-side cost. Neither side uses a time exit. Current blocks entries unless SOL is above its short average. Wider blocks only when the SOL hour is under -3%, otherwise halves size, and lets a slightly weaker bar through as a stand-in for a 70 score. This is not the live age filter. Rug checks are absent. Parameters were not refit.",
    gap: {
      before: report("wider, 6h cooldown, no gap filter", cut, to, true),
      liq40: report("wider, 24h cooldown, liq $40k, bar range > 0.75× stop", cut, to, true, { minLiquidity: 40_000, rangeVsStop: 0.75, window: 12 }, 24 * 3_600_000),
      liq60: report("wider, 24h cooldown, liq $60k, bar range > 0.6× stop", cut, to, true, { minLiquidity: 60_000, rangeVsStop: 0.6, window: 12 }, 24 * 3_600_000),
    },
  };
  writeFileSync("/tmp/backtest-report.json", JSON.stringify(table, null, 2));
  console.log(JSON.stringify(table, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
