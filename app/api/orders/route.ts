import { ensureDb } from "@/lib/db";
import { decideOrder } from "@/lib/engine";
import { authorize, sameOrigin } from "@/lib/http";
import { query } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const identity = await authorize(request);
  if (identity instanceof Response) return identity;
  const blocked = sameOrigin(request, identity);
  if (blocked) return blocked;
  const body = (await request.json().catch(() => null)) as { id?: unknown; decision?: unknown } | null;
  const id = body && typeof body.id === "string" ? body.id : "";
  const decision = body?.decision === "approve" || body?.decision === "reject" ? body.decision : null;
  if (!/^\d+$/.test(id) || !decision) return Response.json({ error: "ordre invalide" }, { status: 400 });
  await ensureDb();
  const result = await decideOrder({ query }, id, decision);
  if (!result.ok) return Response.json({ error: result.error }, { status: 409 });
  return Response.json({ ok: true });
}
