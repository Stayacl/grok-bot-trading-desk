const AGENTS = [
  { label: "SCAN", color: "#3ce7ff", icon: "M2 8h12M8 2v12M4 4l8 8M12 4L4 12" },
  { label: "LIQ", color: "#7cffb2", icon: "M8 2s4 4 4 8a4 4 0 1 1-8 0c0-4 4-8 4-8z" },
  { label: "ÂGE", color: "#ffe14d", icon: "M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2zm0 2v4l3 2" },
  { label: "RUG", color: "#ff4d6a", icon: "M8 1l6 3v4c0 4-2.5 6-6 7-3.5-1-6-3-6-7V4l6-3z" },
  { label: "HLD", color: "#c084fc", icon: "M2 8s2.5-4 6-4 6 4 6 4-2.5 4-6 4-6-4-6-4zm6 2a2 2 0 1 0 0-4 2 2 0 0 0 0 4z" },
  { label: "LP", color: "#38bdf8", icon: "M5 7V5a3 3 0 0 1 6 0v2M3 7h10v7H3z" },
  { label: "SIZE", color: "#fb923c", icon: "M2 12l6-9 6 9M5 9h6" },
  { label: "EXEC", color: "#60a5fa", icon: "M3 8h7M8 4l5 4-5 4" },
  { label: "STOP", color: "#fb7185", icon: "M4 4l8 8M12 4L4 12" },
  { label: "LOG", color: "#a3e635", icon: "M3 3h10v10H3zM5 6h6M5 8h6M5 10h4" },
];

const COLORS = ["#3ce7ff", "#3dff9a", "#ffe14d", "#ff4d6a", "#b388ff", "#60a5fa", "#fb923c", "#a3e635"];

export default function Wheel({
  tokens,
  fresh,
  buys,
  sells,
}: {
  tokens: { symbol: string; verdict: string }[];
  fresh: number;
  buys: number;
  sells: number;
}) {
  const bubbles = tokens.length > 0 ? tokens.slice(0, 10) : Array.from({ length: 8 }, () => ({ symbol: "—", verdict: "VIDE" }));
  return (
    <div className="wheel-wrap">
      <div className="wheel-head">
        <strong>GROK WHEEL</strong> · 10 AGENTS · {fresh} MEMES FRAIS
      </div>
      <div className="wheel">
        <div className="halo" />
        <div className="scanner" />
        <div className="ring">
          {bubbles.map((token, index) => {
            const angle = (index / bubbles.length) * Math.PI * 2 - Math.PI / 2;
            const color = token.verdict === "VALIDÉ" ? "#3dff9a" : token.verdict === "BLOQUÉ" ? "#ff4d6a" : token.verdict === "PRUDENCE" ? "#ffe14d" : COLORS[index % COLORS.length];
            return (
              <div key={`${token.symbol}-${index}`} className="slot" style={{ left: `${50 + 46 * Math.cos(angle)}%`, top: `${50 + 46 * Math.sin(angle)}%` }}>
                <div className="node" style={{ color }}>${token.symbol}</div>
              </div>
            );
          })}
        </div>
        <div className="ring-agents">
          {AGENTS.map((agent, index) => {
            const angle = (index / AGENTS.length) * Math.PI * 2 - Math.PI / 2;
            return (
              <div key={agent.label} className="slot" style={{ left: `${50 + 46 * Math.cos(angle)}%`, top: `${50 + 46 * Math.sin(angle)}%` }}>
                <div className="agent" style={{ color: agent.color }} title={agent.label}>
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
                    <path d={agent.icon} />
                  </svg>
                </div>
              </div>
            );
          })}
        </div>
        <div className="face" aria-hidden>
          <i className="eye" />
          <i className="eye" />
        </div>
        <div className="chip">
          {buys} achats
          <br />
          {sells} ventes
        </div>
      </div>
    </div>
  );
}
