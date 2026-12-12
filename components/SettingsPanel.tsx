"use client";

import { useState } from "react";

type Settings = {
  scanIntervalSec: number;
  minLiquidityUsd: number;
  minAgeHours: number;
  maxAgeDays: number;
  riskPct: number;
  maxPositionPct: number;
  stopLossPct: number;
  buyScoreMin: number;
  takeProfitLadder: number[];
  takeProfitFractions: number[];
  trailingActivatePct: number;
  trailingDistancePct: number;
  timeStopSec: number;
  slippageBps: number;
  liveEnabled: boolean;
  autoApprove: boolean;
  capitalCapUsd: number;
  maxOpenPositions: number;
  defaultSwapFeePct: number;
  baseFeeLamports: number;
  priorityFeeLamports: number;
  platformFeePct: number;
  maxRoundTripPct: number;
  resetBook?: boolean;
};

export default function SettingsPanel({
  settings,
  killed,
  liveReady,
  onClose,
  onSaved,
}: {
  settings: Settings;
  killed: boolean;
  liveReady: { wallet: boolean; rpc: boolean };
  onClose: () => void;
  onSaved: () => void;
}) {
  const [form, setForm] = useState({
    scanIntervalSec: String(settings.scanIntervalSec),
    minLiquidityUsd: String(settings.minLiquidityUsd),
    minAgeHours: String(settings.minAgeHours),
    maxAgeDays: String(settings.maxAgeDays),
    riskPct: String(Math.round(settings.riskPct * 1000) / 10),
    maxPositionPct: String(Math.round(settings.maxPositionPct * 1000) / 10),
    stopLossPct: String(Math.round(settings.stopLossPct * 1000) / 10),
    buyScoreMin: String(settings.buyScoreMin ?? 70),
    takeProfitLadder: settings.takeProfitLadder.map((n) => Math.round(n * 100)).join(", "),
    trailingActivatePct: String(Math.round(settings.trailingActivatePct * 1000) / 10),
    trailingDistancePct: String(Math.round(settings.trailingDistancePct * 1000) / 10),
    timeStopMin: String(Math.round(settings.timeStopSec / 60)),
    slippageBps: String(settings.slippageBps),
    defaultSwapFeePct: String(Math.round(settings.defaultSwapFeePct * 1000) / 10),
    baseFeeLamports: String(settings.baseFeeLamports),
    priorityFeeLamports: String(settings.priorityFeeLamports),
    platformFeePct: String(Math.round(settings.platformFeePct * 1000) / 10),
    maxRoundTripPct: String(Math.round(settings.maxRoundTripPct * 1000) / 10),
    liveEnabled: settings.liveEnabled,
    autoApprove: settings.autoApprove,
    capitalCapUsd: String(settings.capitalCapUsd),
    maxOpenPositions: String(settings.maxOpenPositions),
    resetBook: false,
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const set = (key: string, value: string | boolean) => setForm((prev) => ({ ...prev, [key]: value }));

  const save = async () => {
    setBusy(true);
    setError(null);
    const ladder = form.takeProfitLadder.split(",").map((part) => Number(part.trim()) / 100);
    const body = {
      scanIntervalSec: Number(form.scanIntervalSec),
      minLiquidityUsd: Number(form.minLiquidityUsd),
      minAgeHours: Number(form.minAgeHours),
      maxAgeDays: Number(form.maxAgeDays),
      riskPct: Number(form.riskPct) / 100,
      maxPositionPct: Number(form.maxPositionPct) / 100,
      stopLossPct: Number(form.stopLossPct) / 100,
      buyScoreMin: Number(form.buyScoreMin),
      takeProfitLadder: ladder,
      trailingActivatePct: Number(form.trailingActivatePct) / 100,
      trailingDistancePct: Number(form.trailingDistancePct) / 100,
      timeStopSec: Number(form.timeStopMin) * 60,
      slippageBps: Number(form.slippageBps),
      defaultSwapFeePct: Number(form.defaultSwapFeePct) / 100,
      baseFeeLamports: Number(form.baseFeeLamports),
      priorityFeeLamports: Number(form.priorityFeeLamports),
      platformFeePct: Number(form.platformFeePct) / 100,
      maxRoundTripPct: Number(form.maxRoundTripPct) / 100,
      liveEnabled: form.liveEnabled,
      autoApprove: form.autoApprove,
      capitalCapUsd: Number(form.capitalCapUsd),
      maxOpenPositions: Number(form.maxOpenPositions),
      resetBook: form.resetBook,
    };
    const res = await fetch("/api/settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    setBusy(false);
    if (!res.ok) {
      setError("Réglages refusés");
      return;
    }
    onSaved();
    onClose();
  };

  const rearm = async () => {
    await fetch("/api/rearm", { method: "POST" });
    onSaved();
    onClose();
  };

  return (
    <div className="overlay" onClick={onClose}>
      <aside className="panel" onClick={(event) => event.stopPropagation()}>
        <h2>Réglages</h2>
        <p>Le mode papier reste la base. Le réel exige les secrets, ce bouton, le plafond, et une approbation par ordre.</p>
        <label className="field">Intervalle de scan (secondes)<input value={form.scanIntervalSec} onChange={(e) => set("scanIntervalSec", e.target.value)} /></label>
        <label className="field">Liquidité minimum ($)<input value={form.minLiquidityUsd} onChange={(e) => set("minLiquidityUsd", e.target.value)} /></label>
        <label className="field">Âge minimum (heures)<input value={form.minAgeHours} onChange={(e) => set("minAgeHours", e.target.value)} /></label>
        <label className="field">Âge maximum (jours)<input value={form.maxAgeDays} onChange={(e) => set("maxAgeDays", e.target.value)} /></label>
        <label className="field">Risque max par trade (%)<input value={form.riskPct} onChange={(e) => set("riskPct", e.target.value)} /></label>
        <label className="field">Taille max de position (%)<input value={form.maxPositionPct} onChange={(e) => set("maxPositionPct", e.target.value)} /></label>
        <label className="field">Stop-loss (%)<input value={form.stopLossPct} onChange={(e) => set("stopLossPct", e.target.value)} /></label>
        <label className="field">Score minimum pour acheter<input value={form.buyScoreMin} onChange={(e) => set("buyScoreMin", e.target.value)} /></label>
        <label className="field">Paliers de take-profit (%)<input value={form.takeProfitLadder} onChange={(e) => set("takeProfitLadder", e.target.value)} /></label>
        <label className="field">Trailing : activation (%)<input value={form.trailingActivatePct} onChange={(e) => set("trailingActivatePct", e.target.value)} /></label>
        <label className="field">Trailing : distance (%)<input value={form.trailingDistancePct} onChange={(e) => set("trailingDistancePct", e.target.value)} /></label>
        <label className="field">Time stop (minutes)<input value={form.timeStopMin} onChange={(e) => set("timeStopMin", e.target.value)} /></label>
        <label className="field">Slippage max (bps, plafond 300)<input value={form.slippageBps} onChange={(e) => set("slippageBps", e.target.value)} /></label>
        <label className="field">Frais de pool par défaut (%)<input value={form.defaultSwapFeePct} onChange={(e) => set("defaultSwapFeePct", e.target.value)} /></label>
        <label className="field">Frais réseau de base (lamports)<input value={form.baseFeeLamports} onChange={(e) => set("baseFeeLamports", e.target.value)} /></label>
        <label className="field">Frais de priorité (lamports)<input value={form.priorityFeeLamports} onChange={(e) => set("priorityFeeLamports", e.target.value)} /></label>
        <label className="field">Frais de plateforme (%)<input value={form.platformFeePct} onChange={(e) => set("platformFeePct", e.target.value)} /></label>
        <label className="field">Coût aller-retour max (%)<input value={form.maxRoundTripPct} onChange={(e) => set("maxRoundTripPct", e.target.value)} /></label>
        <label className="field">Plafond de capital réel ($)<input value={form.capitalCapUsd} onChange={(e) => set("capitalCapUsd", e.target.value)} /></label>
        <label className="field">Positions ouvertes max<input value={form.maxOpenPositions} onChange={(e) => set("maxOpenPositions", e.target.value)} /></label>
        <label className="field check"><input type="checkbox" checked={form.resetBook} onChange={(e) => set("resetBook", e.target.checked)} /> Remettre le papier à 10 000 $ (ferme les positions ouvertes)</label>
        <label className="field check"><input type="checkbox" checked={form.liveEnabled} onChange={(e) => set("liveEnabled", e.target.checked)} /> Activer le mode réel</label>
        <label className="field check"><input type="checkbox" checked={form.autoApprove} onChange={(e) => set("autoApprove", e.target.checked)} /> Approuver les ordres réels automatiquement</label>
        <p>Secrets : clé {liveReady.wallet ? "présente" : "absente"} · RPC {liveReady.rpc ? "présent" : "absent"}. L'adresse publique seulement est affichée.</p>
        {error && <p className="down">{error}</p>}
        <button className="buy" disabled={busy} onClick={() => void save()}>{busy ? "..." : "ENREGISTRER"}</button>
        {killed && <button className="ghost" onClick={() => void rearm()}>Réarmer le bot</button>}
      </aside>
    </div>
  );
}
