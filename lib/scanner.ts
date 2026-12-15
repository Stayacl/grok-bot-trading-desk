import { feeFromPair } from "./costs";
import { classifyRisk, cleanSymbol, createdAtMs, filterPair, isMajorAsset, isMajorMint, isPubkey, type Settings } from "./logic";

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
  changeM5: number;
  changeH1: number;
  changeH6: number;
  changeH24: number;
  volumeM5: number;
  volumeH1: number;
  volumeH24: number;
  buysH1: number;
  sellsH1: number;
  decimals: number | null;
  verdict: "VALIDÉ" | "PRUDENCE" | "BLOQUÉ" | "IGNORÉ";
  reason: string;
  rugScore: number | null;
  lpLockedPct: number | null;
  topHolderPct: number | null;
  swapFeePct: number | null;
};

const RESPONSE_CAP = 800_000;
const MAX_MINTS = 24;
const MAX_TRACKED = 80;
const CACHE_MS = 20 * 60_000;
const GECKO = "https://api.geckoterminal.com/api/v2/networks/solana/trending_pools?page=1&include=base_token";

type Source = { name: string; url: string; kind: "mints" | "pairs" | "gecko" | "jupiter" };

const SOURCES: Source[] = [
  { name: "profils", url: `${DEX}/token-profiles/latest/v1`, kind: "mints" },
  { name: "boosts", url: `${DEX}/token-boosts/latest/v1`, kind: "mints" },
  { name: "boosts top", url: `${DEX}/token-boosts/top/v1`, kind: "mints" },
  { name: "recherche", url: `${DEX}/latest/dex/search?q=solana`, kind: "pairs" },
  { name: "gecko trending", url: GECKO, kind: "gecko" },
  { name: "gecko trending 2", url: "https://api.geckoterminal.com/api/v2/networks/solana/trending_pools?page=2&include=base_token", kind: "gecko" },
  { name: "jupiter organic", url: "https://lite-api.jup.ag/tokens/v2/toporganicscore/6h?limit=40", kind: "jupiter" },
  { name: "gecko new", url: "https://api.geckoterminal.com/api/v2/networks/solana/new_pools?page=1&include=base_token", kind: "gecko" },
  { name: "gecko new 2", url: "https://api.geckoterminal.com/api/v2/networks/solana/new_pools?page=2&include=base_token", kind: "gecko" },
  { name: "gecko new 3", url: "https://api.geckoterminal.com/api/v2/networks/solana/new_pools?page=3&include=base_token", kind: "gecko" },
];

let sourceCursor = 0;
const sourceQuietUntil = new Map<string, number>();
const rugCache = new Map<string, { at: number; report: Record<string, unknown> }>();
let rugQuietUntil = 0;
const RUG_TTL_MS = 20 * 60_000;
let pairCache: { at: number; pairs: SlimPair[] } | null = null;
const markCache = new Map<string, { price: number; pair: string; at: number }>();

function rememberMark(mint: string, price: number, pair: string, at: number) {
  if (!isPubkey(mint) || !(price > 0)) return;
  markCache.set(mint, { price, pair, at });
  if (markCache.size > 64) {
    const oldest = [...markCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (oldest) markCache.delete(oldest[0]);
  }
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readJson(url: string, timeoutMs: number): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { accept: "application/json", "user-agent": "grok-bot-trading-desk" },
    });
    if (res.status === 429) throw new Error("limite de débit");
    if (!res.ok) throw new Error(`http ${res.status}`);
    const reader = res.body?.getReader();
    if (!reader) return null;
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > RESPONSE_CAP) {
        await reader.cancel();
        throw new Error("réponse trop volumineuse");
      }
      chunks.push(value);
    }
    const body = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      body.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return JSON.parse(new TextDecoder().decode(body)) as unknown;
  } finally {
    clearTimeout(timer);
  }
}

async function getJson(url: string, timeoutMs = 8000, attempts = 3): Promise<unknown> {
  let last: Error = new Error("erreur");
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await readJson(url, timeoutMs);
    } catch (error) {
      last = error instanceof Error ? error : new Error("erreur");
      if (!last.message.includes("limite de débit") || attempt === attempts - 1) break;
      await new Promise((resolve) => setTimeout(resolve, 1_200 * (attempt + 1)));
    }
  }
  throw last;
}

function collectMints(payload: unknown, into: Set<string>) {
  const rows = Array.isArray(payload)
    ? payload
    : typeof payload === "object" && payload !== null && Array.isArray((payload as { pairs?: unknown }).pairs)
      ? (payload as { pairs: unknown[] }).pairs
      : [];
  for (const row of rows) {
    if (into.size >= MAX_MINTS) return;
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
  quoteToken?: { address?: string; symbol?: string; name?: string };
  priceUsd?: string;
  liquidity?: { usd?: number };
  pairCreatedAt?: number;
  priceChange?: { m5?: number; h1?: number; h6?: number; h24?: number };
  volume?: { m5?: number; h1?: number; h24?: number };
  txns?: { h1?: { buys?: number; sells?: number } };
  labels?: string[];
  feeBps?: number;
  fee?: number;
};

type SlimPair = {
  mint: string;
  symbol: string;
  name: string;
  pairAddress: string;
  priceUsd?: string;
  liquidityUsd: number;
  pairCreatedAt: number | null;
  changeM5: number;
  changeH1: number;
  changeH6: number;
  changeH24: number;
  volumeM5: number;
  volumeH1: number;
  volumeH24: number;
  buysH1: number;
  sellsH1: number;
  labels?: string[];
  feeBps?: number;
  fee?: number;
};

function slimPair(row: RawPair, allowMajor: boolean): SlimPair | null {
  if (row.chainId !== "solana") return null;
  const mint = row.baseToken?.address ?? "";
  const symbol = row.baseToken?.symbol ?? "";
  if (!isPubkey(mint) || !isPubkey(row.pairAddress ?? "")) return null;
  if (!allowMajor && isMajorAsset(mint, symbol)) return null;
  return {
    mint,
    symbol,
    name: (row.baseToken?.name ?? "").slice(0, 48),
    pairAddress: row.pairAddress ?? "",
    priceUsd: row.priceUsd,
    liquidityUsd: row.liquidity?.usd ?? 0,
    pairCreatedAt: createdAtMs(typeof row.pairCreatedAt === "number" ? row.pairCreatedAt : null),
    changeM5: row.priceChange?.m5 ?? 0,
    changeH1: row.priceChange?.h1 ?? 0,
    changeH6: row.priceChange?.h6 ?? 0,
    changeH24: row.priceChange?.h24 ?? 0,
    volumeM5: row.volume?.m5 ?? 0,
    volumeH1: row.volume?.h1 ?? 0,
    volumeH24: row.volume?.h24 ?? 0,
    buysH1: row.txns?.h1?.buys ?? 0,
    sellsH1: row.txns?.h1?.sells ?? 0,
    labels: row.labels,
    feeBps: row.feeBps,
    fee: row.fee,
  };
}

function consider(into: Map<string, SlimPair>, pair: SlimPair, max: number) {
  const prev = into.get(pair.mint);
  if (prev) {
    const created = pair.pairCreatedAt ?? prev.pairCreatedAt;
    if (pair.liquidityUsd >= prev.liquidityUsd) into.set(pair.mint, { ...pair, pairCreatedAt: created });
    else if (prev.pairCreatedAt == null && pair.pairCreatedAt != null) prev.pairCreatedAt = pair.pairCreatedAt;
    return;
  }
  if (into.size >= max) {
    let lowKey: string | null = null;
    let low = Infinity;
    for (const [mint, row] of into) {
      if (row.liquidityUsd < low) {
        low = row.liquidityUsd;
        lowKey = mint;
      }
    }
    if (lowKey == null || pair.liquidityUsd <= low) return;
    into.delete(lowKey);
  }
  into.set(pair.mint, pair);
}

function absorb(payload: unknown, into: Map<string, SlimPair>, allowMajor: boolean, max: number) {
  for (const row of pairsFrom(payload)) {
    const slim = slimPair(row, allowMajor);
    if (slim) consider(into, slim, max);
  }
}

function poolAccounts(markets: unknown): Set<string> {
  const ids = new Set<string>();
  if (!Array.isArray(markets)) return ids;
  for (const market of markets) {
    if (typeof market !== "object" || market === null) continue;
    const row = market as { pubkey?: string; mintLP?: string };
    if (row.pubkey) ids.add(row.pubkey);
    if (row.mintLP) ids.add(row.mintLP);
  }
  return ids;
}

function holderConcentration(holders: unknown, markets: unknown): { top: number | null; insider: number } {
  if (!Array.isArray(holders) || holders.length === 0) return { top: null, insider: 0 };
  const pools = poolAccounts(markets);
  let top = 0;
  let insider = 0;
  let saw = false;
  for (const holder of holders.slice(0, 16)) {
    if (typeof holder !== "object" || holder === null) continue;
    const row = holder as { pct?: number; insider?: boolean; address?: string; owner?: string };
    if ((row.address && pools.has(row.address)) || (row.owner && pools.has(row.owner))) continue;
    const pct = Number(row.pct ?? 0);
    if (!(pct > 0)) continue;
    saw = true;
    if (pct > top) top = pct;
    if (row.insider) insider += pct;
  }
  return { top: saw ? top : null, insider };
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

function absorbGecko(payload: unknown, into: Map<string, SlimPair>) {
  if (typeof payload !== "object" || payload === null) return;
  const body = payload as {
    data?: unknown[];
    included?: { id?: string; attributes?: { address?: string; symbol?: string; name?: string } }[];
  };
  const tokens = new Map<string, { address?: string; symbol?: string; name?: string }>();
  for (const item of body.included ?? []) {
    if (item.id && item.attributes) tokens.set(item.id, item.attributes);
  }
  for (const item of body.data ?? []) {
    if (typeof item !== "object" || item === null) continue;
    const pool = item as {
      attributes?: Record<string, unknown>;
      relationships?: { base_token?: { data?: { id?: string } } };
    };
    const attrs = pool.attributes ?? {};
    const baseId = pool.relationships?.base_token?.data?.id ?? "";
    const token = tokens.get(baseId);
    const mint = token?.address || baseId.replace(/^solana_/, "");
    const pairAddress = String(attrs.address ?? "");
    const symbol = token?.symbol ?? String(attrs.name ?? "").split("/")[0];
    if (!isPubkey(mint) || isMajorAsset(mint, symbol) || !isPubkey(pairAddress)) continue;
    const created = typeof attrs.pool_created_at === "string" ? Date.parse(attrs.pool_created_at) : Number.NaN;
    const change = (attrs.price_change_percentage ?? {}) as { m5?: string; h1?: string; h6?: string; h24?: string };
    const volume = (attrs.volume_usd ?? {}) as { m5?: string; h1?: string; h24?: string };
    const txns = (attrs.transactions ?? {}) as { h1?: { buys?: number; sells?: number } };
    consider(
      into,
      {
        mint,
        symbol,
        name: (token?.name ?? "").slice(0, 48),
        pairAddress,
        priceUsd: String(attrs.base_token_price_usd ?? ""),
        liquidityUsd: Number(attrs.reserve_in_usd) || 0,
        pairCreatedAt: Number.isFinite(created) ? created : null,
        changeM5: Number(change.m5) || 0,
        changeH1: Number(change.h1) || 0,
        changeH6: Number(change.h6) || 0,
        changeH24: Number(change.h24) || 0,
        volumeM5: Number(volume.m5) || 0,
        volumeH1: Number(volume.h1) || 0,
        volumeH24: Number(volume.h24) || 0,
        buysH1: Number(txns.h1?.buys) || 0,
        sellsH1: Number(txns.h1?.sells) || 0,
      },
      MAX_TRACKED,
    );
  }
}

function pairsFrom(payload: unknown): RawPair[] {
  if (Array.isArray(payload)) return payload as RawPair[];
  if (typeof payload === "object" && payload !== null && Array.isArray((payload as { pairs?: unknown }).pairs)) {
    return (payload as { pairs: RawPair[] }).pairs;
  }
  return [];
}

function nextSource(): Source | null {
  const now = Date.now();
  for (let i = 0; i < SOURCES.length; i++) {
    const source = SOURCES[sourceCursor % SOURCES.length];
    sourceCursor += 1;
    if ((sourceQuietUntil.get(source.name) ?? 0) > now) continue;
    return source;
  }
  return null;
}

function absorbJupiter(payload: unknown, mints: Set<string>) {
  if (!Array.isArray(payload)) return;
  for (const row of payload) {
    if (mints.size >= MAX_MINTS) return;
    const rec = row as { id?: string; symbol?: string };
    const mint = String(rec.id ?? "");
    if (isPubkey(mint) && !isMajorAsset(mint, rec.symbol)) mints.add(mint);
  }
}

async function loadOneSource(notes: string[], failure: (error: unknown) => string): Promise<SlimPair[]> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const source = nextSource();
    if (!source) break;
    const found = new Map<string, SlimPair>();
    try {
      const payload = await getJson(source.url);
      if (source.kind === "gecko") absorbGecko(payload, found);
      else if (source.kind === "pairs") absorb(payload, found, false, MAX_TRACKED);
      else {
        const mints = new Set<string>();
        if (source.kind === "jupiter") absorbJupiter(payload, mints);
        else collectMints(payload, mints);
        const missing = [...mints].slice(0, MAX_MINTS);
        if (missing.length > 0) {
          await pause(400);
          absorb(await getJson(`${DEX}/tokens/v1/solana/${missing.join(",")}`), found, false, MAX_TRACKED);
        }
      }
      if (found.size > 0) return [...found.values()];
      notes.push(`source ${source.name}: vide`);
    } catch (error) {
      const message = failure(error);
      notes.push(`source ${source.name}: ${message}`);
      if (message.includes("limite de débit")) sourceQuietUntil.set(source.name, Date.now() + 90_000 * (attempt + 1));
      else return [];
    }
  }
  return [];
}

export function hydratePairCache(raw: string | null): void {
  if (pairCache || !raw) return;
  try {
    const pairs = JSON.parse(raw) as SlimPair[];
    if (!Array.isArray(pairs) || pairs.length === 0) return;
    pairCache = { at: Date.now(), pairs: pairs.filter((pair) => pair && isPubkey(pair.mint)).slice(0, 80) };
  } catch {
    /* a bad cache row is ignored */
  }
}

export function dumpPairCache(): string {
  return JSON.stringify((pairCache?.pairs ?? []).slice(0, 80));
}

export async function scanMarket(settings: Settings, now = Date.now(), rugBudget = 12): Promise<{
  pairsSeen: number;
  eligible: number;
  validated: number;
  blocked: number;
  fresh: number;
  rows: ScannedPair[];
  notes: string[];
}> {
  const notes: string[] = [];
  const best = new Map<string, SlimPair>();
  const failure = (error: unknown) => (error instanceof Error ? error.message : "erreur");
  const loaded = await loadOneSource(notes, failure);
  const merged = new Map<string, SlimPair>();
  const keep = (pair: SlimPair) => {
    if (isMajorAsset(pair.mint, pair.symbol)) return;
    const prev = merged.get(pair.mint);
    if (!prev || pair.liquidityUsd >= prev.liquidityUsd) {
      merged.set(pair.mint, { ...pair, pairCreatedAt: pair.pairCreatedAt ?? prev?.pairCreatedAt ?? null });
    } else if (prev.pairCreatedAt == null && pair.pairCreatedAt != null) prev.pairCreatedAt = pair.pairCreatedAt;
  };
  if (pairCache && Date.now() - pairCache.at < CACHE_MS) {
    for (const pair of pairCache.pairs) keep(pair);
  }
  for (const pair of loaded) keep(pair);
  const survivors = [...merged.values()].filter((pair) => filterPair({
    liquidityUsd: pair.liquidityUsd,
    createdAtMs: pair.pairCreatedAt,
    now,
    settings,
  }).ok);
  const ranked = survivors.sort((a, b) => b.liquidityUsd - a.liquidityUsd).slice(0, 80);
  if (ranked.length > 0 || merged.size > 0) {
    const at = Date.now();
    pairCache = { at, pairs: ranked.length > 0 ? ranked : survivors };
    for (const pair of ranked) {
      consider(best, pair, 80);
      rememberMark(pair.mint, Number(pair.priceUsd), pair.pairAddress, at);
    }
    if (loaded.length === 0) notes.push(`cache ${ranked.length} paires`);
    notes.push(`univers ${merged.size} hors majors · ${survivors.length} dans la fenêtre · ${ranked.length} gardés`);
  }
  const pairsSeen = best.size;
  if (pairsSeen === 0) {
    return { pairsSeen: 0, eligible: 0, validated: 0, blocked: 0, fresh: 0, rows: [], notes };
  }

  const drafted: ScannedPair[] = [];
  for (const pair of best.values()) {
    const filtered = filterPair({
      liquidityUsd: pair.liquidityUsd,
      createdAtMs: pair.pairCreatedAt,
      now,
      settings,
    });
    const price = Number(pair.priceUsd);
    const base = {
      mint: pair.mint,
      symbol: cleanSymbol(pair.symbol),
      name: pair.name,
      pairAddress: pair.pairAddress,
      priceUsd: Number.isFinite(price) ? price : 0,
      liquidityUsd: pair.liquidityUsd,
      ageHours: filtered.ok ? filtered.ageHours : 0,
      changeM5: pair.changeM5,
      changeH1: pair.changeH1,
      changeH6: pair.changeH6,
      changeH24: pair.changeH24,
      volumeM5: pair.volumeM5,
      volumeH1: pair.volumeH1,
      volumeH24: pair.volumeH24,
      buysH1: pair.buysH1,
      sellsH1: pair.sellsH1,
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
  const applyRug = (row: ScannedPair, report: Record<string, unknown>) => {
    const markets = Array.isArray(report.markets) ? report.markets.slice(0, 8) : report.markets;
    const holders = holderConcentration(report.topHolders, markets);
    const token = (report.token ?? {}) as { decimals?: number };
    const risks = Array.isArray(report.risks) ? report.risks.slice(0, 16) : [];
    const danger = risks
      .filter((risk) => typeof risk === "object" && risk !== null && (risk as { level?: string }).level === "danger")
      .map((risk) => String((risk as { name?: string }).name ?? "risque danger"));
    const score = typeof report.score_normalised === "number" ? report.score_normalised : null;
    const lp = mainLpLockedPct(markets);
    const classified = classifyRisk({
      mintAuthority: typeof report.mintAuthority === "string" ? report.mintAuthority : null,
      freezeAuthority: typeof report.freezeAuthority === "string" ? report.freezeAuthority : null,
      rugged: report.rugged === true,
      scoreNormalised: score,
      lpLockedPct: lp,
      topHolderPct: holders.top,
      insiderHolderPct: holders.insider,
      dangerRisks: danger,
    });
    row.verdict = classified.verdict;
    row.reason = classified.reason;
    row.rugScore = score;
    row.lpLockedPct = lp;
    row.topHolderPct = holders.top;
    row.decimals = typeof token.decimals === "number" ? token.decimals : null;
  };
  let rugCached = 0;
  for (const row of eligibleRows) {
    const hit = rugCache.get(row.mint);
    if (!hit || Date.now() - hit.at > RUG_TTL_MS) continue;
    applyRug(row, hit.report);
    rugCached += 1;
  }
  const rugQueue = eligibleRows
    .filter((row) => row.reason === "en attente RugCheck")
    .sort((a, b) => b.liquidityUsd - a.liquidityUsd)
    .slice(0, rugBudget);
  let rugFetched = 0;
  let rugFailed = 0;
  for (const row of rugQueue) {
    if (Date.now() < rugQuietUntil) {
      row.reason = "RugCheck indisponible (limite de débit)";
      rugFailed += 1;
      continue;
    }
    try {
      const report = (await getJson(`${RUG}/${row.mint}/report`, 8_000, 1)) as Record<string, unknown>;
      rugCache.set(row.mint, { at: Date.now(), report });
      applyRug(row, report);
      rugFetched += 1;
      await pause(200);
    } catch (error) {
      const message = error instanceof Error ? error.message : "erreur";
      if (message.includes("limite de débit")) rugQuietUntil = Date.now() + 45_000;
      row.verdict = "PRUDENCE";
      row.reason = `RugCheck indisponible (${message})`;
      rugFailed += 1;
    }
  }
  const rugKnown = eligibleRows.filter((row) => row.rugScore != null || row.lpLockedPct != null || row.topHolderPct != null).length;
  notes.push(`rugcheck ${rugKnown}/${eligibleRows.length} avec données · ${rugCached} cache · ${rugFetched} nouveaux · ${rugFailed} échecs`);

  const rejected = new Map<string, number>();
  for (const row of drafted) {
    if (row.verdict !== "IGNORÉ") continue;
    const key = row.reason.startsWith("liquidité")
      ? "liquidité"
      : row.reason.includes("inconnu")
        ? "âge?"
        : row.reason.includes("<")
          ? "âge<"
          : row.reason.includes(">")
            ? "âge>"
            : row.reason.startsWith("prix")
              ? "prix"
              : "filtre";
    rejected.set(key, (rejected.get(key) ?? 0) + 1);
  }
  if (rejected.size > 0) {
    notes.push(`rejets: ${[...rejected.entries()].map(([key, count]) => `${key} ${count}`).join(", ")}`);
  }
  const ageSample = [...best.values()].slice(0, 5).map((pair) => {
    const ms = createdAtMs(pair.pairCreatedAt);
    const age = ms == null ? "?" : ((now - ms) / 3_600_000).toFixed(1);
    return `${cleanSymbol(pair.symbol)} ${age}h/${Math.round(pair.liquidityUsd / 1000)}k`;
  });
  if (ageSample.length > 0) notes.push(`âges ${ageSample.join(", ")}`);
  const fresh = eligibleRows.filter((row) => row.ageHours > 0 && row.ageHours <= 24).length;
  const rank = { VALIDÉ: 0, BLOQUÉ: 1, PRUDENCE: 2, IGNORÉ: 3 };
  const rows = drafted
    .filter((row) => row.verdict !== "IGNORÉ")
    .sort((a, b) => rank[a.verdict] - rank[b.verdict] || b.liquidityUsd - a.liquidityUsd)
    .slice(0, 40);
  return {
    pairsSeen,
    eligible: eligibleRows.length,
    validated: drafted.filter((row) => row.verdict === "VALIDÉ").length,
    blocked: drafted.filter((row) => row.verdict === "BLOQUÉ").length,
    fresh,
    rows,
    notes,
  };
}

export type MarkQuote = { price: number; pair: string; at: number; source: "dex" | "cache" | "gecko" };

const GECKO_PRICE = "https://api.geckoterminal.com/api/v2/simple/networks/solana/token_price";

function geckoPrices(payload: unknown): Record<string, string> {
  if (typeof payload !== "object" || payload === null) return {};
  const attrs = (payload as { data?: { attributes?: { token_prices?: Record<string, string> } } }).data?.attributes?.token_prices;
  return attrs ?? {};
}

const GECKO_POOLS = "https://api.geckoterminal.com/api/v2/networks/solana/pools/multi";

function holdKey(mint: string): string {
  return mint.trim();
}

/** Held names first: one batched pair quote, then the pool fallback. Cache is only used when both miss. */
export async function quoteHeld(holds: { mint: string; pair: string | null }[]): Promise<Map<string, MarkQuote>> {
  const out = new Map<string, MarkQuote>();
  const byPair = new Map<string, string>();
  for (const hold of holds) {
    const mint = holdKey(hold.mint);
    const pair = hold.pair?.trim() ?? "";
    if (!isPubkey(mint) || !isPubkey(pair)) continue;
    byPair.set(pair, mint);
  }
  const pairIds = [...byPair.keys()];
  if (pairIds.length > 0) {
    try {
      const payload = await getJson(`${DEX}/latest/dex/pairs/solana/${pairIds.join(",")}`, 5000, 1);
      const at = Date.now();
      for (const row of pairsFrom(payload)) {
        const pair = row.pairAddress ?? "";
        const mint = byPair.get(pair) ?? holdKey(row.baseToken?.address ?? "");
        const price = Number(row.priceUsd);
        if (!isPubkey(mint) || !(price > 0) || !holds.some((hold) => holdKey(hold.mint) === mint)) continue;
        rememberMark(mint, price, pair, at);
        out.set(mint, { price, pair, at, source: "dex" });
      }
    } catch {
      /* try the pool endpoint before any cached print */
    }
  }
  const missingPairs = pairIds.filter((pair) => {
    const mint = byPair.get(pair);
    return mint != null && !out.has(mint);
  });
  if (missingPairs.length > 0) {
    try {
      const payload = await getJson(`${GECKO_POOLS}/${missingPairs.join(",")}`, 8000, 2);
      const data = (typeof payload === "object" && payload !== null ? (payload as { data?: unknown[] }).data : undefined) ?? [];
      const at = Date.now();
      for (const item of data) {
        if (typeof item !== "object" || item === null) continue;
        const attrs = (item as { attributes?: Record<string, unknown> }).attributes ?? {};
        const pair = String(attrs.address ?? "");
        const mint = byPair.get(pair);
        const price = Number(attrs.base_token_price_usd);
        if (!mint || !(price > 0)) continue;
        rememberMark(mint, price, pair, at);
        out.set(mint, { price, pair, at, source: "gecko" });
      }
    } catch {
      /* cached marks stay labeled with their real age */
    }
  }
  const unresolved = [...new Set(holds.map((hold) => holdKey(hold.mint)).filter((mint) => isPubkey(mint) && !out.has(mint)))];
  if (unresolved.length > 0) {
    try {
      const best = new Map<string, SlimPair>();
      absorb(await getJson(`${DEX}/tokens/v1/solana/${unresolved.join(",")}`, 8000, 2), best, true, unresolved.length);
      const at = Date.now();
      for (const mint of unresolved) {
        const pair = best.get(mint);
        const price = Number(pair?.priceUsd);
        if (!pair || !(price > 0)) continue;
        rememberMark(mint, price, pair.pairAddress, at);
        out.set(mint, { price, pair: pair.pairAddress, at, source: "dex" });
      }
    } catch {
      /* the pair endpoints already failed; cache is the next print */
    }
  }
  for (const hold of holds) {
    const mint = holdKey(hold.mint);
    if (!isPubkey(mint) || out.has(mint)) continue;
    const cached = markCache.get(mint);
    if (cached) out.set(mint, { ...cached, source: "cache" });
  }
  const missing = holds.map((hold) => holdKey(hold.mint)).filter((mint) => isPubkey(mint) && !out.has(mint));
  if (missing.length > 0) {
    try {
      const prices = geckoPrices(await getJson(`${GECKO_PRICE}/${missing.join(",")}`, 8000, 2));
      const at = Date.now();
      for (const mint of missing) {
        const price = Number(prices[mint]);
        if (!(price > 0)) continue;
        rememberMark(mint, price, "", at);
        out.set(mint, { price, pair: "", at, source: "gecko" });
      }
    } catch {
      /* stored mark remains, labeled last by the desk */
    }
  }
  return out;
}

/** Latest mid for open positions. A DexScreener 429 falls back to the scan cache, then GeckoTerminal. */
export async function quoteMints(mints: string[], maxAgeMs = 20_000): Promise<Map<string, MarkQuote>> {
  const unique = [...new Set(mints.filter(isPubkey))].slice(0, 12);
  const out = new Map<string, MarkQuote>();
  const now = Date.now();
  const stale = unique.filter((mint) => {
    const cached = markCache.get(mint);
    return !cached || now - cached.at > maxAgeMs;
  });
  if (stale.length > 0) {
    try {
      const best = new Map<string, SlimPair>();
      absorb(await getJson(`${DEX}/tokens/v1/solana/${stale.join(",")}`), best, true, stale.length);
      const at = Date.now();
      for (const mint of stale) {
        const pair = best.get(mint);
        const price = Number(pair?.priceUsd);
        if (!pair || !(price > 0)) continue;
        rememberMark(mint, price, pair.pairAddress, at);
        out.set(mint, { price, pair: pair.pairAddress, at, source: "dex" });
      }
    } catch {
      /* shared Render IPs are often rate-limited; cache and Gecko cover the mark */
    }
  }
  for (const mint of unique) {
    if (out.has(mint)) continue;
    const cached = markCache.get(mint);
    if (cached) out.set(mint, { ...cached, source: "cache" });
  }
  if (pairCache) {
    for (const pair of pairCache.pairs) {
      if (!unique.includes(pair.mint) || out.has(pair.mint)) continue;
      const price = Number(pair.priceUsd);
      if (!(price > 0)) continue;
      out.set(pair.mint, { price, pair: pair.pairAddress, at: pairCache.at, source: "cache" });
    }
  }
  const missing = unique.filter((mint) => !out.has(mint));
  if (missing.length > 0) {
    try {
      const prices = geckoPrices(await getJson(`${GECKO_PRICE}/${missing.join(",")}`));
      const at = Date.now();
      for (const mint of missing) {
        const price = Number(prices[mint]);
        if (!(price > 0)) continue;
        rememberMark(mint, price, "", at);
        out.set(mint, { price, pair: "", at, source: "gecko" });
      }
    } catch {
      /* the stored mark remains the last print */
    }
  }
  return out;
}

export async function fetchPrices(mints: string[]): Promise<Map<string, { price: number; pair: string }>> {
  const quotes = await quoteMints(mints, 0);
  const out = new Map<string, { price: number; pair: string }>();
  for (const [mint, quote] of quotes) out.set(mint, { price: quote.price, pair: quote.pair });
  return out;
}

export async function readRegime(previous?: string | null): Promise<{ mode: "on" | "soft" | "hard"; label: "RISK-ON" | "RISK-SOFT" | "RISK-OFF"; h1: number | null }> {
  const keep = previous === "RISK-ON" ? "on" : previous === "RISK-SOFT" ? "soft" : previous === "RISK-OFF" ? "hard" : null;
  const asLabel = (mode: "on" | "soft" | "hard"): "RISK-ON" | "RISK-SOFT" | "RISK-OFF" =>
    mode === "on" ? "RISK-ON" : mode === "soft" ? "RISK-SOFT" : "RISK-OFF";
  try {
    const payload = await getJson(`${DEX}/tokens/v1/solana/${SOL_FOR_PRICE}`);
    const rows = Array.isArray(payload) ? payload : [];
    let bestLiq = -1;
    let h1: number | null = null;
    let h6: number | null = null;
    for (const row of rows) {
      const rec = row as { liquidity?: { usd?: number }; priceChange?: { h1?: number; h6?: number } };
      const liq = Number(rec.liquidity?.usd ?? 0);
      if (!rec.priceChange || liq < bestLiq) continue;
      bestLiq = liq;
      h1 = typeof rec.priceChange.h1 === "number" ? rec.priceChange.h1 : null;
      h6 = typeof rec.priceChange.h6 === "number" ? rec.priceChange.h6 : null;
    }
    if (h1 == null && h6 == null) {
      const mode = keep ?? "soft";
      return { mode, label: asLabel(mode), h1: null };
    }
    let mode: "on" | "soft" | "hard" = "soft";
    if (h1 != null && h1 <= -3) mode = "hard";
    else if ((h1 != null && h1 >= 0.4) || ((h6 ?? -99) >= 1 && (h1 ?? 0) > -0.4)) mode = "on";
    return { mode, label: asLabel(mode), h1 };
  } catch {
    const mode = keep === "hard" ? "hard" : keep ?? "soft";
    return { mode, label: asLabel(mode), h1: null };
  }
}

async function fetchMinuteBars(pair: string): Promise<{ h: number; l: number; c: number }[] | null> {
  if (!isPubkey(pair)) return null;
  try {
    const payload = (await getJson(
      `https://api.geckoterminal.com/api/v2/networks/solana/pools/${pair}/ohlcv/minute?aggregate=5&limit=40&currency=usd`,
      6000,
      1,
    )) as { data?: { attributes?: { ohlcv_list?: number[][] } } };
    return (payload.data?.attributes?.ohlcv_list ?? [])
      .map((row) => ({ h: row[2], l: row[3], c: row[4] }))
      .filter((row) => row.c > 0)
      .reverse();
  } catch {
    return null;
  }
}

export async function fetchAtrPct(pair: string): Promise<number | null> {
  const bars = await fetchMinuteBars(pair);
  if (!bars) return null;
  const { atrPercent } = await import("./strategy");
  return atrPercent(bars);
}

/** ATR and the worst recent 5-minute wick, from one candle request. */
export async function fetchCandleRisk(pair: string): Promise<{ atrPct: number | null; wickPct: number | null }> {
  const bars = await fetchMinuteBars(pair);
  if (!bars) return { atrPct: null, wickPct: null };
  const { atrPercent, recentWickPct } = await import("./strategy");
  return { atrPct: atrPercent(bars), wickPct: recentWickPct(bars, 12) };
}

export async function fetchSolPrice(): Promise<number | null> {
  try {
    const best = new Map<string, SlimPair>();
    absorb(await getJson(`${DEX}/tokens/v1/solana/${SOL_FOR_PRICE}`), best, true, 4);
    const pair = best.get(SOL_FOR_PRICE) ?? [...best.values()].find((row) => Number(row.priceUsd) > 0);
    const price = Number(pair?.priceUsd);
    return Number.isFinite(price) ? price : null;
  } catch {
    return null;
  }
}

const SOL_FOR_PRICE = "So11111111111111111111111111111111111111112";
