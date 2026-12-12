import { after } from "next/server";
import { ensureSchedulerLoop, maybeRunDue } from "@/lib/engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function wakePaperBot(): void {
  try {
    ensureSchedulerLoop();
    void maybeRunDue(false).catch(() => undefined);
  } catch {
    /* a keep-alive ping must stay successful even if the book is down */
  }
}

/** Fast liveness check. A ping also runs a due paper tick without waiting for it. */
export function GET(): Response {
  after(wakePaperBot);
  return Response.json({ ok: true }, { status: 200, headers: { "cache-control": "no-store" } });
}
