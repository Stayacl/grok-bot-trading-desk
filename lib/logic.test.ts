import assert from "node:assert/strict";
import test from "node:test";
import { Keypair } from "@solana/web3.js";
import bs58 from "bs58";
import { feeFromPair, fitEntrySize, planEntry, planExit, roundTripCostPct } from "./costs";
import {
  classifyRisk,
  filterPair,
  isMajorAsset,
  liveSendBlockers,
  gapThroughStop,
  managePosition,
  positionSizeUsd,
  redact,
  sanitizeSettings,
  DEFAULT_SETTINGS,
  type BookPosition,
} from "./logic";

test("la taille risque 2% et stop 8% sur 30$ vaut 7,50$", () => {
  const size = positionSizeUsd(30, 30, { ...DEFAULT_SETTINGS, maxPositionPct: 0.25 });
  assert.equal(size, 7.5);
});

test("sur 10 000 $ la taille est plafonnée à 2% du capital", () => {
  assert.equal(positionSizeUsd(10_000, 10_000, DEFAULT_SETTINGS), 200);
});

test("une taille de 2 500 $ sur un pool de 80 k$ est réduite pour rester sous le slippage", () => {
  const size = fitEntrySize({
    desiredUsd: 2_500,
    mid: 0.001,
    liquidityUsd: 80_000,
    swapFeePct: 0.005,
    platformFeePct: 0,
    networkFeeUsd: 0.02,
    slippageCap: 0.01,
    maxRoundTripPct: 0.03,
  });
  assert.ok(size > 1);
  assert.ok(size < 2_500);
  assert.ok(size <= 80_000 * 0.02);
  const plan = planEntry({
    mid: 0.001,
    notionalUsd: size,
    liquidityUsd: 80_000,
    swapFeePct: 0.005,
    platformFeePct: 0,
    networkFeeUsd: 0.02,
    slippageCap: 0.01,
    maxRoundTripPct: 0.03,
  });
  assert.equal(plan.ok, true);
});

test("le risque et la taille ne dépassent pas les plafonds", () => {
  const next = sanitizeSettings({ riskPct: 0.5, maxPositionPct: 0.9, slippageBps: 5000, liveEnabled: true, walletPrivateKey: "nope" });
  assert.equal(next.riskPct, 0.02);
  assert.equal(next.maxPositionPct, 0.25);
  assert.equal(next.slippageBps, 300);
  assert.equal(next.liveEnabled, true);
  assert.equal("walletPrivateKey" in next, false);
});

test("SOL, stables and LSTs are not memecoin candidates", () => {
  assert.equal(isMajorAsset("not-a-mint", "SOL"), true);
  assert.equal(isMajorAsset("not-a-mint", "jitoSOL"), true);
  assert.equal(isMajorAsset("not-a-mint", "USDC"), true);
  assert.equal(isMajorAsset("not-a-mint", "BONK"), false);
});

test("filtre liquidité et âge", () => {
  const now = Date.now();
  const seconds = filterPair({
    liquidityUsd: 80_000,
    createdAtMs: Math.floor((now - 5 * 3_600_000) / 1000),
    now,
    settings: DEFAULT_SETTINGS,
  });
  assert.equal(seconds.ok, true);
  const young = filterPair({ liquidityUsd: 80_000, createdAtMs: now - 10 * 60_000, now, settings: DEFAULT_SETTINGS });
  assert.equal(young.ok, false);
  const ok = filterPair({ liquidityUsd: 80_000, createdAtMs: now - 5 * 3_600_000, now, settings: DEFAULT_SETTINGS });
  assert.equal(ok.ok, true);
  const poor = filterPair({ liquidityUsd: 1000, createdAtMs: now - 5 * 3_600_000, now, settings: DEFAULT_SETTINGS });
  assert.equal(poor.ok, false);
});

test("RugCheck : seul un jeton propre est VALIDÉ", () => {
  const clean = classifyRisk({
    mintAuthority: null,
    freezeAuthority: null,
    rugged: false,
    scoreNormalised: 8,
    lpLockedPct: 99,
    topHolderPct: 9,
    insiderHolderPct: 0,
    dangerRisks: [],
  });
  assert.equal(clean.verdict, "VALIDÉ");
  const mint = classifyRisk({ ...cleanInput(), mintAuthority: "still-there" });
  assert.equal(mint.verdict, "BLOQUÉ");
  const lp = classifyRisk({ ...cleanInput(), lpLockedPct: 70 });
  assert.equal(lp.verdict, "PRUDENCE");
});

test("the entry spread is above a stop measured from the fill", () => {
  const pos = book(1.009);
  pos.entryMid = 1;
  pos.mark = 1;
  pos.peak = 1;
  pos.stopPrice = 1.009 * (1 - 0.06);
  pos.initialStop = pos.stopPrice;
  pos.swapFeePct = 0.005;
  pos.costLeft = 100;
  pos.initialTokens = 100 / 1.009;
  pos.tokenAmount = pos.initialTokens;
  const held = managePosition(pos, 1, pos.openedAtMs + 60_000, DEFAULT_SETTINGS);
  assert.equal(held.kind, "hold");
  assert.equal(gapThroughStop(0.94, 0.9), (0.94 - 0.9) / 0.94);
  assert.equal(gapThroughStop(0.94, 0.95), null);
});

test("un trade sous l'entrée mais au-dessus du stop n'est pas fermé par l'horloge", () => {
  const pos = book(1);
  const held = managePosition(pos, 0.95, pos.openedAtMs + 3 * 3_600_000, DEFAULT_SETTINGS);
  assert.equal(held.kind, "hold");
});

test("stop-loss puis take-profit", () => {
  const pos = book(1);
  const stopped = managePosition(pos, 0.9, pos.openedAtMs + 60_000, DEFAULT_SETTINGS);
  assert.equal(stopped.kind, "sell");
  if (stopped.kind === "sell") assert.equal(stopped.reason, "stop-loss");
  const winner = managePosition(pos, 1.13, pos.openedAtMs + 60_000, DEFAULT_SETTINGS);
  assert.equal(winner.kind, "sell");
  if (winner.kind === "sell") assert.match(winner.reason, /take-profit/);
});

test("le réel est bloqué sans secret, sans approbation et hors plafond", () => {
  const blocked = liveSendBlockers({
    liveEnabled: false,
    killed: false,
    walletPresent: false,
    rpcPresent: false,
    approved: false,
    autoApprove: false,
    deployedUsd: 0,
    sizeUsd: 7.5,
    capitalCapUsd: 30,
    slippageBps: 100,
    verdict: "VALIDÉ",
  });
  assert.ok(blocked.includes("mode réel désactivé"));
  assert.ok(blocked.includes("approbation manuelle requise"));
  const capped = liveSendBlockers({
    liveEnabled: true,
    killed: false,
    walletPresent: true,
    rpcPresent: true,
    approved: true,
    autoApprove: false,
    deployedUsd: 28,
    sizeUsd: 7.5,
    capitalCapUsd: 30,
    slippageBps: 100,
    verdict: "VALIDÉ",
  });
  assert.ok(capped.includes("plafond de capital atteint"));
});

test("une clé dans un message est retirée", () => {
  const secret = bs58.encode(Keypair.generate().secretKey);
  process.env.WALLET_PRIVATE_KEY = secret;
  const out = redact(`échec ${secret} fin`);
  assert.equal(out.includes(secret), false);
  delete process.env.WALLET_PRIVATE_KEY;
});

test("l'achat se remplit plus cher que le mid, la vente moins cher", () => {
  const buy = planEntry({
    mid: 0.001,
    notionalUsd: 7.5,
    liquidityUsd: 80_000,
    swapFeePct: 0.005,
    platformFeePct: 0,
    networkFeeUsd: 0.02,
    slippageCap: 0.01,
    maxRoundTripPct: 0.03,
  });
  assert.equal(buy.ok, true);
  if (!buy.ok) return;
  assert.ok(buy.fill > 0.001);
  assert.ok(buy.tokens < 7.5 / 0.001);
  assert.ok(buy.fees.feeUsd > 0.02);
  const sell = planExit({
    mid: 0.001,
    tokens: buy.tokens,
    cost: buy.cost,
    liquidityUsd: 80_000,
    swapFeePct: 0.005,
    platformFeePct: 0,
    networkFeeUsd: 0.02,
  });
  assert.ok(sell.fill < 0.001);
  assert.ok(sell.pnl < 0);
});

test("un take-profit de 12% ne part pas tant que les frais aller-retour ne sont pas couverts", () => {
  const costly = book(1);
  costly.swapFeePct = 0.01;
  costly.liquidityUsd = 200_000;
  costly.networkFeeUsd = 0;
  const early = managePosition(costly, 1.12, costly.openedAtMs + 60_000, DEFAULT_SETTINGS);
  assert.equal(early.kind, "hold");
  const later = managePosition(costly, 1.4, costly.openedAtMs + 60_000, DEFAULT_SETTINGS);
  assert.equal(later.kind, "sell");
  if (later.kind === "sell") assert.match(later.reason, /take-profit/);
});

test("un aller-retour trop cher ou un impact au-dessus du slippage est refusé", () => {
  const refused = planEntry({
    mid: 1,
    notionalUsd: 500,
    liquidityUsd: 1_000,
    swapFeePct: 0.005,
    platformFeePct: 0,
    networkFeeUsd: 0.02,
    slippageCap: 0.01,
    maxRoundTripPct: 0.03,
  });
  assert.equal(refused.ok, false);
  const wide = planEntry({
    mid: 1,
    notionalUsd: 500,
    liquidityUsd: 1_000,
    swapFeePct: 0.005,
    platformFeePct: 0,
    networkFeeUsd: 0.02,
    slippageCap: 0.5,
    maxRoundTripPct: 0.03,
  });
  assert.equal(wide.ok, false);
  if (!wide.ok) assert.match(wide.reason, /aller-retour/);
  const rt = roundTripCostPct({ impactPct: 0.02, swapFeePct: 0.005, platformFeePct: 0, networkFeeUsd: 0.1, notionalUsd: 10 });
  assert.ok(rt > 0.03);
  assert.equal(feeFromPair({ labels: ["DLMM", "0.25%"] }), 0.0025);
});

function cleanInput() {
  return {
    mintAuthority: null,
    freezeAuthority: null,
    rugged: false,
    scoreNormalised: 8,
    lpLockedPct: 99,
    topHolderPct: 9,
    insiderHolderPct: 0,
    dangerRisks: [] as string[],
  };
}

function book(entry: number): BookPosition {
  return {
    entry,
    entryMid: entry,
    mark: entry,
    peak: entry,
    initialTokens: 1000,
    tokenAmount: 1000,
    costLeft: entry * 1000,
    stopPrice: entry * 0.92,
    tpDone: 0,
    openedAtMs: Date.now(),
    realized: 0,
    liquidityUsd: 10_000_000,
    swapFeePct: 0,
    platformFeePct: 0,
    networkFeeUsd: 0,
    feesUsd: 0,
  };
}
