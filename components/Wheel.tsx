"use client";

import type { ReactNode } from "react";

const AGENTS = [
  { id: "scanner", label: "Scanner", color: "#3ce7ff", icon: "M2 8h12M8 2v12M4 4l8 8M12 4L4 12" },
  { id: "risk", label: "Garde Risque", color: "#ff4d6a", icon: "M8 1l6 3v4c0 4-2.5 6-6 7-3.5-1-6-3-6-7V4l6-3z" },
  { id: "exec", label: "Exécution", color: "#60a5fa", icon: "M3 8h7M8 4l5 4-5 4" },
] as const;

export type WheelPosition = { id: string; symbol: string; pnlPct: number; size: number; arrive?: boolean };
export type WheelCandidate = { symbol: string; verdict: string };
export type WheelExit = { id: string; symbol: string; pnl: number };

export default function Wheel({
  positions,
  candidates,
  fresh,
  stage,
  scanning,
  arrivals,
  exits,
  stopFlash,
}: {
  positions: WheelPosition[];
  candidates: WheelCandidate[];
  fresh: number;
  stage: "scanner" | "risk" | "exec" | "idle";
  scanning: boolean;
  arrivals: string[];
  exits: WheelExit[];
  stopFlash: boolean;
}) {
  const held = new Set(positions.map((row) => row.symbol));
  const orbit = positions.slice(0, 8);
  const ghosts = candidates.filter((row) => !held.has(row.symbol)).slice(0, 8);
  const maxSize = Math.max(1, ...orbit.map((row) => row.size));

  return (
    <section className={`gw ${scanning || stage === "scanner" ? "is-scan" : ""} ${stopFlash ? "is-stop" : ""}`} aria-label="Grok wheel">
      <div className="gw-head">
        <strong>GROK WHEEL</strong>
        <span>{orbit.length} en orbite · {fresh} frais</span>
      </div>
      <div className="gw-stage">
        <div className="gw-sweep" />
        <div className="gw-ring gw-ring-ghost">
          {ghosts.map((token, index) => (
            <Slot key={`${token.symbol}-${index}`} index={index} count={Math.max(ghosts.length, 1)} radius={0.8}>
              <span className={`gw-ghost ${token.verdict === "BLOQUÉ" ? "bad" : "ok"}`} title={token.symbol}>
                <b>{short(token.symbol)}</b>
                {token.verdict === "BLOQUÉ" ? <i>✕</i> : null}
              </span>
            </Slot>
          ))}
        </div>
        <div className="gw-ring gw-ring-pos">
          {orbit.map((row, index) => (
            <Slot key={row.id} index={index} count={Math.max(orbit.length, 1)} radius={0.58} fly={arrivals.includes(row.id)}>
              <span
                className={`gw-bubble ${row.pnlPct >= 0 ? "up" : "down"} ${arrivals.includes(row.id) ? "arrive" : ""}`}
                style={{ ["--scale" as string]: (0.82 + 0.45 * (row.size / maxSize)).toFixed(2) }}
                title={row.symbol}
              >
                <b>{short(row.symbol)}</b>
                <em>{row.pnlPct >= 0 ? "+" : ""}{row.pnlPct.toFixed(1)}%</em>
              </span>
            </Slot>
          ))}
        </div>
        <div className="gw-ring gw-ring-agents">
          {AGENTS.map((agent, index) => (
            <Slot key={agent.id} index={index} count={AGENTS.length} radius={0.34}>
              <span className={`gw-agent ${stage === agent.id ? "on" : ""}`} style={{ color: agent.color }} title={agent.label}>
                <svg viewBox="0 0 16 16" aria-hidden>
                  <path d={agent.icon} fill="none" stroke="currentColor" strokeWidth="1.4" />
                </svg>
              </span>
            </Slot>
          ))}
        </div>
        <div className="gw-face" aria-hidden>
          <i className="gw-eye" />
          <i className="gw-eye" />
        </div>
        {exits.map((row) => (
          <div key={row.id} className={`gw-burst ${row.pnl >= 0 ? "up" : "down"}`}>
            ${short(row.symbol)} {row.pnl >= 0 ? "+" : "−"}${Math.abs(row.pnl).toFixed(0)}
          </div>
        ))}
      </div>
    </section>
  );
}

function Slot({ index, count, radius, fly, children }: { index: number; count: number; radius: number; fly?: boolean; children: ReactNode }) {
  const angle = (index / count) * 360 - 90;
  return (
    <div className="gw-slot" style={{ ["--a" as string]: `${angle}deg`, ["--r" as string]: String(radius) }}>
      <div className={fly ? "gw-fly in" : "gw-fly"}>
        <div className="gw-counter">
          <div className="gw-upright" style={{ transform: `rotate(${-angle}deg)` }}>
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}

function short(symbol: string): string {
  const clean = symbol.replace(/[^A-Za-z0-9]/g, "");
  return (clean || symbol).slice(0, 6);
}
