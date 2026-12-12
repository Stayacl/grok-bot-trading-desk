import { runTick } from "@/lib/engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Paper tick. No auth header: Render has no Cursor identity, and the handler only scans. */
async function run(): Promise<Response> {
  const tick = await runTick(true);
  return Response.json({ ok: true, scanned: tick.scanned, eligible: tick.eligible }, { headers: { "cache-control": "no-store" } });
}

export const GET = run;
export const POST = run;
