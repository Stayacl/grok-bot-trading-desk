type GaugePosition = {
  entry: number;
  initialStop: number;
  tp1: number;
  mark: number;
  trailStop: number | null;
  r: number;
};

function pct(price: number, lo: number, hi: number): number {
  if (!(hi > lo)) return 50;
  return Math.min(100, Math.max(0, ((price - lo) / (hi - lo)) * 100));
}

export default function PositionGauge({ position, large = false }: { position: GaugePosition; large?: boolean }) {
  const sl = position.initialStop > 0 ? position.initialStop : position.entry * 0.94;
  const entry = position.entry > 0 ? position.entry : sl * 1.05;
  const tp = position.tp1 > entry ? position.tp1 : entry * 1.12;
  const mark = position.mark > 0 ? position.mark : entry;
  const trail = position.trailStop;
  const past = mark >= tp;
  let lo = Math.min(sl, entry, mark);
  let hi = Math.max(tp, entry, mark);
  if (trail != null && trail > 0) {
    lo = Math.min(lo, trail);
    hi = Math.max(hi, trail);
  }
  if (past) hi = Math.max(hi, tp + Math.max(tp - entry, entry - sl));
  const pad = (hi - lo) * 0.04 || entry * 0.01;
  lo -= pad;
  hi += pad;
  const at = (price: number) => pct(price, lo, hi);
  const slAt = at(sl);
  const entryAt = at(entry);
  const tpAt = at(tp);
  const markAt = at(mark);
  const r = position.r;
  return (
    <div className={large ? "rg lg" : "rg"} aria-label={`position ${r >= 0 ? "+" : ""}${r.toFixed(1)} R`}>
      <div className="rg-track">
        <span className="rg-loss" style={{ left: `${slAt}%`, width: `${Math.max(0, entryAt - slAt)}%` }} />
        <span className="rg-gain" style={{ left: `${entryAt}%`, width: `${Math.max(0, tpAt - entryAt)}%` }} />
        {past ? <span className="rg-zone" style={{ left: `${tpAt}%`, width: `${Math.max(0, 100 - tpAt)}%` }} /> : null}
        <i className="rg-sl" style={{ left: `${slAt}%` }} />
        <i className="rg-en" style={{ left: `${entryAt}%` }} />
        <i className="rg-tp" style={{ left: `${tpAt}%` }} />
        {trail != null && trail > 0 ? <i className="rg-tr" style={{ left: `${at(trail)}%` }} /> : null}
        <b className="rg-px" style={{ left: `${markAt}%` }} />
      </div>
      <div className="rg-names">
        <span style={{ left: `${slAt}%` }}>SL</span>
        <span style={{ left: `${entryAt}%` }}>ENTRÉE</span>
        <span style={{ left: `${tpAt}%` }}>TP1</span>
        <em className={r >= 0 ? "up" : "down"}>{r >= 0 ? "+" : ""}{r.toFixed(1)}R</em>
      </div>
    </div>
  );
}
