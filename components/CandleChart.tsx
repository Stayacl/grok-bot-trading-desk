"use client";

import { useEffect, useRef } from "react";

type Candle = { t: number; o: number; h: number; l: number; c: number; v: number };
type Marker = { t: number; side: "BUY" | "SELL"; price: number; pnl?: number | null };

export default function CandleChart({ mint, pair, symbol }: { mint: string | null; pair: string | null; symbol: string }) {
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    let stop = false;
    const draw = async () => {
      const canvas = ref.current;
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = "#0c1016";
      ctx.fillRect(0, 0, width, height);
      if (!mint) {
        ctx.fillStyle = "#8b9bb8";
        ctx.font = "12px JetBrains Mono, monospace";
        ctx.fillText("En attente d'un jeton", 16, 28);
        return;
      }
      const res = await fetch(`/api/chart?mint=${encodeURIComponent(mint)}&pair=${encodeURIComponent(pair ?? "")}`);
      if (!res.ok || stop) return;
      const body = (await res.json()) as { candles: Candle[]; markers: Marker[] };
      const candles = body.candles ?? [];
      if (candles.length < 2) {
        ctx.fillStyle = "#8b9bb8";
        ctx.font = "12px JetBrains Mono, monospace";
        ctx.fillText("Chandeliers indisponibles pour l'instant", 16, 28);
        return;
      }
      const pad = { l: 8, r: 64, t: 12, b: 18 };
      const plotH = (height - pad.t - pad.b) * 0.78;
      const volH = (height - pad.t - pad.b) * 0.18;
      const lows = candles.map((c) => c.l);
      const highs = candles.map((c) => c.h);
      let min = Math.min(...lows);
      let max = Math.max(...highs);
      if (min === max) { min *= 0.98; max *= 1.02; }
      const span = max - min;
      const x = (i: number) => pad.l + (i + 0.5) * ((width - pad.l - pad.r) / candles.length);
      const y = (p: number) => pad.t + ((max - p) / span) * plotH;
      const ma = (period: number) => candles.map((_, i) => {
        if (i < period - 1) return null;
        let s = 0;
        for (let k = 0; k < period; k++) s += candles[i - k].c;
        return s / period;
      });
      const slot = (width - pad.l - pad.r) / candles.length;
      const maxVol = Math.max(...candles.map((c) => c.v), 1);
      candles.forEach((candle, i) => {
        const up = candle.c >= candle.o;
        ctx.strokeStyle = up ? "#2bff88" : "#ff3d6e";
        ctx.fillStyle = up ? "#2bff88" : "#ff3d6e";
        ctx.beginPath();
        ctx.moveTo(x(i), y(candle.h));
        ctx.lineTo(x(i), y(candle.l));
        ctx.stroke();
        const top = y(Math.max(candle.o, candle.c));
        const bot = y(Math.min(candle.o, candle.c));
        ctx.globalAlpha = 0.9;
        ctx.fillRect(x(i) - Math.max(1.5, slot * 0.32), top, Math.max(3, slot * 0.64), Math.max(1, bot - top));
        ctx.globalAlpha = 0.28;
        ctx.fillRect(x(i) - Math.max(1.5, slot * 0.32), pad.t + plotH + 8 + (1 - candle.v / maxVol) * volH, Math.max(3, slot * 0.64), (candle.v / maxVol) * volH);
        ctx.globalAlpha = 1;
      });
      const strokeMa = (series: (number | null)[], color: string) => {
        ctx.beginPath();
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.4;
        series.forEach((value, i) => {
          if (value == null) return;
          const px = x(i);
          const py = y(value);
          if (series[i - 1] == null) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
        ctx.stroke();
      };
      strokeMa(ma(7), "#facc15");
      strokeMa(ma(20), "#8b5cf6");
      for (const marker of body.markers ?? []) {
        let nearest = 0;
        let best = Infinity;
        candles.forEach((candle, i) => {
          const d = Math.abs(candle.t - marker.t);
          if (d < best) { best = d; nearest = i; }
        });
        const px = x(nearest);
        const py = y(marker.price);
        const sellUp = marker.side === "SELL" && (marker.pnl ?? 0) >= 0;
        ctx.fillStyle = marker.side === "BUY" ? "#2bff88" : sellUp ? "#2bff88" : "#ff3d6e";
        ctx.beginPath();
        if (marker.side === "BUY") {
          ctx.moveTo(px, py + 10);
          ctx.lineTo(px - 5, py + 18);
          ctx.lineTo(px + 5, py + 18);
        } else {
          ctx.moveTo(px, py - 10);
          ctx.lineTo(px - 5, py - 18);
          ctx.lineTo(px + 5, py - 18);
        }
        ctx.fill();
        ctx.font = "10px JetBrains Mono, monospace";
        ctx.textAlign = "center";
        const label = marker.side === "BUY" ? "Buy" : "Sell";
        ctx.fillText(label, px, marker.side === "BUY" ? py + 30 : py - 22);
        if (marker.side === "SELL" && marker.pnl != null && Number.isFinite(marker.pnl)) {
          const text = `${marker.pnl >= 0 ? "+" : "-"}$${Math.abs(marker.pnl).toFixed(2)}`;
          const w = ctx.measureText(text).width + 10;
          const bx = px - w / 2;
          const by = py - 40;
          ctx.fillStyle = marker.pnl >= 0 ? "rgba(43, 255, 136, 0.16)" : "rgba(255, 61, 110, 0.16)";
          ctx.strokeStyle = marker.pnl >= 0 ? "#2bff88" : "#ff3d6e";
          ctx.beginPath();
          ctx.roundRect(bx, by, w, 16, 8);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = marker.pnl >= 0 ? "#2bff88" : "#ff3d6e";
          ctx.fillText(text, px, by + 12);
        }
      }
      ctx.fillStyle = "#9fb0c8";
      ctx.font = "11px JetBrains Mono, monospace";
      ctx.textAlign = "left";
      ctx.fillText(max.toPrecision(4), width - pad.r + 6, pad.t + 8);
      ctx.fillText(min.toPrecision(4), width - pad.r + 6, pad.t + plotH);
      const last = candles[candles.length - 1].c;
      const tag = last.toPrecision(4);
      const tw = ctx.measureText(tag).width + 8;
      const ty = y(last);
      ctx.fillStyle = "#2bff88";
      ctx.fillRect(width - pad.r + 4, ty - 9, tw, 14);
      ctx.fillStyle = "#06210f";
      ctx.fillText(tag, width - pad.r + 8, ty + 2);
    };
    void draw();
    const id = setInterval(() => void draw(), 20_000);
    return () => { stop = true; clearInterval(id); };
  }, [mint, pair, symbol]);

  return <canvas ref={ref} role="img" aria-label={`Chandeliers ${symbol}`} />;
}
