import { runCollection } from "@/lib/daily/run";

// Collects YouTube videos and news articles about tracked people (and new comments on
// recent videos) into the label queue. Vercel calls it every 6 hours (vercel.json).
// Labelling is done afterwards by a Claude Code session: see .claude/skills/label-queue.
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  const result = await runCollection();
  return Response.json(result, { status: result.complete ? 200 : 207 });
}
