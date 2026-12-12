import { feeFromPair } from "./costs";
import { classifyRisk, cleanSymbol, filterPair, isMajorMint, isPubkey, type Settings } from "./logic";

const DEX = "https://api.dexscreener.com";
const RUG = "https://api.rugcheck.xyz/v1/tokens";

export type ScannedPair = {
  mint: string;
  symbol: string;
  name: string;
  pairAddress: string;
  priceUsd: number;
  liquidityUsd: number;
  ageHours: number;
  changeH1: number;
  changeH24: number;
  volumeH24: number;
  decimals: number | null;
  verdict: "VALIDÉ" | "PRUDENCE" | "BLOQUÉ" | "IGNORÉ";
  reason: string;
  rugScore: number | null;
  lpLockedPct: number | null;
  topHolderPct: number | null;
  swapFeePct: number | null;
};

async function getJson(url: string, timeoutMs = 8000): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { accept: "application/json", "user-agent": "grok-bot-trading-desk" },
    });
    if (res.status === 429) throw new Error("limite de débit");
    if (!res.ok) throw new Error(`http ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function collectMints(payload: unknown, into: Set<string>) {
  const rows = Array.isArray(payload)
    ? payload
    : typeof payload === "object" && payload !== null && Array.isArray((payload as { pairs?: unknown }).pairs)
      ? (payload as { pairs: unknown[] }).pairs
      : [];
  for (const row of rows) {
    if (typeof row !== "object" || row === null) continue;
    const rec = row as Record<string, unknown>;
    const chain = String(rec.chainId ?? "");
    if (chain && chain !== "solana") continue;
    const mint = String(rec.tokenAddress ?? (rec.baseToken as { address?: string } | undefined)?.address ?? "");
    if (isPubkey(mint) && !isMajorMint(mint)) into.add(mint);
  }
}

type RawPair = {
  chainId?: string;
  pairAddress?: string;
  baseToken?: { address?: string; symbol?: string; name?: string };
  priceUsd?: string;
  liquidity?: { usd?: number };
  pairCreatedAt?: number;
  priceChange?: { h1?: number; h24?: number };
  volume?: { h24?: number };
  labels?: string[];
  feeBps?: number;
  fee?: number;
};

function bestPair(rows: RawPair[], mint: string): RawPair | null {
  const matches = rows.filter(
    (row) => row.chainId === "solana" && row.baseToken?.address === mint && isPubkey(row.pairAddress ?? ""),
  );
  matches.sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0));
  return matches[0] ?? null;
}

function mainLpLockedPct(markets: unknown): number | null {
  if (!Array.isArray(markets)) return null;
  let bestUsd = -1;
  let bestPct: number | null = null;
  for (const market of markets) {
    if (typeof market !== "object" || market === null) continue;
    const lp = (market as { lp?: { lpLockedPct?: number; lpLockedUSD?: number } }).lp;
    if (!lp || typeof lp.lpLockedPct !== "number") continue;
    const usd = typeof lp.lpLockedUSD === "number" ? lp.lpLockedUSD : 0;
    if (usd >= bestUsd) {
      bestUsd = usd;
      bestPct = lp.lpLockedPct;
    }
  }
  return bestPct;
}

const LIST_SOURCES = [
  `${DEX}/token-profiles/latest/v1`,
  `${DEX}/token-boosts/latest/v1`,
  `${DEX}/token-boosts/top/v1`,
];
const SEARCHES = ["pumpswap", "meteora", "raydium", "moonshot", "pump"];

function pairsFrom(payload: unknown): RawPair[] {
  if (Array.isArray(payload)) return payload as RawPair[];
  if (typeof payload === "object" && payload !== null && Array.isArray((payload as { pairs?: unknown }).pairs)) {
    return (payload as { pairs: RawPair[] }).pairs;
  }
  return [];
}

export async function scanMarket(settings: Settings, now = Date.now(), rugBudget = 8): Promise<{
  pairsSeen: number;
  eligible: number;
  validated: number;
  blocked: number;
  fresh: number;
  rows: ScannedPair[];
  notes: string[];
}> {
  const notes: string[] = [];
  const mints = new Set<string>();
  const pairRows: RawPair[] = [];
  for (const url of LIST_SOURCES) {
    try {
      collectMints(await getJson(url), mints);
    } catch (error) {
      const label = url.includes("top") ? "boosts top" : url.includes("boost") ? "boosts" : "profils";
      notes.push(`source ${label}: ${error instanceof Error ? error.message : "erreur"}`);
    }
  }
  for (const query of SEARCHES) {
    try {
      const found = pairsFrom(await getJson(`${DEX}/latest/dex/search?q=${encodeURIComponent(query)}`));
      for (const pair of found) {
        if (pair.chainId !== "solana") continue;
        const mint = pair.baseToken?.address ?? "";
        if (!isPubkey(mint) || isMajorMint(mint)) continue;
        mints.add(mint);
        pairRows.push(pair);
      }
    } catch (error) {
      notes.push(`recherche ${query}: ${error instanceof Error ? error.message : "erreur"}`);
    }
  }

  const covered = new Set(pairRows.map((pair) => pair.baseToken?.address).filter((mint): mint is string => Boolean(mint)));
  const missing = [...mints].filter((mint) => !covered.has(mint)).slice(0, 90);
  for (let i = 0; i < missing.length; i += 30) {
    const slice = missing.slice(i, i + 30);
    try {
      pairRows.push(...(asArray(await getJson(`${DEX}/tokens/v1/solana/${slice.join(",")}`)) as RawPair[]));
    } catch (error) {
      notes.push(`paires: ${error instanceof Error ? error.message : "erreur"}`);
      break;
    }
  }
  const list = [...new Set([...covered, ...missing])];
  const pairsSeen = list.length;
  if (list.length === 0) {
    return { pairsSeen: 0, eligible: 0, validated: 0, blocked: 0, fresh: 0, rows: [], notes };
  }

  const drafted: ScannedPair[] = [];
  for (const mint of list) {
    const pair = bestPair(pairRows, mint);
    if (!pair) continue;
    const liquidity = pair.liquidity?.usd ?? null;
    const filtered = filterPair({
      liquidityUsd: liquidity,
      createdAtMs: typeof pair.pairCreatedAt === "number" ? pair.pairCreatedAt : null,
      now,
      settings,
    });
    const price = Number(pair.priceUsd);
    const base = {
      mint,
      symbol: cleanSymbol(pair.baseToken?.symbol),
      name: (pair.baseToken?.name ?? "").slice(0, 48),
      pairAddress: pair.pairAddress ?? "",
      priceUsd: Number.isFinite(price) ? price : 0,
      liquidityUsd: liquidity ?? 0,
      ageHours: filtered.ok ? filtered.ageHours : 0,
      changeH1: pair.priceChange?.h1 ?? 0,
      changeH24: pair.priceChange?.h24 ?? 0,
      volumeH24: pair.volume?.h24 ?? 0,
      decimals: null as number | null,
      rugScore: null as number | null,
      lpLockedPct: null as number | null,
      topHolderPct: null as number | null,
      swapFeePct: feeFromPair(pair),
    };
    if (!filtered.ok || !(base.priceUsd > 0)) {
      drafted.push({ ...base, verdict: "IGNORÉ", reason: filtered.ok ? "prix absent" : filtered.reason });
      continue;
    }
    drafted.push({ ...base, verdict: "PRUDENCE", reason: "en attente RugCheck" });
  }

  const eligibleRows = drafted.filter((row) => row.verdict !== "IGNORÉ");
  eligibleRows.sort((a, b) => b.changeH1 - a.changeH1 || b.liquidityUsd - a.liquidityUsd);
  const toCheck = eligibleRows.slice(0, rugBudget);

  for (const row of toCheck) {
    try {
      const report = (await getJson(`${RUG}/${row.mint}/report`, 12_000)) as Record<string, unknown>;
      const holders = Array.isArray(report.topHolders) ? report.topHolders : [];
      let top = 0;
      let insider = 0;
      for (const holder of holders) {
        if (typeof holder !== "object" || holder === null) continue;
        const pct = Number((holder as { pct?: number }).pct ?? 0);
        if (pct > top) top = pct;
        if ((holder as { insider?: boolean }).insider) insider += pct;
      }
      const token = (report.token ?? {}) as { decimals?: number };
      const risks = Array.isArray(report.risks) ? report.risks : [];
      const danger = risks
        .filter((risk) => typeof risk === "object" && risk !== null && (risk as { level?: string }).level === "danger")
        .map((risk) => String((risk as { name?: string }).name ?? "risque danger"));
      const classified = classifyRisk({
        mintAuthority: typeof report.mintAuthority === "string" ? report.mintAuthority : null,
        freezeAuthority: typeof report.freezeAuthority === "string" ? report.freezeAuthority : null,
        rugged: report.rugged === true,
        scoreNormalised: typeof report.score_normalised === "number" ? report.score_normalised : null,
        lpLockedPct: mainLpLockedPct(report.markets),
        topHolderPct: holders.length ? top : null,
        insiderHolderPct: insider,
        dangerRisks: danger,
      });
      row.verdict = classified.verdict;
      row.reason = classified.reason;
      row.rugScore = typeof report.score_normalised === "number" ? report.score_normalised : null;
      row.lpLockedPct = mainLpLockedPct(report.markets);
      row.topHolderPct = holders.length ? top : null;
      row.decimals = typeof token.decimals === "number" ? token.decimals : null;
    } catch (error) {
      row.verdict = "PRUDENCE";
      row.reason = `RugCheck indisponible (${error instanceof Error ? error.message : "erreur"})`;
    }
  }

  const fresh = eligibleRows.filter((row) => row.ageHours > 0 && row.ageHours <= 24).length;
  return {
    pairsSeen,
    eligible: eligibleRows.length,
    validated: drafted.filter((row) => row.verdict === "VALIDÉ").length,
    blocked: drafted.filter((row) => row.verdict === "BLOQUÉ").length,
    fresh,
    rows: drafted,
    notes,
  };
}

export async function fetchPrices(mints: string[]): Promise<Map<string, { price: number; pair: string }>> {
  const out = new Map<string, { price: number; pair: string }>();
  const unique = [...new Set(mints.filter(isPubkey))];
  for (let i = 0; i < unique.length; i += 30) {
    const slice = unique.slice(i, i + 30);
    if (slice.length === 0) continue;
    const payload = await getJson(`${DEX}/tokens/v1/solana/${slice.join(",")}`);
    const rows = asArray(payload) as RawPair[];
    for (const mint of slice) {
      const pair = bestPair(rows, mint);
      const price = Number(pair?.priceUsd);
      if (pair && Number.isFinite(price) && price > 0) {
        out.set(mint, { price, pair: pair.pairAddress ?? "" });
      }
    }
  }
  return out;
}

export async function fetchSolPrice(): Promise<number | null> {
  try {
    const payload = await getJson(`${DEX}/tokens/v1/solana/${SOL_FOR_PRICE}`);
    const rows = asArray(payload) as RawPair[];
    const pair = rows.find((row) => row.chainId === "solana" && Number(row.priceUsd) > 0);
    const price = Number(pair?.priceUsd);
    return Number.isFinite(price) ? price : null;
  } catch {
    return null;
  }
}

const SOL_FOR_PRICE = "So11111111111111111111111111111111111111112";
