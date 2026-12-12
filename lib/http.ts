import { requireIdentity, type VerifiedIdentity } from "@/cursor/identity";

export async function authorize(request: Request): Promise<VerifiedIdentity | Response> {
  return requireIdentity(request);
}

export function sameOrigin(request: Request, identity: VerifiedIdentity): Response | null {
  if (identity.kind === "key") return null;
  const origin = request.headers.get("origin");
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (!origin || !host) return Response.json({ error: "origine requise" }, { status: 403 });
  try {
    if (new URL(origin).host !== host) return Response.json({ error: "origine refusée" }, { status: 403 });
  } catch {
    return Response.json({ error: "origine refusée" }, { status: 403 });
  }
  return null;
}
