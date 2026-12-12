"use client";

import { useEffect, useState } from "react";
import CandleChart from "./CandleChart";
import SettingsPanel from "./SettingsPanel";
import Wheel from "./Wheel";

type Settings = {
  scanIntervalSec: number;
  minLiquidityUsd: number;
  minAgeHours: number;
  maxAgeDays: number;
  riskPct: number;
  maxPositionPct: number;
  stopLossPct: number;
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
  startingEquityUsd: number;
  killed: boolean;
  defaultSwapFeePct: number;
  baseFeeLamports: number;
  priorityFeeLamports: number;
  platformFeePct: number;
  maxRoundTripPct: number;
};

type DeskData = {
  ok: boolean;
  error: string | null;
  killed: boolean;
  mode: "paper" | "live";
  liveReady: { wallet: boolean; rpc: boolean };
  wallet: { address: string | null; sol: number | null; usdc: number | null };
  equity: number;
  cash: number;
  startEquity: number;
  realizedPnl: number;
  unrealizedPnl: number;
  totalPnl: number;
  openExposure: number;
  pnlPct: number;
  equityCurve: { t: number; equity: number }[];
  tradeCount: number;
  wins: number;
  losses: number;
  winRate: number;
  bestTrade: number;
  totalFees: number;
  stats: { scanned: number; eligible: number; validated: number; blocked: number; sentiment: number; fresh: number };
  wheel: { symbol: string; verdict: string; changeH1: number }[];
  signal: { symbol: string; mint: string; price: number; changeH1: number; reason: string; ageSec: number | null } | null;
  positions: OpenPosition[];
  position: OpenPosition | null;
  logs: { at: string; action: string; symbol: string | null; message: string; size: number | null; pnl: number | null }[];
  pending: { id: string; side: string; symbol: string; size: number; price: number; reason: string; ageSec: number }[];
  settings: Settings;
  scanning: boolean;
  lastError: string | null;
  viewer?: string;
};

type OpenPosition = {
  id: string;
  mode: string;
  symbol: string;
  mint: string;
  pair: string | null;
  entry: number;
  mark: number;
  size: number;
  value: number;
  pnl: number;
  pnlPct: number;
  fees: number;
  breakeven: number;
  fill: number;
  openedAt: string;
  heldSec: number;
  stop: number;
  takeProfits: number[];
  priceAgeSec: number | null;
  priceSource: string;
  stale: boolean;
};

function usd(value: number, digits = 2): string {
  const sign = value < 0 ? "-" : "";
  return `${sign}$${Math.abs(value).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

function ago(sec: number | null): string {
  if (sec == null || sec < 0) return "à l'instant";
  if (sec < 60) return `il y a ${Math.round(sec)} s`;
  if (sec < 3600) return `il y a ${Math.round(sec / 60)} min`;
  return `il y a ${Math.round(sec / 3600)} h`;
}

function held(sec: number): string {
  const m = Math.max(0, Math.round(sec / 60));
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

function priceAge(sec: number | null): string {
  if (sec == null) return "—";
  if (sec < 90) return `${Math.round(sec)}s`;
  if (sec < 3600) return `${Math.round(sec / 60)}m`;
  return `${Math.round(sec / 3600)}h`;
}

function Spark({ points }: { points: { t: number; equity: number }[] }) {
  if (points.length < 2) return null;
  const w = 220;
  const h = 46;
  const ys = points.map((point) => point.equity);
  const min = Math.min(...ys);
  const max = Math.max(...ys);
  const span = max - min || 1;
  const d = points
    .map((point, index) => {
      const x = (index / (points.length - 1)) * w;
      const y = h - ((point.equity - min) / span) * (h - 4) - 2;
      return `${index === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  const up = ys[ys.length - 1] >= ys[0];
  return (
    <svg className="spark" viewBox={`0 0 ${w} ${h}`} aria-hidden>
      <path d={d} fill="none" stroke={up ? "var(--green)" : "var(--red)"} strokeWidth="2" />
    </svg>
  );
}

function clock(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export default function Desk() {
  const [desk, setDesk] = useState<DeskData | null>(null);
  const [open, setOpen] = useState(false);
  const [fault, setFault] = useState<string | null>(null);

  const refresh = async () => {
    const res = await fetch("/api/desk", { cache: "no-store" });
    if (res.status === 401) {
      setFault("Connexion Cursor requise");
      return;
    }
    if (!res.ok) {
      setFault("Desk indisponible");
      return;
    }
    setFault(null);
    setDesk((await res.json()) as DeskData);
  };

  useEffect(() => {
    let stop = false;
    const tick = async () => {
      try {
        if (!stop) await refresh();
      } catch {
        if (!stop) setFault("Réseau interrompu");
      }
    };
    void tick();
    const id = setInterval(() => void tick(), 12_000);
    return () => { stop = true; clearInterval(id); };
  }, []);

  const kill = async () => {
    await fetch("/api/kill", { method: "POST" });
    await refresh();
  };

  const decide = async (id: string, decision: "approve" | "reject") => {
    await fetch("/api/orders", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, decision }) });
    await refresh();
  };

  const data = desk;
  const pnlClass = (data?.pnlPct ?? 0) >= 0 ? "up" : "down";
  const focus = data?.position ?? null;
  const chartMint = focus?.mint ?? data?.signal?.mint ?? null;
  const chartPair = focus?.pair ?? null;
  const chartSymbol = focus?.symbol ?? data?.signal?.symbol ?? "—";
  const sells = data?.logs.filter((row) => row.action === "SELL").length ?? 0;

  return (
    <main className="app">
      <header className="topbar">
        <div className="brand">
          <svg className="logo" viewBox="0 0 64 64" aria-hidden>
            <circle cx="32" cy="32" r="30" fill="#f4f7ff" />
            <ellipse cx="23" cy="32" rx="7" ry="10" fill="#07090f" />
            <ellipse cx="43" cy="32" rx="7" ry="10" fill="#07090f" />
          </svg>
          <div>
            <h1><span>Grok Bot</span> <em>Trading Desk</em></h1>
            <p className="sub">SOLANA · MEMECOINS · SPOT · {data?.mode === "live" ? "RÉEL" : "PAPIER"}</p>
          </div>
        </div>
        <div className="equity-wrap">
          <div className="equity">{usd(data?.equity ?? 10_000)}</div>
          <Spark points={data?.equityCurve ?? []} />
          <div className="kpis">
            <div><span>REALIZED</span><b className={(data?.realizedPnl ?? 0) >= 0 ? "up" : "down"}>{usd(data?.realizedPnl ?? 0)}</b></div>
            <div><span>UNREALIZED</span><b className={(data?.unrealizedPnl ?? 0) >= 0 ? "up" : "down"}>{usd(data?.unrealizedPnl ?? 0)}</b></div>
            <div><span>TOTAL PNL</span><b className={(data?.totalPnl ?? 0) >= 0 ? "up" : "down"}>{usd(data?.totalPnl ?? 0)}</b></div>
            <div><span>EQUITY</span><b>{usd(data?.equity ?? 10_000)}</b></div>
          </div>
          <div className={`equity-meta ${pnlClass}`}>
            {(data?.pnlPct ?? 0) >= 0 ? "+" : ""}
            {(data?.pnlPct ?? 0).toFixed(1)}% depuis {usd(data?.startEquity ?? 10_000, 0)} · cash {usd(data?.cash ?? 0)} · exposition {usd(data?.openExposure ?? 0)} · {data?.tradeCount ?? 0} trades
          </div>
          <div className="actions">
            <button className="ghost" onClick={() => setOpen(true)}>RÉGLAGES</button>
            <button className="danger" onClick={() => void kill()}>ARRÊT D'URGENCE</button>
          </div>
        </div>
      </header>

      {data?.killed && <div className="banner">Bot arrêté. Aucune position n'a été fermée. Réarmer dans les réglages.</div>}
      {fault && <div className="banner">{fault}</div>}
      {data?.error && <div className="banner warn">{data.error}</div>}
      {data?.mode === "live" && (!data.liveReady.wallet || !data.liveReady.rpc) && (
        <div className="banner warn">Mode réel armé, mais un secret manque. Aucun ordre ne part.</div>
      )}

      <section className="stage">
        <div className="hero">
          <div className="stats">
            <div className="stat cyan"><b>{data?.stats.scanned ?? 0}</b><span>PAIRES SCANNÉES</span></div>
            <div className="stat"><b>{data?.stats.eligible ?? 0}</b><span>ÉLIGIBLES</span></div>
            <div className="stat green"><b>{data?.stats.validated ?? 0}</b><span>VALIDÉES</span></div>
            <div className="stat red"><b>{data?.stats.blocked ?? 0}</b><span>BLOQUÉES</span></div>
            <div className="stat yellow"><b>{(data?.stats.sentiment ?? 0).toFixed(2)}</b><span>SENTIMENT</span></div>
          </div>
          <Wheel tokens={data?.wheel ?? []} fresh={data?.stats.fresh ?? 0} buys={data?.tradeCount ?? 0} sells={sells} />
          <div className="side">
            <article className="card">
              <h2>PROCHAIN SIGNAL <i className="spin" /></h2>
              <button className="buy" disabled={!data?.signal} title="Le pipeline achète seul un jeton validé. En réel, l'ordre attend une approbation.">{data?.signal ? "ACHETER" : "ATTENTE"}</button>
              <div className="token">${data?.signal?.symbol ?? "—"}</div>
              <div className="fine">
                {data?.signal
                  ? `${ago(data.signal.ageSec)} · ${data.signal.changeH1 >= 0 ? "+" : ""}${data.signal.changeH1.toFixed(1)}% (1 h)`
                  : data?.scanning ? "scan en cours" : "aucun jeton validé"}
              </div>
              {data?.signal && <div className="fine">{data.signal.reason}</div>}
            </article>
            {(data?.pending ?? []).map((order) => (
              <article className="card pending" key={order.id}>
                <h2>ORDRE RÉEL {order.side === "BUY" ? "ACHAT" : "VENTE"}</h2>
                <div className="token">${order.symbol}</div>
                <div className="fine">{usd(order.size)} · {order.reason} · {ago(order.ageSec)}</div>
                <div className="row-btns">
                  <button className="ok" onClick={() => void decide(order.id, "approve")}>APPROUVER</button>
                  <button className="no" onClick={() => void decide(order.id, "reject")}>REFUSER</button>
                </div>
              </article>
            ))}
            <article className="card">
              <h2>POSITION <span>{focus ? (focus.mode === "live" ? "RÉEL" : "PAPIER") : ""}</span></h2>
              <div className="token">${focus?.symbol ?? "—"}</div>
              {focus ? (
                <div className="pos-grid">
                  <div><span>ENTRÉE</span><b>{focus.entry.toPrecision(4)}</b></div>
                  <div><span>TAILLE</span><b>{usd(focus.size)}</b></div>
                  <div><span>PNL</span><b className={focus.pnl >= 0 ? "up" : "down"}>{usd(focus.pnl)}</b></div>
                  <div><span>TAUX DE GAIN</span><b>{Math.round((data?.winRate ?? 0) * 100)}%</b></div>
                  <div><span>MEILLEUR TRADE</span><b className="up">{usd(data?.bestTrade ?? 0)}</b></div>
                  <div><span>CROISSANCE</span><b className={pnlClass}>{(data?.pnlPct ?? 0).toFixed(1)}%</b></div>
                  <div><span>FRAIS</span><b>{usd(focus.fees)}</b></div>
                  <div><span>BREAKEVEN</span><b>{focus.breakeven.toPrecision(4)}</b></div>
                </div>
              ) : (
                <div className="fine">aucune position ouverte</div>
              )}
              {data?.wallet.address && (
                <div className="fine" style={{ marginTop: 8 }}>
                  {data.wallet.address.slice(0, 4)}…{data.wallet.address.slice(-4)} · {data.wallet.sol?.toFixed(3) ?? "—"} SOL · {data.wallet.usdc?.toFixed(2) ?? "—"} USDC
                </div>
              )}
            </article>
          </div>
        </div>
        <section className="book">
          <div className="chart-head"><b>OPEN POSITIONS</b><span>{data?.positions.length ?? 0} open · marks net of exit fees</span></div>
          {(data?.positions.length ?? 0) === 0 ? (
            <div className="fine">aucune position ouverte</div>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Symbol</th><th>Entry</th><th>Mark</th><th>Size</th><th>Value</th><th>uPnL</th><th>%</th><th>Fees</th><th>Held</th><th>Price</th>
                  </tr>
                </thead>
                <tbody>
                  {(data?.positions ?? []).map((row) => (
                    <tr key={row.id}>
                      <td className="sym">${row.symbol}</td>
                      <td>{row.entry.toPrecision(4)}</td>
                      <td>{row.mark.toPrecision(4)}</td>
                      <td>{usd(row.size)}</td>
                      <td>{usd(row.value)}</td>
                      <td className={row.pnl >= 0 ? "up" : "down"}>{usd(row.pnl)}</td>
                      <td className={row.pnlPct >= 0 ? "up" : "down"}>{row.pnlPct >= 0 ? "+" : ""}{row.pnlPct.toFixed(1)}%</td>
                      <td>{usd(row.fees)}</td>
                      <td>{held(row.heldSec)}</td>
                      <td className={row.stale ? "stale" : "fine"}>{row.priceSource} · {priceAge(row.priceAgeSec)}{row.stale ? " · STALE" : ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
        <div className="lower">
          <section className="chart-card">
            <div className="chart-head">
              <b>${chartSymbol}/USD · 1m · SPOT</b>
              <span>{focus ? `dernier ${focus.mark.toPrecision(4)}` : "prix live"}</span>
            </div>
            <CandleChart mint={chartMint} pair={chartPair} symbol={chartSymbol} />
          </section>
          <section className="term">
            <div className="term-head"><b>$ tail -f wheel.log</b><span>{data?.viewer ?? ""}</span></div>
            <div className="log">
              {(data?.logs ?? []).map((row, index) => (
                <div className="log-row" key={`${row.at}-${index}`}>
                  <span className="t">{clock(row.at)}</span>
                  <span className={`tag-${row.action}`}>{row.action}</span>
                  <span>{row.symbol ? `$${row.symbol}` : ""}</span>
                  <span>{row.message}</span>
                  <span className={row.pnl == null ? "" : row.pnl >= 0 ? "up" : "down"}>
                    {row.pnl != null ? usd(row.pnl) : row.size != null ? usd(row.size) : ""}
                  </span>
                </div>
              ))}
            </div>
          </section>
        </div>
      </section>
      {open && data && (
        <SettingsPanel
          settings={data.settings}
          killed={data.killed}
          liveReady={data.liveReady}
          onClose={() => setOpen(false)}
          onSaved={() => void refresh()}
        />
      )}
    </main>
  );
}
