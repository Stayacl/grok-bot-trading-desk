"use client";

import { useEffect, useState } from "react";
import CandleChart from "./CandleChart";
import PositionGauge from "./PositionGauge";
import SettingsPanel from "./SettingsPanel";
import type { ComponentProps } from "react";
import type { ScoreCheck } from "@/lib/score";
import { coinNumber } from "@/lib/score";

type Settings = ComponentProps<typeof SettingsPanel>["settings"];

type OpenPosition = {
  id: string;
  symbol: string;
  mint: string;
  pair: string | null;
  size: number;
  pnl: number;
  pnlPct: number;
  openedAt: string;
  entry: number;
  mark: number;
  initialStop: number;
  tp1: number;
  trailStop: number | null;
  beActive: boolean;
  partialDone: boolean;
  breakeven: number;
  r: number;
};

type LogRow = {
  at: string;
  action: string;
  symbol: string | null;
  message: string;
  size: number | null;
  pnl: number | null;
};

type BoardCoin = {
  symbol: string;
  mint: string;
  pair: string | null;
  price: number;
  number: string;
  score: number;
  buy: boolean;
  reason: string;
  checks: ScoreCheck[];
};

type DeskData = {
  ok: boolean;
  error: string | null;
  killed: boolean;
  mode: "paper" | "live";
  liveReady: { wallet: boolean; rpc: boolean };
  equity: number;
  startEquity: number;
  tradeCount: number;
  wins: number;
  losses: number;
  stats: { scanned: number; validated: number; blocked: number };
  board: BoardCoin[];
  positions: OpenPosition[];
  logs: LogRow[];
  closed: { symbol: string; pnl: number; at: string; reason: string }[];
  pending: { id: string; side: string; symbol: string; size: number; price: number; reason: string }[];
  settings: Settings;
  scanning: boolean;
  lastError: string | null;
  regime: "RISK-ON" | "RISK-SOFT" | "RISK-OFF" | "—";
  performance: {
    trades: number;
    winRate: number;
    payoff: number;
    expectancyUsd: number;
    expectancyR: number;
    profitFactor: number;
    maxDrawdown: number;
    fees: number;
    dailyPnl: number;
    gapSlippage: number;
  };
  tiers: { probe: { trades: number; expectancyUsd: number; profitFactor: number }; full: { trades: number; expectancyUsd: number; profitFactor: number } };
};

const CHECK_COLOR: Record<string, string> = {
  deployer: "#8b5cf6",
  noise: "#fb923c",
  pool: "#22d3ee",
  flow: "#3b82f6",
  crowd: "#facc15",
};

export default function Desk() {
  const [desk, setDesk] = useState<DeskData | null>(null);
  const [open, setOpen] = useState(false);
  const [fault, setFault] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [step, setStep] = useState(0);
  const [cursor, setCursor] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);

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
    const poll = setInterval(() => void tick(), 5_000);
    const clock = setInterval(() => setNow(Date.now()), 1_000);
    return () => {
      stop = true;
      clearInterval(poll);
      clearInterval(clock);
    };
  }, []);

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (media.matches) {
      setStep(5);
      return;
    }
    const id = window.setInterval(() => {
      setStep((prev) => {
        if (prev >= 6) {
          setCursor((current) => current + 1);
          return 0;
        }
        return prev + 1;
      });
    }, 720);
    return () => window.clearInterval(id);
  }, []);

  const data = desk;
  const board = data?.board ?? [];
  const coin = board.length ? board[cursor % board.length] : null;
  const revealed = Math.min(step, 5);
  const liveScore = (coin?.checks ?? []).slice(0, revealed).reduce((sum, check) => sum + check.points, 0);
  const scoring = !coin || revealed < 5;
  const verdict = scoring ? "SCORING" : coin.buy ? "BUY" : "PASSED ON";
  const threshold = data?.settings.buyScoreMin ?? 70;
  const positions = data?.positions ?? [];
  const selected = positions.find((row) => row.id === selectedId) ?? null;
  const focus = positions.find((row) => row.symbol === coin?.symbol) ?? positions[0] ?? null;
  const shown = selected ?? null;
  const chartMint = shown?.mint || coin?.mint || focus?.mint || null;
  const chartPair = shown?.pair || coin?.pair || focus?.pair || null;
  const chartSymbol = shown?.symbol || coin?.symbol || focus?.symbol || "—";
  const inPosition = positions.some((row) => row.mint === chartMint);
  const chartLevels = shown ? levelsOf(shown) : [];
  const orders = (data?.wins ?? 0) + (data?.losses ?? 0) || data?.tradeCount || 0;
  const clock = hm(new Date(now));
  const callout = latestCallout(data?.closed ?? [], coin);
  const tape = tapeOf(data?.logs ?? []);

  const kill = async () => {
    await fetch("/api/kill", { method: "POST" });
    await refresh();
  };
  const decide = async (id: string, decision: "approve" | "reject") => {
    await fetch("/api/orders", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, decision }) });
    await refresh();
  };

  return (
    <main className="desk">
      <header className="topbar">
        <div className="brand">
          <span className="logo" aria-hidden>
            <i />
            <i />
          </span>
          <div className="brand-copy">
            <h1>Grok Bot <em>Score Desk</em></h1>
            <p className="sub">
              <i className={data?.killed ? "dot down" : "dot"} />
              {clock} · {data?.mode === "live" ? "live" : "paper"} · {data?.settings.maxOpenPositions ?? 8} positions max
            </p>
          </div>
        </div>
        <div className="balance-wrap">
          <div className="balance">
            <span>BALANCE</span>
            <strong>{usd(data?.equity ?? 0)}</strong>
            <small>
              from {usd(data?.startEquity ?? 10_000)} · {orders} orders · {data?.wins ?? 0} green / {data?.losses ?? 0} red
            </small>
          </div>
          <div className="actions">
            <button className="ghost" onClick={() => setOpen(true)}>RÉGLAGES</button>
            <button className="danger" onClick={() => void kill()}>ARRÊT</button>
          </div>
        </div>
      </header>

      {data?.killed && <div className="banner">Bot arrêté. Les positions ouvertes restent en place.</div>}
      {fault && <div className="banner">{fault}</div>}
      {data?.error && <div className="banner warn">{data.error}</div>}
      {data?.lastError && <div className="banner warn">{data.lastError}</div>}

      <section className="perf" aria-label="Performance">
        <span>E {signed(data?.performance?.expectancyUsd ?? 0)} · {(data?.performance?.expectancyR ?? 0).toFixed(2)}R</span>
        <span>PF {pf(data?.performance?.profitFactor ?? 0)}</span>
        <span>PAYOFF {pf(data?.performance?.payoff ?? 0)}</span>
        <span>DD {(100 * (data?.performance?.maxDrawdown ?? 0)).toFixed(1)}%</span>
        <span>FEES {usd(data?.performance?.fees ?? 0)}</span>
        <span>GAP {usd(data?.performance?.gapSlippage ?? 0)}</span>
        <span className={(data?.performance?.dailyPnl ?? 0) >= 0 ? "on" : "off"}>DAY {signed(data?.performance?.dailyPnl ?? 0)}</span>
        <span className={data?.regime === "RISK-ON" ? "on" : data?.regime === "RISK-SOFT" ? "soft" : "off"}>{data?.regime ?? "—"}</span>
        <span>PROBE {data?.tiers?.probe.trades ?? 0} · E {signed(data?.tiers?.probe.expectancyUsd ?? 0)} · PF {pf(data?.tiers?.probe.profitFactor ?? 0)}</span>
        <span>FULL {data?.tiers?.full.trades ?? 0} · E {signed(data?.tiers?.full.expectancyUsd ?? 0)} · PF {pf(data?.tiers?.full.profitFactor ?? 0)}</span>
      </section>

      <section className="score-card">
        <div className="score-head">
          <span>5 CHECKS · ONE JOB EACH · SCORE OUT OF 100</span>
          <span className="scoring-flag">{data?.scanning || scoring ? "● scoring" : "● live"}</span>
        </div>
        <div className="score-body">
          <div className="side-col">
            <dl className="counters">
              <div><dt>CHECKED</dt><dd>{fmt(data?.stats.scanned ?? 0)}</dd></div>
              <div><dt>PASSED ON</dt><dd className="down">{fmt(Math.max(0, (data?.stats.scanned ?? 0) - (data?.stats.validated ?? 0)))}</dd></div>
              <div><dt>ORDERS</dt><dd>{fmt(orders)}</dd></div>
              <div><dt>CLOSED GREEN</dt><dd className="up">{fmt(data?.wins ?? 0)}</dd></div>
            </dl>
            {callout ? <p className={`callout ${callout.tone}`}>{callout.text}</p> : <p className="callout">waiting for a scored coin</p>}
          </div>

          <div className="gauge-grid">
            <svg className="spokes" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
              <line x1="50" y1="16" x2="50" y2="34" />
              <line x1="14" y1="48" x2="32" y2="48" />
              <line x1="86" y1="48" x2="68" y2="48" />
              <line x1="20" y1="84" x2="40" y2="66" />
              <line x1="80" y1="84" x2="60" y2="66" />
            </svg>
            {(coin?.checks ?? EMPTY_CHECKS).map((check, index) => (
              <CheckNode key={check.id} check={check} on={revealed > index} place={check.id} />
            ))}
            <div className="dial">
              <div className="dial-face">
                <Gauge score={coin ? liveScore : 0} threshold={threshold} />
                <div className="face" aria-hidden><i /><i /></div>
              </div>
              <div className="score-block">
                <div className="score-read">
                  <b>{coin ? liveScore : 0}</b>
                  <small>/100</small>
                </div>
                <p className="coin-line">
                  <Avatar symbol={coin?.symbol ?? "?"} />
                  <span>coin #{coin?.number ?? "0000"}</span>
                  <strong>{coin?.symbol ?? "—"}</strong>
                </p>
              </div>
            </div>
          </div>

          <div className="verdict-col">
            <span className="kicker">GROK VERDICT</span>
            <div className={`pill-lg ${verdict === "BUY" ? "up" : verdict === "PASSED ON" ? "down" : "idle"}`}>{verdict}</div>
            <p className="coin-line tight">
              <Avatar symbol={coin?.symbol ?? "?"} />
              <strong>{coin?.symbol ?? "—"}</strong>
            </p>
            <p className="verdict-note">
              {scoring ? "5 checks · one job each" : coin.buy ? `score ${coin.score} · buys at ${threshold}` : `score ${coin.score} · under ${threshold}`}
            </p>
            <article className="pos-card">
              <span className="kicker">POSITION</span>
              {focus ? (
                <>
                  <p className="coin-line tight"><Avatar symbol={focus.symbol} /><strong>{focus.symbol}</strong><em>open</em></p>
                  <p>in {hm(new Date(focus.openedAt))} {usd(focus.size)}</p>
                  <p className={focus.pnl >= 0 ? "up" : "down"}>live {signed(focus.pnl)} · {focus.pnlPct >= 0 ? "+" : ""}{focus.pnlPct.toFixed(1)}%</p>
                </>
              ) : (
                <p className="flat">flat / {data?.settings.maxOpenPositions ?? 1} coin{data?.settings.maxOpenPositions === 1 ? "" : "s"} at a time</p>
              )}
            </article>
            <table className="rules">
              <tbody>
                <tr><td>70 probe 0.25% · 80 full</td><td className="up">yes</td></tr>
                <tr><td>quiet SOL halves size</td><td>on</td></tr>
                <tr><td>risk {pct(data?.settings.riskPct ?? 0.01)}% / stop ATR</td><td className="down">on</td></tr>
                <tr><td>heat 6% · day -3%</td><td>on</td></tr>
                <tr><td>+1.5R then break-even</td><td>{data?.settings.maxOpenPositions ?? 5}</td></tr>
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {positions.length > 0 && (
        <ul className="strip">
          {positions.map((row) => {
            const on = selected?.id === row.id;
            return (
              <li key={row.id}>
                <button
                  type="button"
                  className={`chip ${on ? "on" : ""} ${row.pnl >= 0 ? "up" : "down"}`}
                  aria-pressed={on}
                  onClick={() => setSelectedId(on ? null : row.id)}
                >
                  <span className="chip-top">
                    <Avatar symbol={row.symbol} />
                    <b>{row.symbol}</b>
                    <span>{signed(row.pnl)}</span>
                    <small>{row.pnlPct >= 0 ? "+" : ""}{row.pnlPct.toFixed(1)}%</small>
                  </span>
                  <PositionGauge position={row} />
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {(data?.pending.length ?? 0) > 0 && (
        <ul className="pending">
          {data?.pending.map((order) => (
            <li key={order.id}>
              <span>{order.side} {order.symbol} {usd(order.size)}</span>
              <button onClick={() => void decide(order.id, "approve")}>OK</button>
              <button onClick={() => void decide(order.id, "reject")}>NON</button>
            </li>
          ))}
        </ul>
      )}

      <section className="lower">
        <article className="card chart-card">
          <div className="card-head">
            <p className="coin-line tight">
              <Avatar symbol={chartSymbol} />
              <strong>{chartSymbol}/SOL {shown ? "5m" : "1m"} · SPOT</strong>
            </p>
            {shown ? (
              <button type="button" className="x" onClick={() => setSelectedId(null)} aria-label="Fermer le graphique de la position">X</button>
            ) : (
              <span className={inPosition ? "up" : ""}>{inPosition ? "IN POSITION" : "FLAT"}</span>
            )}
          </div>
          {shown && (
            <div className="pos-focus">
              <p className={shown.pnl >= 0 ? "up" : "down"}>
                {signed(shown.pnl)} · {shown.pnlPct >= 0 ? "+" : ""}{shown.pnlPct.toFixed(1)}% · {shown.r >= 0 ? "+" : ""}{shown.r.toFixed(1)}R
              </p>
              <p>tenu {heldFor(shown.openedAt, now)}{shown.partialDone ? " · partiel fait" : ""}</p>
              <PositionGauge position={shown} large />
            </div>
          )}
          <CandleChart
            mint={chartMint}
            pair={chartPair}
            symbol={chartSymbol}
            tf={shown ? 5 : 1}
            entry={shown?.entry ?? null}
            openedAt={shown?.openedAt ?? null}
            levels={chartLevels}
          />
        </article>
        <article className="card log-card">
          <div className="card-head">
            <strong>$ tail -f grok.log</strong>
            <span>{fmt(data?.stats.scanned ?? tape.length)} lines</span>
          </div>
          <ol className="tape">
            {tape.length === 0 ? <li className="empty">waiting for the first score</li> : tape.map((row, index) => (
              <li key={`${row.at}-${row.symbol ?? "held"}-${index}`} className={`${row.tag} ${row.symbol && row.symbol === coin?.symbol ? "hot" : ""}`}>
                <div className="tape-top">
                  <time>{hm(new Date(row.at))}</time>
                  <span className="tag">{row.tag}</span>
                  <b>{row.group ? row.detail : `#${row.number} ${row.symbol ?? ""}`}</b>
                  <em className={row.right.startsWith("-") ? "down" : row.right.startsWith("+") ? "up" : ""}>{row.right}</em>
                </div>
                {!row.group && row.detail ? <p>└ {row.detail}</p> : null}
              </li>
            ))}
          </ol>
        </article>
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

const EMPTY_CHECKS: ScoreCheck[] = [
  { id: "deployer", label: "DEPLOYER", points: 0, max: 18, passed: false, reason: "scoring" },
  { id: "noise", label: "NOISE", points: 0, max: 14, passed: false, reason: "scoring" },
  { id: "pool", label: "POOL", points: 0, max: 14, passed: false, reason: "scoring" },
  { id: "flow", label: "FLOW", points: 0, max: 36, passed: false, reason: "scoring" },
  { id: "crowd", label: "CROWD", points: 0, max: 18, passed: false, reason: "scoring" },
];

function CheckNode({ check, on, place }: { check: ScoreCheck; on: boolean; place: string }) {
  return (
    <div className={`node place-${place} ${on && check.passed ? "pass" : ""}`} style={{ color: CHECK_COLOR[check.id] ?? "#9aa6bd" }}>
      <span className="node-icon">
        <CheckGlyph id={check.id} />
        {on && check.passed ? <i className="badge-ok">✓</i> : null}
      </span>
      <b>{check.label} {on ? `+${check.points}` : "+0"}</b>
      <small>{on ? check.reason : "scoring"}</small>
    </div>
  );
}

function CheckGlyph({ id }: { id: string }) {
  const path = id === "deployer"
    ? "M8 1.5l5.2 2.2v3.6c0 3.4-2.2 5.4-5.2 6.2C5 12.7 2.8 10.7 2.8 7.3V3.7L8 1.5z"
    : id === "noise"
      ? "M3 11c2.2-1 2.2-3 4.4-3s2.2 2 4.4 2 2.2-2 4.2-2"
      : id === "pool"
        ? "M3 8c1.4 1.2 2.6 1.2 4 0s2.6-1.2 4 0 2.6 1.2 4 0"
        : id === "flow"
          ? "M3 11l3.2-4 2.4 2.4L13 4"
          : "M4 12c.4-2.4 2-4 4-4s3.6 1.6 4 4M8 5.2a1.6 1.6 0 1 0 0-3.2 1.6 1.6 0 0 0 0 3.2z";
  return (
    <svg viewBox="0 0 16 16" aria-hidden>
      <path d={path} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

function Gauge({ score, threshold }: { score: number; threshold: number }) {
  const r = 78;
  const c = 2 * Math.PI * r;
  const track = c * 0.75;
  const value = track * (Math.max(0, Math.min(100, score)) / 100);
  const tick = polar(threshold, 39);
  const knob = polar(score, 39);
  const label = polar(threshold, 42);
  return (
    <svg className="arc" viewBox="0 0 200 200" aria-hidden>
      <defs>
        <linearGradient id="scoreGrad" x1="0" y1="1" x2="1" y2="0">
          <stop offset="0%" stopColor="#ff3d6e" />
          <stop offset="55%" stopColor="#ff4d9a" />
          <stop offset="100%" stopColor="#d946ef" />
        </linearGradient>
      </defs>
      <circle cx="100" cy="100" r={r} fill="none" stroke="#1a2e28" strokeWidth="12" strokeLinecap="round" strokeDasharray={`${track} ${c}`} transform="rotate(135 100 100)" />
      <circle className="arc-value" cx="100" cy="100" r={r} fill="none" stroke="url(#scoreGrad)" strokeWidth="12" strokeLinecap="round" strokeDasharray={`${value} ${c}`} transform="rotate(135 100 100)" />
      <circle cx={tick.x * 2} cy={tick.y * 2} r="3.2" fill="#f4f7ff" />
      <text x={label.x * 2} y={label.y * 2} textAnchor="middle" className="tick-label">{threshold} BUY</text>
      <circle className="knob" cx={knob.x * 2} cy={knob.y * 2} r="7" fill="#f7f9ff" stroke="#0c1016" strokeWidth="2" />
    </svg>
  );
}

function polar(pct: number, radius: number): { x: number; y: number } {
  const deg = 135 + (Math.max(0, Math.min(100, pct)) / 100) * 270;
  const rad = (deg * Math.PI) / 180;
  return { x: 50 + radius * Math.cos(rad), y: 50 + radius * Math.sin(rad) };
}

function Avatar({ symbol }: { symbol: string }) {
  const text = (symbol || "?").replace(/[^A-Za-z0-9]/g, "").slice(0, 2).toUpperCase() || "?";
  let hue = 0;
  for (const char of symbol || "?") hue = (hue + char.charCodeAt(0) * 17) % 360;
  return <i className="avatar" style={{ background: `hsl(${hue} 70% 42%)` }}>{text}</i>;
}

function latestCallout(closed: { symbol: string; pnl: number; at: string; reason: string }[], coin: BoardCoin | null): { tone: "up" | "down"; text: string } | null {
  const sell = closed[0];
  if (sell) {
    const when = hm(new Date(sell.at));
    return { tone: sell.pnl >= 0 ? "up" : "down", text: `SOLD ${signed(sell.pnl)} at ${when}` };
  }
  if (coin && !coin.buy) return { tone: "down", text: `${coin.symbol} ${coin.reason}` };
  return null;
}

function tapeOf(logs: LogRow[]): { at: string; tag: string; symbol: string | null; number: string; right: string; detail: string; group?: boolean }[] {
  const rows = [...logs].reverse().filter((row) => row.action === "SCORE" || row.action === "BUY" || row.action === "SELL" || (row.action === "SKIP" && (row.symbol || row.message.startsWith("held:"))));
  const held = new Set<string>();
  let heldAt = "";
  const out: { at: string; tag: string; symbol: string | null; number: string; right: string; detail: string; group?: boolean }[] = [];
  for (const row of rows) {
    if (row.action === "SKIP" && (row.message.startsWith("held:") || /already in position|cooldown/i.test(row.message))) {
      heldAt = heldAt || row.at;
      if (row.message.startsWith("held:")) {
        for (const name of row.message.slice(5).split(",")) {
          const clean = name.trim();
          if (clean) held.add(clean);
        }
      } else if (row.symbol) held.add(row.symbol);
      continue;
    }
    const parsed = row.action === "SCORE" ? (row.size != null ? Math.round(row.size) : scoreIn(row.message)) : null;
    const tag = tagOf(row.action, row.message, row.pnl);
    const right = row.action === "SELL" && row.pnl != null ? signed(row.pnl) : parsed != null ? `score ${parsed}` : "";
    out.push({
      at: row.at,
      tag,
      symbol: row.symbol,
      number: coinNumber(row.symbol || row.message),
      right,
      detail: detailOf(row.message, tag),
    });
  }
  if (held.size > 0) {
    out.unshift({
      at: heldAt || rows[0]?.at || new Date().toISOString(),
      tag: "SKIP",
      symbol: null,
      number: "",
      right: "",
      detail: `held: ${[...held].slice(0, 8).join(", ")}`,
      group: true,
    });
  }
  return out.slice(0, 14);
}

function tagOf(action: string, message: string, pnl: number | null): "SKIP" | "BUY" | "SELL" | "STOP" {
  if (action === "BUY") return "BUY";
  if (action === "SELL" && (/stop/i.test(message) || (pnl != null && pnl < 0))) return "STOP";
  if (action === "SELL") return "SELL";
  return "SKIP";
}

function scoreIn(message: string): number | null {
  const match = message.match(/score\s+(\d+)/i);
  return match ? Number(match[1]) : null;
}

function detailOf(message: string, tag: string): string {
  const cleaned = message.replace(/^skip\s+\S+:\s*/i, "").replace(/^score\s+\d+\s*·\s*/i, "").trim();
  if (tag === "STOP" && /stop/i.test(message)) return cleaned || "hit the stop";
  if (tag === "SELL") return cleaned || "order closed green";
  if (tag === "BUY") return cleaned || "order opened";
  return cleaned;
}

function usd(value: number): string {
  const abs = Math.abs(value).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${value < 0 ? "-" : ""}$${abs}`;
}

function signed(value: number): string {
  const abs = Math.abs(value).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${value >= 0 ? "+" : "-"}$${abs}`;
}

function fmt(value: number): string {
  return Math.round(value).toLocaleString("en-US");
}

function pct(value: number): number {
  return Math.round(value * 100);
}

function pf(value: number): string {
  if (!Number.isFinite(value)) return "∞";
  return value.toFixed(2);
}

function heldFor(openedAt: string, now: number): string {
  const sec = Math.max(0, (now - new Date(openedAt).getTime()) / 1000);
  if (sec < 60) return `${Math.floor(sec)}s`;
  const minutes = Math.floor(sec / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

function levelsOf(row: OpenPosition): { price: number; label: string; color: string }[] {
  const levels = [
    { price: row.initialStop, label: "SL", color: "#ff3d6e" },
    { price: row.entry, label: "ENTRÉE", color: "#d5deea" },
    { price: row.tp1, label: "TP1", color: "#2bff88" },
  ];
  if (row.trailStop != null && row.trailStop > 0) {
    const nearBe = row.breakeven > 0 && row.trailStop <= row.breakeven * 1.015;
    levels.push({ price: row.trailStop, label: row.beActive && nearBe ? "BE" : "TRAIL", color: "#facc15" });
  }
  return levels.filter((level) => level.price > 0);
}

function hm(date: Date): string {
  if (Number.isNaN(date.getTime())) return "--:--";
  return date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false });
}
