"use client";

import { useEffect, useState } from "react";

type Candle = { t: number; o: number; h: number; l: number; c: number; v: number };
type Marker = { t: number; side: "BUY" | "SELL"; price: number; pnl?: number | null; reason?: string | null };
type Level = { price: number; label: string; color: string };

export default function CandleChart({
  mint,
  pair,
  symbol,
  tf = 1,
  entry = null,
  openedAt = null,
  levels = [],
}: {
  mint: string | null;
  pair: string | null;
  symbol: string;
  tf?: number;
  entry?: number | null;
  openedAt?: string | null;
  levels?: Level[];
}) {
  const [pack, setPack] = useState<{ candles: Candle[]; markers: Marker[] } | null>(null);

  useEffect(() => {
    let stop = false;
    if (!mint) {
      setPack(null);
      return;
    }
    const load = async () => {
      const res = await fetch(`/api/chart?mint=${encodeURIComponent(mint)}&pair=${encodeURIComponent(pair ?? "")}&tf=${tf}`);
      if (!res.ok || stop) return;
      const body = (await res.json()) as { candles: Candle[]; markers: Marker[] };
      if (!stop) setPack({ candles: body.candles ?? [], markers: body.markers ?? [] });
    };
    void load();
    const id = setInterval(() => void load(), 20_000);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, [mint, pair, tf]);

  return (
    <ChartCanvas
      symbol={symbol}
      mint={mint}
      pack={pack}
      entry={entry}
      openedAt={openedAt}
      levels={levels}
    />
  );
}

function ChartCanvas({
  symbol,
  mint,
  pack,
  entry,
  openedAt,
  levels,
}: {
  symbol: string;
  mint: string | null;
  pack: { candles: Candle[]; markers: Marker[] } | null;
  entry: number | null;
  openedAt: string | null;
  levels: Level[];
}) {
  const [node, setNode] = useState<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = node;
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
    const candles = pack?.candles ?? [];
    if (!mint || candles.length < 2) {
      ctx.fillStyle = "#8b9bb8";
      ctx.font = "12px JetBrains Mono, monospace";
      ctx.fillText(mint ? "Chandeliers indisponibles pour l'instant" : "En attente d'un jeton", 16, 28);
      return;
    }
    const showLevels = levels.filter((level) => level.price > 0);
    const pad = { l: 8, r: showLevels.length > 0 ? 86 : 64, t: 16, b: 18 };
    const plotH = (height - pad.t - pad.b) * 0.78;
    const volH = (height - pad.t - pad.b) * 0.18;
    const extras = showLevels.map((level) => level.price);
    if (entry && entry > 0) extras.push(entry);
    let min = Math.min(...candles.map((c) => c.l), ...(extras.length ? extras : [Infinity]));
    let max = Math.max(...candles.map((c) => c.h), ...(extras.length ? extras : [-Infinity]));
    if (!(max > min)) { min *= 0.98; max *= 1.02; }
    const cushion = (max - min) * 0.06;
    min -= cushion;
    max += cushion;
    const span = max - min;
    const x = (i: number) => pad.l + (i + 0.5) * ((width - pad.l - pad.r) / candles.length);
    const y = (p: number) => pad.t + ((max - p) / span) * plotH;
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
    const ma = (period: number) => candles.map((_, i) => {
      if (i < period - 1) return null;
      let s = 0;
      for (let k = 0; k < period; k++) s += candles[i - k].c;
      return s / period;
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

    const placed = stackLabels(showLevels.map((level) => ({ ...level, y: y(level.price) })), pad.t + 10, pad.t + plotH - 6, 16);
    showLevels.forEach((level, index) => {
      const py = y(level.price);
      const labelY = placed[index]?.y ?? py;
      ctx.save();
      ctx.strokeStyle = level.color;
      ctx.globalAlpha = 0.85;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(pad.l, py);
      ctx.lineTo(width - pad.r, py);
      ctx.stroke();
      ctx.restore();
      ctx.font = "10px JetBrains Mono, monospace";
      ctx.textAlign = "left";
      const textW = ctx.measureText(level.label).width + 8;
      ctx.fillStyle = "#0c1016";
      ctx.fillRect(width - pad.r + 4, labelY - 9, textW, 12);
      ctx.fillStyle = level.color;
      ctx.fillText(level.label, width - pad.r + 8, labelY);
      if (Math.abs(labelY - py) > 5) {
        ctx.strokeStyle = level.color;
        ctx.globalAlpha = 0.6;
        ctx.beginPath();
        ctx.moveTo(width - pad.r, py);
        ctx.lineTo(width - pad.r + 4, labelY - 3);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
    });

    const markers = [...(pack?.markers ?? [])];
    if (entry && entry > 0 && openedAt && !markers.some((marker) => marker.side === "BUY")) {
      markers.push({ t: new Date(openedAt).getTime(), side: "BUY", price: entry, pnl: null, reason: "entrée" });
    }
    for (const marker of markers) {
      let nearest = 0;
      let best = Infinity;
      candles.forEach((candle, i) => {
        const d = Math.abs(candle.t - marker.t);
        if (d < best) { best = d; nearest = i; }
      });
      const px = x(nearest);
      const py = y(marker.price);
      const partial = marker.side === "SELL" && /take-profit|1\.5R|partiel/i.test(marker.reason ?? "");
      const isEntry = marker.side === "BUY" && (entry == null || Math.abs(marker.price - entry) / entry < 0.04);
      const sellUp = marker.side === "SELL" && (marker.pnl ?? 0) >= 0;
      ctx.fillStyle = isEntry || partial || sellUp ? "#2bff88" : marker.side === "BUY" ? "#2bff88" : "#ff3d6e";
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
      const label = isEntry ? "ENTRÉE" : partial ? "PARTIEL" : marker.side === "BUY" ? "Buy" : "Sell";
      ctx.fillText(label, px, marker.side === "BUY" ? py + 30 : py - 22);
    }

    const last = candles[candles.length - 1].c;
    const tag = last.toPrecision(4);
    ctx.font = "11px JetBrains Mono, monospace";
    ctx.textAlign = "left";
    const tw = ctx.measureText(tag).width + 8;
    const ty = Math.min(pad.t + plotH - 8, Math.max(pad.t + 8, y(last)));
    const tagX = showLevels.length > 0 ? pad.l : width - pad.r + 4;
    ctx.fillStyle = "#2bff88";
    ctx.fillRect(tagX, ty - 9, tw, 14);
    ctx.fillStyle = "#06210f";
    ctx.fillText(tag, tagX + 4, ty + 2);
  }, [node, pack, entry, openedAt, levels, mint]);

  return <canvas ref={setNode} role="img" aria-label={`Chandeliers ${symbol}`} />;
}

function stackLabels(items: { y: number }[], minY: number, maxY: number, gap: number): { y: number }[] {
  const order = items.map((item, index) => ({ index, y: item.y })).sort((a, b) => a.y - b.y);
  for (let i = 1; i < order.length; i++) {
    if (order[i].y < order[i - 1].y + gap) order[i].y = order[i - 1].y + gap;
  }
  if (order.length > 0 && order[order.length - 1].y > maxY) {
    const shift = order[order.length - 1].y - maxY;
    for (const row of order) row.y -= shift;
  }
  for (let i = order.length - 2; i >= 0; i--) {
    if (order[i].y > order[i + 1].y - gap) order[i].y = order[i + 1].y - gap;
  }
  const placed = items.map((item) => ({ y: item.y }));
  for (const row of order) placed[row.index] = { y: Math.min(maxY, Math.max(minY, row.y)) };
  return placed;
}
