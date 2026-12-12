import { loadChart } from "@/lib/chart";
import { ensureDb } from "@/lib/db";
import { authorize } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const identity = await authorize(request);
  if (identity instanceof Response) return identity;
  const url = new URL(request.url);
  const mint = url.searchParams.get("mint") ?? "";
  const pair = url.searchParams.get("pair");
  await ensureDb();
  const data = await loadChart(mint, pair);
  return Response.json(data);
}
