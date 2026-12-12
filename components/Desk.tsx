"use client";

import { useEffect, useRef, useState } from "react";
import CandleChart from "./CandleChart";
import SettingsPanel from "./SettingsPanel";
import Wheel, { type WheelExit } from "./Wheel";
import type { ComponentProps } from "react";

type Settings = ComponentProps<typeof SettingsPanel>["settings"];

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
  openedAt: string;
  heldSec: number;
  stop: number;
  takeProfits: number[];
  priceAgeSec: number | null;
  priceSource: string;
  stale: boolean;
};

type FeedItem = {
  at: string;
  action: string;
  symbol: string | null;
  message: string;
  pnl: number | null;
  count: number;
};

type DeskData = {
  ok: boolean;
  error: string | null;
  killed: boolean;
  mode: "paper" | "live";
  liveReady: { wallet: boolean; rpc: boolean };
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
  stats: { scanned: number; eligible: number; validated: number; blocked: number; fresh: number };
  wheel: { symbol: string; verdict: string; changeH1: number }[];
  signal: { symbol: string; mint: string; price: number; changeH1: number; reason: string; ageSec: number | null } | null;
  positions: OpenPosition[];
  position: OpenPosition | null;
  feed: FeedItem[];
  closed: { symbol: string; pnl: number; at: string; reason: string }[];
  avgHoldSec: number | null;
  pending: { id: string; side: string; symbol: string; size: number; price: number; reason: string; ageSec: number }[];
  settings: Settings;
  scanning: boolean;
  lastScanAt: string | null;
  lastError: string | null;
  viewer?: string;
};

function money(value: number): string {
  const sign = value < 0 ? "-" : "";
  const abs = Math.abs(value);
  const body = abs >= 10_000 ? `$${(abs / 1000).toFixed(1)}k` : abs >= 1000 ? `$${(abs / 1000).toFixed(2)}k` : `$${abs.toFixed(2)}`;
  return sign + body;
}

function usd(value: number): string {
  const sign = value < 0 ? "-" : "";
  return `${sign}$${Math.abs(value).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function tiny(price: number): string {
  if (!(price > 0)) return "—";
  if (price >= 1) return price.toFixed(2);
  if (price >= 0.01) return price.toPrecision(3);
  const fixed = price.toFixed(12);
  const zeros = fixed.match(/^0\.0+/)?.[0].length ?? 2;
  const count = zeros - 2;
  if (count < 3) return price.toPrecision(3);
  const rest = fixed.slice(zeros).replace(/0+$/, "").slice(0, 3) || "0";
  const sub = "₀₁₂₃₄₅₆₇₈₉";
  const mark = String(count).split("").map((digit) => sub[Number(digit)]).join("");
  return `0.0${mark}${rest}`;
}

function held(sec: number | null): string {
  if (sec == null) return "—";
  const m = Math.max(0, Math.round(sec / 60));
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

function countdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function initials(symbol: string): string {
  const clean = symbol.replace(/[^A-Za-z0-9]/g, "").slice(0, 2).toUpperCase();
  return clean || "•";
}

function hue(symbol: string): number {
  return [...symbol].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 360;
}

function Spark({ points }: { points: { t: number; equity: number }[] }) {
  if (points.length < 2) return <div className="spark empty" />;
  const w = 280;
  const h = 72;
  const ys = points.map((point) => point.equity);
  const min = Math.min(...ys);
  const max = Math.max(...ys);
  const span = max - min || 1;
  const coords = points.map((point, index) => {
    const x = (index / (points.length - 1)) * w;
    const y = h - ((point.equity - min) / span) * (h - 8) - 4;
    return [x, y] as const;
  });
  const d = coords.map(([x, y], index) => `${index === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const up = ys[ys.length - 1] >= ys[0];
  const color = up ? "var(--green)" : "var(--red)";
  const area = `${d} L${w},${h} L0,${h} Z`;
  return (
    <svg className="spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden>
      <path d={area} fill={color} opacity="0.12" />
      <path d={d} fill="none" stroke={color} strokeWidth="2" />
    </svg>
  );
}

export default function Desk() {
  const [desk, setDesk] = useState<DeskData | null>(null);
  const [open, setOpen] = useState(false);
  const [fault, setFault] = useState<string | null>(null);
  const [fetchedAt, setFetchedAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [flash, setFlash] = useState<"up" | "down" | null>(null);
  const [hotIds, setHotIds] = useState<string[]>([]);
  const [arrivals, setArrivals] = useState<string[]>([]);
  const [exits, setExits] = useState<WheelExit[]>([]);
  const [stopFlash, setStopFlash] = useState(false);
  const prev = useRef<{ equity: number; ids: string; names: Map<string, string> } | null>(null);
  const seen = useRef<Set<string> | null>(null);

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
    const next = (await res.json()) as DeskData;
    setDesk(next);
    setFetchedAt(Date.now());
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
    const id = setInterval(() => void tick(), 5_000);
    const clock = setInterval(() => setNow(Date.now()), 1_000);
    return () => {
      stop = true;
      clearInterval(id);
      clearInterval(clock);
    };
  }, []);

  useEffect(() => {
    if (!desk) return;
    const ids = desk.positions.map((row) => row.id).join(",");
    const idSet = new Set(desk.positions.map((row) => row.id));
    const names = new Map(desk.positions.map((row) => [row.id, row.symbol]));
    const previous = prev.current;
    const known = seen.current;
    prev.current = { equity: desk.equity, ids, names };
    seen.current = idSet;
    if (!previous || !known) return;
    if (previous.equity === desk.equity && previous.ids === ids) return;
    const arrived = [...idSet].filter((id) => !known.has(id));
    const gone = [...known].filter((id) => !idSet.has(id));
    const top = desk.feed[0];
    const stop = !!top && /stop/i.test(`${top.action} ${top.message}`);
    const burst = gone.map((id) => {
      const symbol = previous.names.get(id) ?? "EXIT";
      const sell = desk.feed.find((item) => item.action === "SELL" && item.symbol === symbol && item.pnl != null);
      return { id, symbol, pnl: sell?.pnl ?? 0 };
    });
    setFlash(desk.equity >= previous.equity ? "up" : "down");
    setHotIds(arrived.concat(gone));
    setArrivals(arrived);
    setExits(burst);
    setStopFlash(stop);
    const timer = setTimeout(() => {
      setFlash(null);
      setHotIds([]);
      setArrivals([]);
      setExits([]);
      setStopFlash(false);
    }, 1400);
    return () => clearTimeout(timer);
  }, [desk]);

  const kill = async () => {
    await fetch("/api/kill", { method: "POST" });
    await refresh();
  };

  const decide = async (id: string, decision: "approve" | "reject") => {
    await fetch("/api/orders", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, decision }) });
    await refresh();
  };

  const data = desk;
  const up = (data?.totalPnl ?? 0) >= 0;
  const updatedSec = fetchedAt == null ? null : Math.max(0, Math.round((now - fetchedAt) / 1000));
  const lastScan = data?.lastScanAt ? new Date(data.lastScanAt).getTime() : 0;
  const nextMs = data ? Math.max(0, data.settings.scanIntervalSec * 1000 - (now - lastScan)) : 0;
  const focus = data?.position ?? null;
  const stage = wheelStage(data?.scanning ?? false, data?.feed?.[0]);

  return (
    <main className={`terminal ${flash ? `flash-${flash}` : ""}`}>
      <header className="topbar">
        <div className="brand">
          <svg className="logo" viewBox="0 0 64 64" aria-hidden>
            <circle cx="32" cy="32" r="30" fill="#f4f7ff" />
            <ellipse cx="23" cy="32" rx="7" ry="10" fill="#07090f" />
            <ellipse cx="43" cy="32" rx="7" ry="10" fill="#07090f" />
          </svg>
          <div className="brand-copy">
            <h1><span>Grok Bot</span> <em>Trading Desk</em></h1>
            <p className="sub">SOLANA · MEMECOINS · SPOT</p>
          </div>
        </div>
        <div className="status-row">
          <span className={`pill ${data?.killed ? "down" : "up"}`}>{data?.killed ? "HALT" : "LIVE"} · {data?.mode === "live" ? "RÉEL" : "PAPER"}</span>
          <span className="pulse-dot" aria-hidden />
          <span className="meta">next scan {countdown(nextMs)}</span>
          <span className="meta">updated {updatedSec == null ? "—" : `${updatedSec}s ago`}</span>
        </div>
        <div className="actions">
          <button className="ghost" onClick={() => setOpen(true)}>RÉGLAGES</button>
          <button className="danger" onClick={() => void kill()}>ARRÊT</button>
        </div>
      </header>

      {data?.killed && <div className="banner">Bot arrêté. Les positions ouvertes restent en place.</div>}
      {fault && <div className="banner">{fault}</div>}
      {data?.error && <div className="banner warn">{data.error}</div>}

      <section className="hero">
        <article className="hero-equity">
          <span className="label">EQUITY</span>
          <div className={`equity ${up ? "up" : "down"}`}>{usd(data?.equity ?? 0)}</div>
          <div className="pnl-row">
            <b className={up ? "up" : "down"}>{up ? "+" : ""}{usd(data?.totalPnl ?? 0)}</b>
            <span className={`badge ${up ? "up" : "down"}`}>{up ? "+" : ""}{(data?.pnlPct ?? 0).toFixed(2)}%</span>
            <span className="meta">vs {money(data?.startEquity ?? 10_000)}</span>
          </div>
          <Spark points={data?.equityCurve ?? []} />
        </article>
        <Wheel
          positions={data?.positions ?? []}
          candidates={data?.wheel ?? []}
          fresh={data?.stats.fresh ?? 0}
          stage={stage}
          scanning={!!data?.scanning || stage === "scanner"}
          arrivals={arrivals}
          exits={exits}
          stopFlash={stopFlash}
        />
        <div className="kpi-grid">
          <article className="kpi"><span>WIN RATE</span><b>{Math.round((data?.winRate ?? 0) * 100)}%</b></article>
          <article className="kpi"><span>TRADES</span><b>{data?.tradeCount ?? 0}</b></article>
          <article className="kpi"><span>OPEN</span><b>{data?.positions.length ?? 0}</b></article>
          <article className="kpi"><span>BEST</span><b className="up">{money(data?.bestTrade ?? 0)}</b></article>
          <article className="kpi"><span>AVG HOLD</span><b>{held(data?.avgHoldSec ?? null)}</b></article>
          <article className="kpi"><span>UNREALIZED</span><b className={(data?.unrealizedPnl ?? 0) >= 0 ? "up" : "down"}>{money(data?.unrealizedPnl ?? 0)}</b></article>
        </div>
      </section>

      <section className="desk-grid">
        <div className="stack">
          <section className="book">
            <div className="section-head"><b>OPEN POSITIONS</b><span>{data?.positions.length ?? 0} · exposure {money(data?.openExposure ?? 0)}</span></div>
            {(data?.positions.length ?? 0) === 0 ? <p className="empty">flat · waiting for a validated name</p> : (
              <>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Token</th><th>Entry</th><th>Mark</th><th>Size</th><th>uPnL</th><th></th><th>Hold</th><th>Price</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(data?.positions ?? []).map((row) => (
                        <tr key={row.id} className={hotIds.includes(row.id) ? "hot" : undefined}>
                          <td><Token symbol={row.symbol} mint={row.mint} /></td>
                          <td className="num">{tiny(row.entry)}</td>
                          <td className="num">{tiny(row.mark)}</td>
                          <td className="num">{money(row.size)}</td>
                          <td className={row.pnl >= 0 ? "up num" : "down num"}>{usd(row.pnl)}</td>
                          <td><Bar pct={row.pnlPct} /></td>
                          <td className="num">{held(row.heldSec)}</td>
                          <td className={row.stale ? "stale" : "fine"}>{row.priceSource} {row.priceAgeSec == null ? "" : `${Math.round(row.priceAgeSec)}s`}{row.stale ? " STALE" : ""}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="pos-cards">
                  {(data?.positions ?? []).map((row) => (
                    <article key={row.id} className={`pos-card ${hotIds.includes(row.id) ? "hot" : ""}`}>
                      <Token symbol={row.symbol} mint={row.mint} />
                      <b className={row.pnl >= 0 ? "up" : "down"}>{usd(row.pnl)}</b>
                      <Bar pct={row.pnlPct} />
                      <p className="fine">{money(row.size)} · {held(row.heldSec)} · {row.stale ? "STALE" : row.priceSource}</p>
                    </article>
                  ))}
                </div>
              </>
            )}
          </section>

          <section className="book">
            <div className="section-head"><b>CLOSED</b><span>realized {money(data?.realizedPnl ?? 0)}</span></div>
            {(data?.closed.length ?? 0) === 0 ? <p className="empty">no exits yet</p> : (
              <ul className="chips">
                {data?.closed.map((row, index) => (
                  <li key={`${row.at}-${index}`} className={row.pnl >= 0 ? "trade-chip up" : "trade-chip down"}>
                    <span className="sym">${row.symbol}</span>
                    <b>{row.pnl >= 0 ? "+" : ""}{usd(row.pnl)}</b>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="chart-card">
            <div className="section-head"><b>${focus?.symbol ?? data?.signal?.symbol ?? "—"}/USD</b><span>{focus ? tiny(focus.mark) : "spot"}</span></div>
            <CandleChart mint={focus?.mint ?? data?.signal?.mint ?? null} pair={focus?.pair ?? null} symbol={focus?.symbol ?? data?.signal?.symbol ?? "—"} />
          </section>
        </div>

        <aside className="rail">
          <section className="term">
            <div className="section-head"><b>ACTIVITY</b><span>{data?.scanning ? "scanning" : "idle"}</span></div>
            <div className="log">
              {(data?.feed ?? []).map((row, index) => (
                <div className={`log-row act-${row.action}`} key={`${row.at}-${index}`}>
                  <span className="act">{icon(row.action)}</span>
                  <span className="msg">{row.symbol ? `$${row.symbol} ` : ""}{row.message}{row.count > 1 ? ` ×${row.count}` : ""}</span>
                  <span className={row.pnl == null ? "num" : row.pnl >= 0 ? "up num" : "down num"}>{row.pnl == null ? "" : usd(row.pnl)}</span>
                </div>
              ))}
            </div>
          </section>
          {(data?.pending ?? []).map((order) => (
            <article className="card pending" key={order.id}>
              <h2>{order.side} ${order.symbol}</h2>
              <p className="fine">{money(order.size)} · {order.reason}</p>
              <div className="row-btns">
                <button className="ok" onClick={() => void decide(order.id, "approve")}>APPROUVER</button>
                <button className="no" onClick={() => void decide(order.id, "reject")}>REFUSER</button>
              </div>
            </article>
          ))}
          <article className="card">
            <h2>SCAN</h2>
            <p className="fine">{data?.stats.validated ?? 0} validées · {data?.stats.blocked ?? 0} bloquées · {data?.stats.eligible ?? 0} éligibles</p>
            {data?.signal && <p className="fine">${data.signal.symbol} · {data.signal.reason}</p>}
          </article>
        </aside>
      </section>

      {open && data && (
        <SettingsPanel settings={data.settings} killed={data.killed} liveReady={data.liveReady} onClose={() => setOpen(false)} onSaved={() => void refresh()} />
      )}
    </main>
  );
}

function Token({ symbol, mint }: { symbol: string; mint: string }) {
  return (
    <span className="token-cell">
      <i style={{ background: `hsl(${hue(symbol)} 70% 42%)` }}>{initials(symbol)}</i>
      <span className="token-copy">
        <b>${symbol}</b>
        <small>{mint.slice(0, 4)}…{mint.slice(-4)}</small>
      </span>
    </span>
  );
}

function Bar({ pct }: { pct: number }) {
  const width = Math.max(8, Math.min(100, Math.abs(pct) * 4));
  return (
    <span className="bar" aria-hidden>
      <i className={pct >= 0 ? "up" : "down"} style={{ width: `${width}%` }} />
    </span>
  );
}

function wheelStage(scanning: boolean, top: FeedItem | undefined): "scanner" | "risk" | "exec" | "idle" {
  if (!top && scanning) return "scanner";
  if (!top) return "idle";
  const text = `${top.action} ${top.message}`;
  if (top.action === "BUY" || top.action === "SELL" || /ordre|exécut/i.test(text)) return "exec";
  if (/bloqu|valid|rug|risque|garde|rejets/i.test(text)) return "risk";
  if (scanning || top.action === "SCAN" || /scan/i.test(text)) return "scanner";
  return "idle";
}

function icon(action: string): string {
  if (action === "BUY") return "BUY";
  if (action === "SELL") return "EXIT";
  if (action === "SCAN") return "SCAN";
  return "SKIP";
}
