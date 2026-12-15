/** Bar replay of the previous rules and the R-multiple rules. Fees are charged on both sides. */

export type Bar = { t: number; o: number; h: number; l: number; c: number; v: number };
export type Series = { id: string; liquidity: number; bars: Bar[] };

export type ReplayTrade = { id: string; pnl: number; risk: number; at: number; reason: "stop-loss" | "take-profit" | "trailing" | "time" | "break-even" };

const FEE = 0.006;

function ema(values: number[], period: number): number | null {
  if (values.length < period) return null;
  const k = 2 / (period + 1);
  let value = values.slice(0, period).reduce((sum, item) => sum + item, 0) / period;
  for (const point of values.slice(period)) value = point * k + value * (1 - k);
  return value;
}

function atr(bars: Bar[], end: number): number | null {
  if (end < 15) return null;
  let sum = 0;
  for (let i = end - 13; i <= end; i++) {
    const prev = bars[i - 1].c;
    const bar = bars[i];
    sum += Math.max(bar.h - bar.l, Math.abs(bar.h - prev), Math.abs(bar.l - prev));
  }
  return sum / 14;
}

function pnl(entry: number, exit: number, size: number): number {
  const tokens = (size * (1 - FEE)) / entry;
  return tokens * exit * (1 - FEE) - size;
}

export function replay(input: {
  pools: Series[];
  sol: Bar[];
  from: number;
  to: number;
  mode: "old" | "new";
  /** When false, positions leave only by stop, partial take-profit, or the trail. */
  timers?: boolean;
  /** Wider entries: block only on a -3% SOL hour, otherwise halve size when SOL is under its average. */
  wider?: boolean;
  equity0?: number;
  /** Skip thin pools and bars whose range is large versus the stop. Default cooldown stays 6h. */
  gap?: { minLiquidity: number; rangeVsStop: number; window: number };
  cooldownMs?: number;
}): { trades: ReplayTrade[]; equity: number; maxDrawdown: number } {
  const timers = input.timers ?? true;
  const equity0 = input.equity0 ?? 10_000;
  const cooldownMs = input.cooldownMs ?? 6 * 3_600_000;
  const poolLiquidity = new Map(input.pools.map((pool) => [pool.id, pool.liquidity]));
  let cash = equity0;
  let peak = equity0;
  let maxDd = 0;
  const trades: ReplayTrade[] = [];
  const open = new Map<string, { entry: number; stop: number; riskPct: number; size: number; left: number; peak: number; opened: number; tp: number; riskUsd: number }>();
  const lastLoss = new Map<string, number>();
  const buys = new Map<string, number[]>();
  const byTime = new Map<number, { id: string; bar: Bar; index: number; bars: Bar[] }[]>();
  for (const pool of input.pools) {
    pool.bars.forEach((bar, index) => {
      if (bar.t < input.from || bar.t > input.to) return;
      const list = byTime.get(bar.t) ?? [];
      list.push({ id: pool.id, bar, index, bars: pool.bars });
      byTime.set(bar.t, list);
    });
  }
  const solAt = new Map(input.sol.map((bar) => [bar.t, bar.c]));
  const times = [...byTime.keys()].sort((a, b) => a - b);
  for (const t of times) {
    const solCloses: number[] = [];
    for (const [ts, close] of solAt) if (ts <= t) solCloses.push(close);
    const solEma = ema(solCloses.slice(-24), 12);
    const solNow = solCloses[solCloses.length - 1];
    const solPrev = solCloses.length > 12 ? solCloses[solCloses.length - 13] : solNow;
    const solHour = solNow != null && solPrev != null && solPrev > 0 ? solNow / solPrev - 1 : 0;
    const riskOn = solEma != null && solNow != null && solNow > solEma;
    const hardOff = solHour < -0.03;
    const soft = !riskOn && !hardOff;
    for (const event of byTime.get(t) ?? []) {
      const held = open.get(event.id);
      if (held) {
        held.peak = Math.max(held.peak, event.bar.h);
        const stopPx = held.entry * (1 - held.riskPct);
        const breakEven = held.entry;
        const floor = held.tp > 0 ? Math.max(stopPx, breakEven) : stopPx;
        const trail = held.tp > 0 ? Math.max(floor, held.peak * (1 - held.riskPct)) : stopPx;
        const stop = trail;
        if (event.bar.l <= stop) {
          const exit = Math.min(event.bar.o, stop) * 0.998;
          const part = held.left;
          const result = pnl(held.entry, exit, held.size * part);
          const reason = held.tp === 0 ? "stop-loss" : stop <= breakEven * 1.002 ? "break-even" : "trailing";
          cash += held.size * part + result;
          trades.push({ id: event.id, pnl: result, risk: held.riskUsd * part, at: t, reason });
          open.delete(event.id);
          if (result < 0) lastLoss.set(event.id, t);
          continue;
        }
        const gain = event.bar.h / held.entry - 1;
        if (held.tp === 0 && gain >= 1.5 * held.riskPct && input.mode === "new") {
          const result = pnl(held.entry, held.entry * (1 + 1.5 * held.riskPct), held.size * 0.5);
          cash += held.size * 0.5 + result;
          trades.push({ id: event.id, pnl: result, risk: held.riskUsd * 0.5, at: t, reason: "take-profit" });
          held.left = 0.5;
          held.tp = 1;
        }
        const ageMin = (t - held.opened) / 60_000;
        const below = event.bar.c < held.entry;
        const stale = timers && (input.mode === "old" ? ageMin >= 15 && event.bar.c < held.entry * 1.02 : ageMin >= 45 && below);
        if (stale) {
          const result = pnl(held.entry, event.bar.c, held.size * held.left);
          cash += held.size * held.left + result;
          trades.push({ id: event.id, pnl: result, risk: held.riskUsd * held.left, at: t, reason: "time" });
          open.delete(event.id);
          if (result < 0) lastLoss.set(event.id, t);
        }
        continue;
      }
      if (open.size >= (input.mode === "old" ? 8 : 5)) continue;
      const look = event.bars.slice(Math.max(0, event.index - 12), event.index + 1);
      if (look.length < 8) continue;
      const prev = look[0].c;
      const ret = event.bar.c / prev - 1;
      const m5 = event.bar.c / look[look.length - 2].c - 1;
      const volAvg = look.slice(0, -1).reduce((sum, bar) => sum + bar.v, 0) / Math.max(1, look.length - 1);
      const range = atr(event.bars, event.index);
      if (input.mode === "old") {
        if (!(ret > -0.02)) continue;
      } else {
        if (input.wider ? hardOff : !riskOn) continue;
        const ma = ema(look.map((bar) => bar.c), 8);
        if (ma == null || event.bar.c < ma) continue;
        const volMult = input.wider ? 1.2 : 1.5;
        const minRet = input.wider ? -0.005 : 0;
        if (!(event.bar.v > volAvg * volMult) || !(ret > minRet) || m5 > 0.08) continue;
        const expected = Math.max(ret, (range ?? 0) / event.bar.c);
        if (expected < 0.012 * 3) continue;
        const lossAt = lastLoss.get(event.id) ?? 0;
        if (t - lossAt < cooldownMs) continue;
        const recent = (buys.get(event.id) ?? []).filter((at) => t - at < 86_400_000);
        if (recent.length >= 2) continue;
      }
      const equity = cash;
      const stopPct = input.mode === "old" ? 0.08 : Math.min(0.18, Math.max(0.03, 2 * ((range ?? event.bar.c * 0.03) / event.bar.c)));
      if (input.mode === "new" && input.gap) {
        const liq = poolLiquidity.get(event.id) ?? 0;
        if (liq < input.gap.minLiquidity) continue;
        const slice = event.bars.slice(Math.max(0, event.index - input.gap.window + 1), event.index + 1);
        let worst = 0;
        for (const bar of slice) if (bar.h > 0) worst = Math.max(worst, (bar.h - bar.l) / bar.h);
        if (worst > input.gap.rangeVsStop * stopPct) continue;
      }
      const riskBudget = input.mode === "old" ? equity * 0.02 : equity * 0.01;
      let size = input.mode === "old" ? Math.min(equity * 0.02, cash) : Math.min(riskBudget / stopPct, equity * 0.05, cash);
      if (input.wider && soft) size *= 0.5;
      const heat = [...open.values()].reduce((sum, row) => sum + row.riskUsd, 0);
      if (input.mode === "new" && heat + size * stopPct > equity * 0.06) continue;
      if (!(size >= 1) || !(cash > size)) continue;
      cash -= size;
      open.set(event.id, {
        entry: event.bar.c * (1 + FEE),
        stop: event.bar.c * (1 - stopPct),
        riskPct: stopPct,
        size,
        left: 1,
        peak: event.bar.c,
        opened: t,
        tp: 0,
        riskUsd: size * stopPct,
      });
      buys.set(event.id, [...(buys.get(event.id) ?? []), t]);
    }
    const marked = cash + [...open.entries()].reduce((sum, [id, row]) => {
      const last = byTime.get(t)?.find((item) => item.id === id)?.bar.c ?? row.entry;
      return sum + row.size * row.left + pnl(row.entry, last, row.size * row.left);
    }, 0);
    peak = Math.max(peak, marked);
    if (peak > 0) maxDd = Math.max(maxDd, (peak - marked) / peak);
  }
  for (const [id, row] of open) {
    const last = input.pools.find((pool) => pool.id === id)?.bars.at(-1);
    if (!last) continue;
    const result = pnl(row.entry, last.c, row.size * row.left);
    cash += row.size * row.left + result;
    trades.push({ id, pnl: result, risk: row.riskUsd * row.left, at: input.to, reason: "stop-loss" });
  }
  return { trades, equity: cash, maxDrawdown: maxDd };
}
