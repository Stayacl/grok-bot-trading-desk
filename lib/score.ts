/** Five checks, 100 points. A hard safety failure is capped just under the buy line. */

export type CheckId = "deployer" | "noise" | "pool" | "flow" | "crowd";

export type ScoreCheck = {
  id: CheckId;
  label: string;
  points: number;
  max: number;
  passed: boolean;
  reason: string;
};

export type Scored = {
  score: number;
  checks: ScoreCheck[];
  buy: boolean;
  veto: boolean;
  reason: string;
};

export type ScoreInput = {
  verdict: string;
  reason: string;
  rugScore: number | null;
  lpLockedPct: number | null;
  topHolderPct: number | null;
  ageHours: number;
  changeH1: number;
  changeH24: number;
  volumeH24: number;
  liquidityUsd: number;
  maxAgeDays: number;
  changeM5?: number | null;
  buysH1?: number | null;
  sellsH1?: number | null;
};

const MAX = { deployer: 16, noise: 12, pool: 12, flow: 28, crowd: 16 } as const;

export function coinNumber(key: string): string {
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return String((hash >>> 0) % 10000).padStart(4, "0");
}

function fit(checks: ScoreCheck[], cap: number): ScoreCheck[] {
  const raw = checks.reduce((sum, check) => sum + check.points, 0);
  if (raw <= cap) return checks;
  const floors = checks.map((check) => Math.floor((check.points * cap) / raw));
  let left = cap - floors.reduce((sum, points) => sum + points, 0);
  const rank = checks
    .map((check, index) => ({ index, frac: (check.points * cap) / raw - floors[index], points: check.points }))
    .sort((a, b) => b.frac - a.frac || b.points - a.points);
  for (const item of rank) {
    if (left <= 0) break;
    if (item.points <= 0) continue;
    floors[item.index] += 1;
    left -= 1;
  }
  return checks.map((check, index) => ({
    ...check,
    points: floors[index],
    passed: check.passed && floors[index] >= 8,
  }));
}

function deployer(input: ScoreInput): { check: ScoreCheck; veto: boolean } {
  const blocked = input.verdict === "BLOQUÉ";
  const reason = input.reason.toLowerCase();
  const hard =
    blocked &&
    (/rug/.test(reason) || /mint/.test(reason) || /gel|freeze/.test(reason) || /insider/.test(reason) || /danger/.test(reason) || /score rugcheck/.test(reason));
  if (hard && /mint/.test(reason)) {
    return { veto: true, check: { id: "deployer", label: "DEPLOYER", points: 0, max: MAX.deployer, passed: false, reason: "mint still live" } };
  }
  if (hard && /gel|freeze/.test(reason)) {
    return { veto: true, check: { id: "deployer", label: "DEPLOYER", points: 0, max: MAX.deployer, passed: false, reason: "freeze still live" } };
  }
  if (hard && /insider/.test(reason)) {
    return { veto: true, check: { id: "deployer", label: "DEPLOYER", points: 0, max: MAX.deployer, passed: false, reason: "insiders in older coins" } };
  }
  if (hard && (/rug/.test(reason) || /danger/.test(reason) || /score rugcheck/.test(reason))) {
    return { veto: true, check: { id: "deployer", label: "DEPLOYER", points: 0, max: MAX.deployer, passed: false, reason: "two rugs in the dev's older coins" } };
  }
  const score = input.rugScore;
  if (score == null && /rugcheck indisponible|en attente/i.test(input.reason)) {
    return { veto: false, check: { id: "deployer", label: "DEPLOYER", points: 4, max: MAX.deployer, passed: false, reason: "dev history unknown" } };
  }
  if (score == null) {
    return { veto: false, check: { id: "deployer", label: "DEPLOYER", points: 8, max: MAX.deployer, passed: true, reason: "no rug flagged" } };
  }
  if (score > 40) {
    return { veto: true, check: { id: "deployer", label: "DEPLOYER", points: 0, max: MAX.deployer, passed: false, reason: "two rugs in the dev's older coins" } };
  }
  if (score <= 10) {
    return { veto: false, check: { id: "deployer", label: "DEPLOYER", points: MAX.deployer, max: MAX.deployer, passed: true, reason: "no rug in older coins" } };
  }
  if (score <= 20) {
    return { veto: false, check: { id: "deployer", label: "DEPLOYER", points: 14, max: MAX.deployer, passed: true, reason: "no rug in older coins" } };
  }
  return { veto: false, check: { id: "deployer", label: "DEPLOYER", points: 8, max: MAX.deployer, passed: true, reason: "rug score elevated" } };
}

function noise(input: ScoreInput): ScoreCheck {
  const maxHours = Math.max(1, input.maxAgeDays) * 24;
  if (!(input.ageHours > 0)) {
    return { id: "noise", label: "NOISE", points: 4, max: MAX.noise, passed: false, reason: "age unknown" };
  }
  if (input.ageHours > maxHours || input.ageHours > 24 * 5) {
    return { id: "noise", label: "NOISE", points: input.ageHours > maxHours ? 0 : 4, max: MAX.noise, passed: false, reason: "hype from week-old accounts" };
  }
  if (input.changeH1 > 150) {
    return { id: "noise", label: "NOISE", points: 6, max: MAX.noise, passed: false, reason: "hype spike" };
  }
  return { id: "noise", label: "NOISE", points: MAX.noise, max: MAX.noise, passed: true, reason: "no week-old hype" };
}

function pool(input: ScoreInput): { check: ScoreCheck; veto: boolean } {
  const blocked = input.verdict === "BLOQUÉ" && /lp/i.test(input.reason);
  const lp = input.lpLockedPct;
  if (blocked || (lp != null && lp < 50)) {
    return { veto: true, check: { id: "pool", label: "POOL", points: 0, max: MAX.pool, passed: false, reason: "LP can be pulled" } };
  }
  if (lp == null) {
    return { veto: false, check: { id: "pool", label: "POOL", points: 4, max: MAX.pool, passed: false, reason: "LP unknown" } };
  }
  if (lp < 80) {
    return { veto: false, check: { id: "pool", label: "POOL", points: 8, max: MAX.pool, passed: true, reason: "LP not burned" } };
  }
  if (lp < 98) {
    return { veto: false, check: { id: "pool", label: "POOL", points: 12, max: MAX.pool, passed: true, reason: "LP locked" } };
  }
  return { veto: false, check: { id: "pool", label: "POOL", points: MAX.pool, max: MAX.pool, passed: true, reason: "LP locked" } };
}

function flow(input: ScoreInput): ScoreCheck {
  const turnover = input.liquidityUsd > 0 ? input.volumeH24 / input.liquidityUsd : 0;
  const alive = input.changeH1 > -2 || input.changeH24 > 0;
  const extended = (input.changeM5 ?? 0) > 18;
  const buys = input.buysH1 ?? null;
  const sells = input.sellsH1 ?? null;
  const sellPressure = buys != null && sells != null && sells > buys * 1.2;
  if (extended) {
    return { id: "flow", label: "FLOW", points: 6, max: MAX.flow, passed: false, reason: "extended pump" };
  }
  if (sellPressure) {
    return { id: "flow", label: "FLOW", points: 6, max: MAX.flow, passed: false, reason: "sellers in control" };
  }
  if (input.changeH1 > 0 && input.changeH1 < 25 && input.changeH24 > -5 && turnover >= 0.08 && turnover <= 4) {
    return { id: "flow", label: "FLOW", points: MAX.flow, max: MAX.flow, passed: true, reason: "volume confirms" };
  }
  if (alive && input.volumeH24 > 0) {
    return { id: "flow", label: "FLOW", points: 12, max: MAX.flow, passed: true, reason: "buyers still present" };
  }
  return { id: "flow", label: "FLOW", points: 4, max: MAX.flow, passed: false, reason: "no separate buyers" };
}

function crowd(input: ScoreInput): { check: ScoreCheck; veto: boolean } {
  const blocked = input.verdict === "BLOQUÉ" && /top|insider|concentration/i.test(input.reason);
  const top = input.topHolderPct;
  if (blocked || (top != null && top > 40)) {
    return { veto: true, check: { id: "crowd", label: "CROWD", points: 0, max: MAX.crowd, passed: false, reason: "top 10 own too much" } };
  }
  if (top == null) {
    return { veto: false, check: { id: "crowd", label: "CROWD", points: 4, max: MAX.crowd, passed: false, reason: "holders unknown" } };
  }
  if (top <= 12) {
    return { veto: false, check: { id: "crowd", label: "CROWD", points: MAX.crowd, max: MAX.crowd, passed: true, reason: "holders growing" } };
  }
  if (top <= 22) {
    return { veto: false, check: { id: "crowd", label: "CROWD", points: 14, max: MAX.crowd, passed: true, reason: "holders growing" } };
  }
  if (top <= 32) {
    return { veto: false, check: { id: "crowd", label: "CROWD", points: 8, max: MAX.crowd, passed: true, reason: "top 10 own a lot" } };
  }
  return { veto: false, check: { id: "crowd", label: "CROWD", points: 4, max: MAX.crowd, passed: false, reason: "top 10 own too much" } };
}

export function scoreCoin(input: ScoreInput, threshold = 70): Scored {
  const dev = deployer(input);
  const lp = pool(input);
  const holders = crowd(input);
  let checks = [dev.check, noise(input), lp.check, flow(input), holders.check];
  const veto = dev.veto || lp.veto || holders.veto;
  const line = Math.max(1, Math.round(threshold));
  if (veto) checks = fit(checks, line - 1);
  const score = checks.reduce((sum, check) => sum + check.points, 0);
  const weakest = [...checks].sort((a, b) => a.points / a.max - b.points / b.max)[0];
  const vetoReason = [dev, lp, holders].find((item) => item.veto)?.check.reason;
  return {
    score,
    checks,
    veto,
    buy: !veto && score >= line,
    reason: vetoReason ?? weakest?.reason ?? "5 checks",
  };
}

export function scoreCandidate(
  row: {
    verdict?: unknown;
    verdict_reason?: unknown;
    reason?: unknown;
    rug_score?: unknown;
    rugScore?: unknown;
    lp_locked_pct?: unknown;
    lpLockedPct?: unknown;
    top_holder_pct?: unknown;
    topHolderPct?: unknown;
    age_hours?: unknown;
    ageHours?: unknown;
    change_h1?: unknown;
    changeH1?: unknown;
    change_h24?: unknown;
    changeH24?: unknown;
    volume_h24?: unknown;
    volumeH24?: unknown;
    liquidity_usd?: unknown;
    liquidityUsd?: unknown;
    change_m5?: unknown;
    changeM5?: unknown;
    buys_h1?: unknown;
    buysH1?: unknown;
    sells_h1?: unknown;
    sellsH1?: unknown;
  },
  maxAgeDays: number,
  threshold: number,
): Scored {
  const num = (value: unknown): number => {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  };
  const maybe = (value: unknown): number | null => (value == null || value === "" ? null : num(value));
  return scoreCoin(
    {
      verdict: String(row.verdict ?? ""),
      reason: String(row.verdict_reason ?? row.reason ?? ""),
      rugScore: maybe(row.rug_score ?? row.rugScore),
      lpLockedPct: maybe(row.lp_locked_pct ?? row.lpLockedPct),
      topHolderPct: maybe(row.top_holder_pct ?? row.topHolderPct),
      ageHours: num(row.age_hours ?? row.ageHours),
      changeH1: num(row.change_h1 ?? row.changeH1),
      changeH24: num(row.change_h24 ?? row.changeH24),
      volumeH24: num(row.volume_h24 ?? row.volumeH24),
      liquidityUsd: num(row.liquidity_usd ?? row.liquidityUsd),
      maxAgeDays,
      changeM5: maybe(row.change_m5 ?? row.changeM5),
      buysH1: maybe(row.buys_h1 ?? row.buysH1),
      sellsH1: maybe(row.sells_h1 ?? row.sellsH1),
    },
    threshold,
  );
}
