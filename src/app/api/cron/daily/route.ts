import { runDaily } from "@/lib/daily/run";

// Collects YouTube videos and news articles about tracked people, labels them and
// their comments, and saves them to the shared pool. Vercel calls it every 6 hours
// (vercel.json). Anything not finished in time is picked up by the next run.
export const dynamic = "force-dynamic";
export const maxDuration = 800; // Vercel Pro maximum

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  // Stop starting new labelling 60 seconds before the function limit.
  const result = await runDaily({ deadline: Date.now() + (maxDuration - 60) * 1000 });
  return Response.json(result, { status: result.complete ? 200 : 207 });
}
