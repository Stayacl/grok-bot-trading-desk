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
  const tf = url.searchParams.get("tf") === "5" ? 5 : 1;
  await ensureDb();
  const data = await loadChart(mint, pair, tf);
  return Response.json(data);
}
