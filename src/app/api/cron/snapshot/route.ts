import { adminQuery } from "@/lib/db";

// Fills the shared pool with follower and "talking about" counts.
// Vercel calls this twice a day (vercel.json), giving the AM/PM history chart.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Channel = { id: string; platform: string; external_id: string };
type Reading = { followers: number | null; talkingAbout: number | null; secondary: number | null };

async function readFacebook(pageId: string): Promise<Reading | null> {
  const token = process.env.META_ACCESS_TOKEN;
  if (!token) return null;
  const version = process.env.META_GRAPH_VERSION ?? "v21.0";
  const url = new URL(`https://graph.facebook.com/${version}/${encodeURIComponent(pageId)}`);
  url.searchParams.set("fields", "fan_count,followers_count,talking_about_count");
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
  if (!res.ok) throw new Error(`facebook ${res.status}`);
  const data = await res.json();
  return {
    followers: data.followers_count ?? data.fan_count ?? null,
    talkingAbout: data.talking_about_count ?? null,
    secondary: data.fan_count ?? null,
  };
}

async function readYouTube(channelId: string): Promise<Reading | null> {
  const key = process.env.YOUTUBE_API_KEY;
  if (!key) return null;
  const url = new URL("https://www.googleapis.com/youtube/v3/channels");
  url.searchParams.set("part", "statistics");
  url.searchParams.set("id", channelId);
  url.searchParams.set("key", key);
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`youtube ${res.status}`);
  const stats = (await res.json()).items?.[0]?.statistics;
  if (!stats) throw new Error("youtube channel not found");
  return {
    followers: stats.hiddenSubscriberCount ? null : Number(stats.subscriberCount),
    talkingAbout: null,
    secondary: Number(stats.viewCount),
  };
}

const readers: Record<string, (id: string) => Promise<Reading | null>> = {
  facebook: readFacebook,
  youtube: readYouTube,
};

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }

  const channels = await adminQuery<Channel>("select id, platform, external_id from channel");
  const result = { saved: 0, skipped: 0, failed: [] as string[] };

  await Promise.all(
    channels.map(async (ch) => {
      const read = readers[ch.platform];
      if (!read) {
        result.skipped++;
        return;
      }
      try {
        const reading = await read(ch.external_id);
        if (!reading) {
          result.skipped++; // no API key for this platform yet
          return;
        }
        await adminQuery(
          "insert into snapshot (channel_id, followers, talking_about, secondary) values ($1, $2, $3, $4)",
          [ch.id, reading.followers, reading.talkingAbout, reading.secondary],
        );
        result.saved++;
      } catch (err) {
        result.failed.push(`${ch.platform}:${ch.external_id} ${(err as Error).message}`);
      }
    }),
  );

  return Response.json(result, { status: result.failed.length ? 207 : 200 });
}
