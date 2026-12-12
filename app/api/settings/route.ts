import { applyBookResetIfRequested, ensureDb, query } from "@/lib/db";
import { loadSettings } from "@/lib/engine";
import { authorize, sameOrigin } from "@/lib/http";
import { sanitizeSettings } from "@/lib/logic";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const identity = await authorize(request);
  if (identity instanceof Response) return identity;
  const blocked = sameOrigin(request, identity);
  if (blocked) return blocked;
  await ensureDb();
  const body: unknown = await request.json().catch(() => null);
  const next = sanitizeSettings(body, await loadSettings());
  await query(
    `UPDATE settings SET
      scan_interval_sec = $1, min_liquidity_usd = $2, min_age_hours = $3, max_age_days = $4,
      risk_pct = $5, max_position_pct = $6, stop_loss_pct = $7, take_profit_ladder = $8::jsonb,
      take_profit_fractions = $9::jsonb, trailing_activate_pct = $10, trailing_distance_pct = $11,
      time_stop_sec = $12, slippage_bps = $13, live_enabled = $14, auto_approve = $15,
      capital_cap_usd = $16, max_open_positions = $17, default_swap_fee_pct = $18,
      base_fee_lamports = $19, priority_fee_lamports = $20,       platform_fee_pct = $21,
      max_round_trip_pct = $22, buy_score_min = $23, reset_book = $24, updated_at = now()
     WHERE id = 1`,
    [
      next.scanIntervalSec,
      next.minLiquidityUsd,
      next.minAgeHours,
      next.maxAgeDays,
      next.riskPct,
      next.maxPositionPct,
      next.stopLossPct,
      JSON.stringify(next.takeProfitLadder),
      JSON.stringify(next.takeProfitFractions),
      next.trailingActivatePct,
      next.trailingDistancePct,
      next.timeStopSec,
      next.slippageBps,
      next.liveEnabled,
      next.autoApprove,
      next.capitalCapUsd,
      next.maxOpenPositions,
      next.defaultSwapFeePct,
      next.baseFeeLamports,
      next.priorityFeeLamports,
      next.platformFeePct,
      next.maxRoundTripPct,
      next.buyScoreMin,
      next.resetBook,
    ],
  );
  if (next.resetBook) await applyBookResetIfRequested();
  return Response.json({ ok: true, settings: { ...next, resetBook: false } });
}
