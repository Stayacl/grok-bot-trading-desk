import { createRequire } from "node:module";
import { feePctFromRoute, roundTripCostPct } from "./costs";

const require = createRequire(import.meta.url);
import { USDC_MINT, SOL_MINT, isPubkey, liveSendBlockers, redact, type LiveGateInput } from "./logic";
import { loadKeypair, rpcUrl } from "./wallet";
import { fetchSolPrice } from "./scanner";

const QUOTE = "https://lite-api.jup.ag/swap/v1/quote";
const SWAP = "https://lite-api.jup.ag/swap/v1/swap";

export type LiveOrder = {
  side: "BUY" | "SELL";
  mint: string;
  sizeUsd: number;
  tokenAmount: number | null;
  decimals: number | null;
  slippageBps: number;
  swapFeePct: number;
  platformFeePct: number;
  networkFeeUsd: number;
  maxRoundTripPct: number;
  priorityLamports: number;
  baseLamports: number;
  mid: number;
};

export type QuoteView = {
  impactPct: number;
  swapFeePct: number | null;
  outAmount: string;
  outputMint: string;
  inAmount: string;
  inputMint: string;
};

export type SwapResult = {
  signature: string;
  impactPct: number;
  swapFeePct: number;
  outAmountRaw: number;
  outputMint: string;
  networkFeeUsd: number;
};

export function gateFor(input: Omit<LiveGateInput, "walletPresent" | "rpcPresent">): string[] {
  const loaded = loadKeypair();
  return liveSendBlockers({
    ...input,
    walletPresent: loaded.ok,
    rpcPresent: rpcUrl() != null,
  });
}

export async function previewBuyQuote(mint: string, sizeUsd: number): Promise<{ impactPct: number; swapFeePct: number | null } | null> {
  if (!isPubkey(mint) || !(sizeUsd > 0)) return null;
  try {
    const quote = await fetchQuote({
      inputMint: USDC_MINT,
      outputMint: mint,
      amount: Math.floor(sizeUsd * 1_000_000),
      slippageBps: 100,
    });
    return { impactPct: quote.impactPct, swapFeePct: quote.swapFeePct };
  } catch {
    return null;
  }
}

async function fetchQuote(input: { inputMint: string; outputMint: string; amount: number; slippageBps: number }): Promise<QuoteView & { raw: Record<string, unknown> }> {
  const quoteUrl = new URL(QUOTE);
  quoteUrl.searchParams.set("inputMint", input.inputMint);
  quoteUrl.searchParams.set("outputMint", input.outputMint);
  quoteUrl.searchParams.set("amount", String(input.amount));
  quoteUrl.searchParams.set("slippageBps", String(input.slippageBps));
  quoteUrl.searchParams.set("restrictIntermediateTokens", "true");
  const raw = await jup(quoteUrl.toString());
  const impact = Number(raw.priceImpactPct);
  if (!Number.isFinite(impact) || impact < 0) throw new Error("cotation Jupiter illisible");
  return {
    raw,
    impactPct: impact,
    swapFeePct: feePctFromRoute(raw as { inAmount?: unknown; swapUsdValue?: unknown; routePlan?: { swapInfo?: { feeAmount?: string; feeMint?: string } }[] }, input.inputMint),
    outAmount: String(raw.outAmount ?? ""),
    outputMint: String(raw.outputMint ?? input.outputMint),
    inAmount: String(raw.inAmount ?? input.amount),
    inputMint: input.inputMint,
  };
}

async function jup(url: string, init?: RequestInit): Promise<Record<string, unknown>> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12_000);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal, headers: { accept: "application/json", "content-type": "application/json" } });
    const body = (await res.json()) as Record<string, unknown>;
    if (!res.ok) throw new Error(typeof body.error === "string" ? body.error : `jupiter ${res.status}`);
    return body;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Sends one approved swap. Refuses when impact or round-trip cost is too high.
 * Never returns key material — only the signature and quote economics.
 */
export async function sendSwap(order: LiveOrder, gate: Omit<LiveGateInput, "walletPresent" | "rpcPresent">, balances: { sol: number | null; usdc: number | null }): Promise<SwapResult> {
  const blockers = gateFor(gate);
  if (blockers.length > 0) throw new Error(blockers[0]);
  const loaded = loadKeypair();
  const endpoint = rpcUrl();
  if (!loaded.ok || !endpoint) throw new Error("secrets absents");
  if (order.side === "SELL" && (!(order.tokenAmount && order.tokenAmount > 0) || order.decimals == null)) {
    throw new Error("montant de vente incomplet");
  }

  let inputMint = USDC_MINT;
  let outputMint = order.mint;
  let amount = 0;
  if (order.side === "BUY") {
    const usdc = balances.usdc ?? 0;
    const sol = balances.sol ?? 0;
    if (usdc + 1e-6 >= order.sizeUsd) {
      inputMint = USDC_MINT;
      amount = Math.floor(order.sizeUsd * 1_000_000);
    } else {
      const solPrice = await fetchSolPrice();
      if (!solPrice || !(solPrice > 0)) throw new Error("prix SOL indisponible");
      const solToSpend = order.sizeUsd / solPrice;
      const feeSol = (order.baseLamports + order.priorityLamports) / 1_000_000_000;
      if (sol - solToSpend < 0.02 + feeSol) throw new Error("SOL insuffisant pour les frais");
      inputMint = SOL_MINT;
      amount = Math.floor(solToSpend * 1_000_000_000);
    }
    outputMint = order.mint;
  } else {
    inputMint = order.mint;
    outputMint = USDC_MINT;
    amount = Math.floor((order.tokenAmount ?? 0) * 10 ** (order.decimals ?? 0));
  }
  if (!(amount > 0)) throw new Error("montant nul");

  const quote = await fetchQuote({ inputMint, outputMint, amount, slippageBps: order.slippageBps });
  if (quote.impactPct > order.slippageBps / 10_000) {
    throw new Error("impact de prix au-dessus du slippage");
  }
  const swapFeePct = quote.swapFeePct ?? order.swapFeePct;
  const roundTrip = roundTripCostPct({
    impactPct: quote.impactPct,
    swapFeePct,
    platformFeePct: order.platformFeePct,
    networkFeeUsd: order.networkFeeUsd,
    notionalUsd: order.sizeUsd,
  });
  if (roundTrip > order.maxRoundTripPct) {
    throw new Error(`coût aller-retour ${(roundTrip * 100).toFixed(2)}% > ${(order.maxRoundTripPct * 100).toFixed(2)}%`);
  }
  const swap = await jup(SWAP, {
    method: "POST",
    body: JSON.stringify({
      quoteResponse: quote.raw,
      userPublicKey: loaded.keypair.publicKey.toBase58(),
      dynamicComputeUnitLimit: true,
      wrapAndUnwrapSol: true,
      prioritizationFeeLamports: order.priorityLamports,
    }),
  });
  const raw = swap.swapTransaction;
  if (typeof raw !== "string" || raw.length < 20) throw new Error("transaction absente");
  const { Connection, VersionedTransaction } = require("@solana/web3.js") as typeof import("@solana/web3.js");
  const tx = VersionedTransaction.deserialize(Buffer.from(raw, "base64"));
  tx.sign([loaded.keypair]);
  const connection = new Connection(endpoint, "confirmed");
  const blockhash = await connection.getLatestBlockhash("confirmed");
  const signature = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: false, maxRetries: 2 });
  await connection.confirmTransaction({ signature, ...blockhash }, "confirmed");
  return {
    signature,
    impactPct: quote.impactPct,
    swapFeePct,
    outAmountRaw: Number(quote.outAmount) || 0,
    outputMint: quote.outputMint,
    networkFeeUsd: order.networkFeeUsd,
  };
}

export function publicError(error: unknown): string {
  return redact(error instanceof Error ? error.message : "échec de l'envoi");
}
