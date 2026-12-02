import { ingest, validate, type IngestItem } from "@/lib/ingest";

// Stores posts, comments and accounts in the shared pool, and files items under stories.
// Called by the collectors, the daily analysis run and file uploads. See README for the body.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request) {
  const secret = process.env.INGEST_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "body is not valid JSON" }, { status: 400 });
  }
  const problem = validate(body);
  if (problem) return Response.json({ error: problem }, { status: 400 });

  try {
    return Response.json(await ingest((body as { items: IngestItem[] }).items));
  } catch (err) {
    // A bad reference (unknown person or story id) rolls the whole batch back.
    const code = (err as { code?: string }).code;
    if (code === "23503") return Response.json({ error: "a person_id or story id does not exist; nothing was saved" }, { status: 400 });
    console.error("ingest failed", err);
    return Response.json({ error: "ingest failed; nothing was saved" }, { status: 500 });
  }
}
