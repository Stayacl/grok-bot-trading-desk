import { after } from "next/server";
import { loadDesk } from "@/lib/desk";
import { ensureDb } from "@/lib/db";
import { ensureSchedulerLoop, maybeRunDue } from "@/lib/engine";
import { authorize } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const identity = await authorize(request);
  if (identity instanceof Response) return identity;
  const desk = await loadDesk();
  if (desk.ok) {
    try {
      await ensureDb();
      ensureSchedulerLoop();
      after(() => maybeRunDue(false));
    } catch {
      /* the payload already explains a missing database */
    }
  }
  return Response.json({ ...desk, viewer: identity.name || "opérateur" });
}
