import { ensureDb } from "@/lib/db";
import { killBot } from "@/lib/engine";
import { authorize, sameOrigin } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const identity = await authorize(request);
  if (identity instanceof Response) return identity;
  const blocked = sameOrigin(request, identity);
  if (blocked) return blocked;
  await ensureDb();
  await killBot();
  return Response.json({ ok: true, killed: true });
}
