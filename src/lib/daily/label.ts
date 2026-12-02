import { generateText, Output, type LanguageModel } from "ai";
import { z } from "zod";
import type { Person, RawComment, RawItem } from "./types";

// Labelling through the Vercel AI Gateway ("provider/model" strings). Locally it
// reads AI_GATEWAY_API_KEY; on Vercel it authenticates by itself (OIDC).

export type Models = { items: LanguageModel; comments: LanguageModel };

export function defaultModels(): Models {
  return {
    items: process.env.LABEL_MODEL_ITEMS || "anthropic/claude-sonnet-5.5",
    comments: process.env.LABEL_MODEL_COMMENTS || "anthropic/claude-haiku-5.5",
  };
}

export const aiConfigured = () => Boolean(process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_OIDC_TOKEN);

const TONES = ["positive", "neutral", "negative"] as const;
const LABELS = ["specific_criticism", "general_criticism", "specific_support", "general_support", "share", "unclear"] as const;
export type Tone = (typeof TONES)[number];
export type CommentLabel = (typeof LABELS)[number];

export type RecentStory = { id: string; title_en: string; is_rumour: boolean };

const GROUND_RULES = `You label public political content for a Mongolian election monitoring tool.
Texts are mostly Mongolian (Cyrillic, sometimes Mongolian typed in Latin letters), sometimes English.

Rules:
- Tone is judged toward EACH person separately. A text can praise one person and attack another.
- "neutral" = reports facts or mentions the person without taking a side.
- Include a person only when the text is really about them. A different person who shares
  a name, or a passing list of names with nothing said about them, does not count.
- Read sarcasm and irony for what they mean, not their literal words.
- You never decide whether a claim is true. Describe claims, do not judge them.`;

function peopleBlock(people: Person[]) {
  return people
    .map((p, i) => `P${i + 1}: ${p.name_mn} (${p.name_en})${p.aliases.length ? `, also written: ${p.aliases.join(", ")}` : ""}`)
    .join("\n");
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

// ───────────── Items (articles, videos) ─────────────

const itemSchema = z.object({
  about: z
    .array(z.object({
      person: z.string().describe("Person key such as P1"),
      sentiment: z.enum(TONES),
      topic: z.string().describe("Two to five English words naming what is said about this person"),
    }))
    .describe("Empty when the text is not really about any listed person"),
  summary_en: z.string().describe("One or two plain English sentences: what the item says"),
  language: z.string().describe("ISO code of the main language, e.g. mn or en"),
  is_opinion: z.boolean().describe("True for an opinion piece, column or blog-style post rather than reporting"),
  story: z.object({
    existing: z.string().nullable().describe("Key of an existing story (such as S3) when this item is about the same event or claim, else null"),
    title_en: z.string().describe("Short neutral English title for the event or claim. For an allegation start with 'Claim:'"),
    is_rumour: z.boolean().describe("True when the core of the item is an unproven allegation or claim about a person that is going around"),
  }),
});

export type ItemLabel = {
  mentions: { person_id: string; sentiment: Tone; topic: string }[];
  summary_en: string;
  language: string;
  kind: "news" | "blog" | "video";
  story: { id?: string; title?: string; is_rumour?: boolean };
};

export async function labelItem(model: LanguageModel, item: RawItem, people: Person[], stories: RecentStory[]): Promise<ItemLabel> {
  const storyList = stories.length
    ? stories.map((s, i) => `S${i + 1}: ${s.is_rumour ? "[rumour] " : ""}${s.title_en}`).join("\n")
    : "(none yet)";
  const { output } = await generateText({
    model,
    output: Output.object({ schema: itemSchema }),
    system: GROUND_RULES,
    prompt: `People tracked:
${peopleBlock(people)}

Stories already on file (reuse one when this item is about the same event or claim, even if worded differently):
${storyList}

Item (${item.platform}, ${item.kind}, published ${item.publishedAt}, by ${item.author.name}):
Title: ${item.title}
Text:
${clip(item.text, 8000)}`,
  });

  const keyToPerson = (k: string) => people[Number(k.replace(/\D/g, "")) - 1];
  const seen = new Set<string>();
  const mentions = output.about.flatMap((a) => {
    const p = keyToPerson(a.person);
    if (!p || seen.has(p.id)) return [];
    seen.add(p.id);
    return [{ person_id: p.id, sentiment: a.sentiment, topic: a.topic }];
  });
  const existing = output.story.existing ? stories[Number(output.story.existing.replace(/\D/g, "")) - 1] : undefined;

  return {
    mentions,
    summary_en: output.summary_en,
    language: output.language,
    kind: item.kind === "video" ? "video" : output.is_opinion ? "blog" : "news",
    story: existing ? { id: existing.id } : { title: output.story.title_en, is_rumour: output.story.is_rumour },
  };
}

// ───────────── Comments ─────────────

const commentSchema = z.object({
  comments: z.array(z.object({
    n: z.number().int().describe("The comment number given in the input"),
    label: z.enum(LABELS),
    about: z.array(z.object({ person: z.string(), sentiment: z.enum(TONES) })),
  })),
});

export type CommentLabelResult = { label: CommentLabel; mentions: { person_id: string; sentiment: Tone }[] };

export const COMMENT_BATCH = 50;

/** Labels one batch of comments on one item. Comments the model skips come back as unclear. */
export async function labelComments(
  model: LanguageModel,
  item: { title: string; summary: string; about: string[] },
  comments: RawComment[],
  people: Person[],
): Promise<CommentLabelResult[]> {
  const { output } = await generateText({
    model,
    output: Output.object({ schema: commentSchema }),
    system: `${GROUND_RULES}

Comment labels:
- specific_criticism: criticises a person with a concrete reason, act or claim
- general_criticism: insults, anger or rejection without a concrete reason
- specific_support: supports a person with a concrete reason, act or achievement
- general_support: praise or encouragement without a concrete reason
- share: only tags other people, shares, or reacts with emoji, no stance
- unclear: anything else, or the stance cannot be told
Return one entry for every comment number.`,
    prompt: `People tracked:
${peopleBlock(people)}

The comments are under this item: ${item.title}
What it says: ${item.summary}
It is about: ${item.about.join(", ") || "not stated"}
A comment that attacks or praises without a name is usually about the person the item is about.

Comments:
${comments.map((c, i) => `#${i + 1}: ${clip(c.text.replace(/\s+/g, " "), 800)}`).join("\n")}`,
  });

  const byN = new Map(output.comments.map((c) => [c.n, c]));
  return comments.map((_, i) => {
    const got = byN.get(i + 1);
    if (!got) return { label: "unclear", mentions: [] };
    const seen = new Set<string>();
    const mentions = got.about.flatMap((a) => {
      const p = people[Number(a.person.replace(/\D/g, "")) - 1];
      if (!p || seen.has(p.id)) return [];
      seen.add(p.id);
      return [{ person_id: p.id, sentiment: a.sentiment }];
    });
    return { label: got.label, mentions };
  });
}
