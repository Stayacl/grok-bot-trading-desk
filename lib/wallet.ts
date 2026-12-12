import { createRequire } from "node:module";
import type { Keypair } from "@solana/web3.js";
import bs58 from "bs58";
import { USDC_MINT, redact } from "./logic";

const require = createRequire(import.meta.url);
type Solana = typeof import("@solana/web3.js");
let solanaLib: Solana | null = null;

function solana(): Solana {
  if (!solanaLib) solanaLib = require("@solana/web3.js") as Solana;
  return solanaLib;
}

export type WalletSecrets = {
  walletPresent: boolean;
  rpcPresent: boolean;
};

export function secretFlags(): WalletSecrets {
  return {
    walletPresent: Boolean(process.env.WALLET_PRIVATE_KEY?.trim()),
    rpcPresent: Boolean(process.env.SOLANA_RPC_URL?.trim()),
  };
}

/** Loads the keypair from the server secret. The secret never leaves this function's scope. */
export function loadKeypair(): { ok: true; keypair: Keypair } | { ok: false; reason: "absent" | "illisible" } {
  const raw = process.env.WALLET_PRIVATE_KEY;
  if (!raw?.trim()) return { ok: false, reason: "absent" };
  try {
    const bytes = bs58.decode(raw.trim());
    if (bytes.length !== 64) return { ok: false, reason: "illisible" };
    return { ok: true, keypair: solana().Keypair.fromSecretKey(bytes) };
  } catch {
    return { ok: false, reason: "illisible" };
  }
}

export function rpcUrl(): string | null {
  const url = process.env.SOLANA_RPC_URL?.trim();
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return url;
  } catch {
    return null;
  }
}

export type WalletView = {
  configured: boolean;
  rpcConfigured: boolean;
  address: string | null;
  sol: number | null;
  usdc: number | null;
  error: string | null;
};

export async function readWalletView(): Promise<WalletView> {
  const flags = secretFlags();
  const loaded = loadKeypair();
  if (!loaded.ok) {
    return {
      configured: flags.walletPresent,
      rpcConfigured: flags.rpcPresent,
      address: null,
      sol: null,
      usdc: null,
      error: loaded.reason === "illisible" ? "clé illisible" : null,
    };
  }
  const address = loaded.keypair.publicKey.toBase58();
  const endpoint = rpcUrl();
  if (!endpoint) {
    return { configured: true, rpcConfigured: false, address, sol: null, usdc: null, error: null };
  }
  try {
    const { Connection, PublicKey } = solana();
    const connection = new Connection(endpoint, "confirmed");
    const solLamports = await connection.getBalance(loaded.keypair.publicKey);
    const usdcAccounts = await connection.getParsedTokenAccountsByOwner(loaded.keypair.publicKey, {
      mint: new PublicKey(USDC_MINT),
    });
    let usdc = 0;
    for (const account of usdcAccounts.value) {
      const amount = account.account.data.parsed?.info?.tokenAmount?.uiAmount;
      if (typeof amount === "number") usdc += amount;
    }
    return {
      configured: true,
      rpcConfigured: true,
      address,
      sol: solLamports / 1_000_000_000,
      usdc,
      error: null,
    };
  } catch (error) {
    return {
      configured: true,
      rpcConfigured: true,
      address,
      sol: null,
      usdc: null,
      error: redact(error instanceof Error ? error.message : "rpc"),
    };
  }
}
