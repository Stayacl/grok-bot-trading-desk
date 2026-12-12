import { ensureDb } from "@/lib/db";
import { ensureSchedulerLoop, maybeRunDue } from "@/lib/engine";
import { authorize } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function run(request: Request): Promise<Response> {
  const fromPlatform = request.headers.get("x-vercel-cron") === "1";
  if (!fromPlatform) {
    const identity = await authorize(request);
    if (identity instanceof Response) return identity;
  }
  await ensureDb();
  ensureSchedulerLoop();
  await maybeRunDue(true);
  return Response.json({ ok: true });
}

export const GET = run;
export const POST = run;
