import { after } from "next/server";
import { ensureSchedulerLoop, runTick } from "@/lib/engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Fast liveness check. A due paper tick is kept alive after the response. */
export function GET(): Response {
  try {
    ensureSchedulerLoop();
    after(() =>
      runTick(false).catch((error: unknown) => {
        console.log(`[tick] scanned=0 eligible=0 ${error instanceof Error ? error.message : "erreur"}`);
      }),
    );
  } catch {
    void runTick(false);
  }
  return Response.json({ ok: true }, { status: 200, headers: { "cache-control": "no-store" } });
}
